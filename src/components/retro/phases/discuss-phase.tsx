'use client'

import { useEffect, useState, useMemo, useRef } from 'react'
import { useKeptText } from '@/lib/kept-text'
import { useRetroStore } from '@/lib/store/retro-store'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { createClient } from '@/lib/supabase/client'
import { ChevronLeft, ChevronRight, CheckCircle, Plus, Trash2, Calendar, User, EyeOff } from 'lucide-react'
import { toast } from 'sonner'
import { z } from 'zod'
import { setDiscussionCard, revealCardAuthor } from '@/app/actions/retro'
import { DesignedPanel } from '@/components/retro/engagement/card-design'
import { CardReactions } from '@/components/retro/engagement/card-reactions'
import { playDesigns } from '@/lib/engagement/reveal'
import { PhaseControls } from '@/components/retro/phase-controls'
import { motion } from 'framer-motion'
import { Avatar, AvatarFallback, RemoteAvatarImage } from '@/components/ui/avatar'
import { Database } from '@/types/supabase'
import { shownParticipants } from '@/lib/participants'
import { refusalText } from '@/lib/refusal'

type ParticipantWithUser = Database['public']['Tables']['retro_participants']['Row'] & {
  users?: { full_name: string | null; email: string | null; avatar_url?: string | null } | null
}

const KeptAction = z.object({ content: z.string(), assigneeId: z.string(), dueDate: z.string() })

export default function DiscussPhase() {
  const { retro, cards, votes, actionItems, groups, addActionItem, removeActionItem, participants, participantUsers, updateCard, setLocalDiscussionCard, realtimeChannel } = useRetroStore()
  const [isUpdating, setIsUpdating] = useState(false)
  const [revealingCardId, setRevealingCardId] = useState<string | null>(null)
  const [isAddingItem, setIsAddingItem] = useState(false)
  const [newActionItem, setNewActionItem] = useState('')
  const [assigneeId, setAssigneeId] = useState<string>('')
  const [dueDate, setDueDate] = useState<string>('')
  const supabase = createClient()
  const initializedRef = useRef(false)

  const liveItems = useMemo(() => {
    const items: { type: 'single' | 'group'; id: string; cards: typeof cards; voteCount: number }[] = []
    const processedCardIds = new Set<string>()

    groups.forEach(group => {
      const groupCards = cards.filter(c => c.group_id === group.id).sort((a, b) => a.id.localeCompare(b.id))
      if (groupCards.length > 0) {
        const groupVoteCount = groupCards.reduce((acc, card) => acc + votes.filter(v => v.card_id === card.id).length, 0)
        items.push({ type: 'group', id: groupCards[0].id, cards: groupCards, voteCount: groupVoteCount })
        groupCards.forEach(c => processedCardIds.add(c.id))
      }
    })

    cards.forEach(card => {
      if (!processedCardIds.has(card.id)) {
        items.push({ type: 'single', id: card.id, cards: [card], voteCount: votes.filter(v => v.card_id === card.id).length })
      }
    })

    return items.sort((a, b) => b.voteCount - a.voteCount || a.id.localeCompare(b.id))
  }, [cards, votes, groups])

  // Freeze order on first render of discuss phase: prevents live vote changes from
  // re-sorting items mid-discussion and silently jumping to a different card.
  // Kept in state (set once, during render) rather than a ref, which must not be
  // read or written while rendering.
  const [frozenOrder, setFrozenOrder] = useState<string[] | null>(null)
  if (frozenOrder === null && liveItems.length > 0) {
    setFrozenOrder(liveItems.map(item => item.id))
  }

  const discussionItems = useMemo(() => {
    if (!frozenOrder) return liveItems
    return frozenOrder
      .map(id => liveItems.find(item => item.id === id))
      .filter((item): item is typeof liveItems[number] => item !== undefined)
  }, [liveItems, frozenOrder])

  const currentCardId = retro?.current_discussion_card_id
  const activeIndex = discussionItems.findIndex(item => item.id === currentCardId || item.cards.some(c => c.id === currentCardId))
  const safeActiveIndex = activeIndex === -1 ? 0 : activeIndex
  const activeItem = discussionItems[safeActiveIndex]

  // The designs of a topic play once more when it comes up, not when the page opens.
  const topicShown = useRef<string | null>(null)
  useEffect(() => {
    if (!activeItem) return
    if (topicShown.current && topicShown.current !== activeItem.id) playDesigns(activeItem.cards.map((c) => c.id))
    topicShown.current = activeItem.id
  }, [activeItem])

  const [userId, setUserId] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    supabase.auth.getUser().then(({ data }) => {
      if (!cancelled) setUserId(data.user?.id || null)
    })
    return () => { cancelled = true }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // An unsent action item survives a reload the user asked for. The form is
  // shown only once the user is known, so there is nothing typed to replace.
  useKeptText({
    userId,
    visit: retro,
    schema: KeptAction,
    current: () => (newActionItem ? { content: newActionItem, assigneeId, dueDate } : null),
    restore: (kept) => {
      setNewActionItem(kept.content)
      setAssigneeId(kept.assigneeId)
      setDueDate(kept.dueDate)
    },
  })

  // participantUsers is read when the page opens. Who joined later is known from
  // their participant row.
  const nameOf = (id: string) => {
    const joined = (participants as ParticipantWithUser[]).find((p) => p.user_id === id)?.users
    return participantUsers[id] ?? (joined ? { fullName: joined.full_name, avatarUrl: joined.avatar_url ?? null } : null)
  }

  const isModerator = userId && retro && (retro.moderator_id ?? retro.created_by) === userId

  const updateCurrentCard = async (cardId: string) => {
    if (!retro || isUpdating) return
    setIsUpdating(true)
    const prevCardId = retro.current_discussion_card_id
    // Optimistic update for moderator + broadcast for instant propagation to other clients
    setLocalDiscussionCard(cardId)
    realtimeChannel?.send({ type: 'broadcast', event: 'discussion_card', payload: { card_id: cardId } })
    try {
      const start = retro.phase_started_at
      const result = await (start ? setDiscussionCard(retro.id, cardId, start) : setDiscussionCard(retro.id, cardId))
      if (result?.error) throw new Error(result.error)
    } catch {
      // Not over what somebody else has chosen since, or a later phase.
      const now = useRetroStore.getState().retro
      if (now?.id === retro.id && now.phase_started_at === retro.phase_started_at && now.current_discussion_card_id === cardId) {
        setLocalDiscussionCard(prevCardId)
        realtimeChannel?.send({ type: 'broadcast', event: 'discussion_card', payload: { card_id: prevCardId } })
      }
      toast.error('Failed to update discussion card')
    } finally {
      setIsUpdating(false)
    }
  }

  useEffect(() => {
    if (isModerator && !currentCardId && discussionItems.length > 0 && retro && !initializedRef.current) {
      initializedRef.current = true
      updateCurrentCard(discussionItems[0].id)
    }
  }, [isModerator, currentCardId, discussionItems, retro]) // eslint-disable-line react-hooks/exhaustive-deps

  const handleNext = () => {
    if (safeActiveIndex < discussionItems.length - 1) {
      updateCurrentCard(discussionItems[safeActiveIndex + 1].id)
    }
  }

  const handlePrevious = () => {
    if (safeActiveIndex > 0) {
      updateCurrentCard(discussionItems[safeActiveIndex - 1].id)
    }
  }

  const handleAddActionItem = async () => {
    if (!newActionItem.trim() || !retro || !activeItem || isAddingItem) return
    const content = newActionItem.trim()
    const targetCardId = activeItem.id
    const tempId = crypto.randomUUID()

    addActionItem({
      id: tempId,
      retro_id: retro.id,
      card_id: targetCardId,
      content,
      owner_id: null,
      assigned_to_user_id: assigneeId || null,
      due_date: dueDate || null,
      created_by: userId,
      completed: false,
      created_at: new Date().toISOString(),
      carried_over_from: null,
      resolution: null,
      resolved_at: null,
    })
    setNewActionItem('')
    setAssigneeId('')
    setDueDate('')
    setIsAddingItem(true)

    try {
      const { data, error } = await supabase
        .from('action_items')
        .insert({
          retro_id: retro.id,
          card_id: targetCardId,
          content,
          completed: false,
          assigned_to_user_id: assigneeId || null,
          due_date: dueDate || null,
          created_by: userId,
        })
        .select()
        .single()
      if (error) throw error
      removeActionItem(tempId)
      if (data) addActionItem(data)
    } catch (error) {
      removeActionItem(tempId)
      setNewActionItem(content)
      toast.error(refusalText(error as { message: string }, 'Failed to add action item'))
    } finally {
      setIsAddingItem(false)
    }
  }

  const handleDeleteActionItem = async (id: string) => {
    const item = actionItems.find((i) => i.id === id)
    removeActionItem(id)
    try {
      const { error } = await supabase.from('action_items').delete().eq('id', id)
      if (error) throw error
    } catch (error) {
      // If it is really gone, the next sync removes it again.
      if (item && useRetroStore.getState().retro?.id === item.retro_id) addActionItem(item)
      toast.error(refusalText(error as { message: string }, 'Failed to delete action item'))
    }
  }

  const getParticipantName = (userId: string | null) => {
    if (!userId) return null
    const p = (participants as ParticipantWithUser[]).find(p => p.user_id === userId)
    return p?.users?.full_name || p?.users?.email || null
  }

  const handleRevealAuthor = async (cardId: string) => {
    setRevealingCardId(cardId)
    try {
      const result = await revealCardAuthor(cardId)
      if (result?.error) throw new Error(result.error)
      const updatedCard = { ...cards.find(c => c.id === cardId)!, author_revealed: true }
      updateCard(updatedCard)
      // Broadcast reveal so other clients see it immediately
      // (postgres_changes may not include the new column until publication is refreshed)
      realtimeChannel?.send({ type: 'broadcast', event: 'card_reveal', payload: { card_id: cardId } })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to reveal author')
    } finally {
      setRevealingCardId(null)
    }
  }

  if (!retro) return null

  if (!activeItem) {
    return (
      <div className="flex h-full flex-col items-center justify-center p-6 text-center">
        <h2 className="text-2xl font-bold mb-2">Discussion Phase</h2>
        <p className="text-muted-foreground">No cards to discuss.</p>
        <div className="mt-4 flex items-center gap-2">
          <PhaseControls
            retro={retro}
            isModerator={!!isModerator}
            nextLabel="Finish Retro"
            confirmTitle="Finish the retro?"
            confirmDescription="Everyone will be moved to the summary. A finished retro can't be reopened."
          />
        </div>
      </div>
    )
  }

  const activeCardIds = new Set(activeItem.cards.map(c => c.id))
  const relevantActionItems = actionItems.filter(item => item.card_id && activeCardIds.has(item.card_id))
  const participantOptions = (shownParticipants(retro, participants) as ParticipantWithUser[]).filter(p => p.user_id)

  return (
    <div className="flex h-full flex-col items-center p-6 max-w-4xl mx-auto w-full">
      <div className="flex items-center justify-between w-full mb-8 shrink-0">
        <div className="flex items-center gap-3">
          <h2 className="text-3xl font-bold">Discussion Phase</h2>
          <PhaseControls retro={retro} isModerator={!!isModerator} showNext={false} size="sm" />
        </div>
        <div className="text-muted-foreground">Topic {safeActiveIndex + 1} of {discussionItems.length}</div>
      </div>

      <div className="w-full max-w-2xl flex-1 min-h-0 overflow-y-auto overflow-x-hidden">
        <motion.div
          key={activeItem.id}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.15, ease: 'easeOut' }}
          className="space-y-4"
        >
          {activeItem.cards.map((card) => {
            const cardVoteCount = votes.filter(v => v.card_id === card.id).length
            const isCardAuthor = userId !== null && card.author_id !== null && card.author_id === userId
            const authorUser = card.author_revealed && card.author_id ? nameOf(card.author_id) : null
            const authorInitial = authorUser?.fullName?.[0]?.toUpperCase() ?? '?'
            return (
              <Card key={card.id} className="shadow-lg border-2 border-primary/20">
                <CardHeader className="pb-2 border-b">
                  <CardTitle className="text-xl flex justify-between items-center gap-2">
                    <span className="text-sm font-normal text-muted-foreground">{card.column_name}</span>
                    <div className="flex items-center gap-2 ml-auto">
                      {card.author_revealed && authorUser && (
                        <div className="flex items-center gap-1.5 rounded-full bg-amber-50 border border-amber-200 px-2 py-0.5">
                          <Avatar className="h-4 w-4">
                            <RemoteAvatarImage src={authorUser.avatarUrl ?? undefined} />
                            <AvatarFallback className="text-[10px]">{authorInitial}</AvatarFallback>
                          </Avatar>
                          <span className="text-xs text-amber-700 font-medium">{authorUser.fullName ?? 'Anonymous'}</span>
                        </div>
                      )}
                      {isCardAuthor && !card.author_revealed && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-6 px-2 text-xs text-muted-foreground hover:text-foreground"
                          disabled={revealingCardId === card.id}
                          onClick={() => handleRevealAuthor(card.id)}
                        >
                          <EyeOff className="h-3 w-3 mr-1" />
                          Reveal as me
                        </Button>
                      )}
                      <div className="flex items-center gap-1 bg-primary/10 px-2 py-0.5 rounded-full">
                        <span className="text-xs font-medium text-primary">{cardVoteCount} votes</span>
                      </div>
                    </div>
                  </CardTitle>
                </CardHeader>
                <CardContent className="p-6">
                  <DesignedPanel card={card} large>
                    <p className="text-2xl font-medium leading-relaxed">{card.content}</p>
                    <CardReactions cardId={card.id} className="mt-4" />
                  </DesignedPanel>
                </CardContent>
              </Card>
            )
          })}
          {activeItem.type === 'group' && (
            <div className="text-center text-sm text-muted-foreground mt-2">Group Total: {activeItem.voteCount} votes</div>
          )}
        </motion.div>
      </div>

      <div className="w-full max-w-2xl mt-8 shrink-0">
        <h3 className="text-xl font-semibold mb-4">Action Items</h3>
        <div className="space-y-2 mb-4">
          {relevantActionItems.map(item => (
            <div key={item.id} className="flex items-start gap-2 bg-muted/50 p-3 rounded-md">
              <div className="flex-1 min-w-0">
                <p className="text-sm">{item.content}</p>
                <div className="flex flex-wrap gap-3 mt-1">
                  {item.assigned_to_user_id && (
                    <span className="flex items-center gap-1 text-xs text-muted-foreground">
                      <User className="h-3 w-3" />
                      {getParticipantName(item.assigned_to_user_id) ?? 'Assigned'}
                    </span>
                  )}
                  {item.due_date && (
                    <span className="flex items-center gap-1 text-xs text-muted-foreground">
                      <Calendar className="h-3 w-3" />
                      {item.due_date}
                    </span>
                  )}
                </div>
              </div>
              {isModerator && (
                <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0 text-muted-foreground hover:text-destructive" onClick={() => handleDeleteActionItem(item.id)} aria-label="Delete action item">
                  <Trash2 className="h-4 w-4" />
                </Button>
              )}
            </div>
          ))}
          {relevantActionItems.length === 0 && (
            <p className="text-muted-foreground italic text-sm">No action items yet.</p>
          )}
        </div>

        {isModerator && (
          <div className="space-y-2">
            <div className="flex gap-2">
              <Input
                placeholder="Add an action item..."
                value={newActionItem}
                onChange={(e) => setNewActionItem(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleAddActionItem()}
                className="flex-1"
              />
              <Button onClick={handleAddActionItem} disabled={!newActionItem.trim() || isAddingItem}>
                <Plus className="mr-2 h-4 w-4" />
                Add
              </Button>
            </div>
            <div className="flex gap-2">
              <label className="sr-only" htmlFor="assignee-select">Assign to</label>
              <select
                id="assignee-select"
                value={assigneeId}
                onChange={(e) => setAssigneeId(e.target.value)}
                className="flex-1 rounded-md border border-input bg-background px-3 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-ring"
              >
                <option value="">Assign to (optional)</option>
                {participantOptions.map(p => (
                  <option key={p.id} value={p.user_id!}>
                    {p.users?.full_name || p.users?.email || p.user_id}
                  </option>
                ))}
              </select>
              <label className="sr-only" htmlFor="due-date-input">Due date</label>
              <input
                id="due-date-input"
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className="flex-1 rounded-md border border-input bg-background px-3 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-ring"
                aria-label="Due date"
              />
            </div>
          </div>
        )}
      </div>

      {isModerator && (
        <div className="flex items-center gap-4 mt-8 shrink-0">
          <Button variant="outline" size="lg" onClick={handlePrevious} disabled={safeActiveIndex === 0 || isUpdating} className="w-32">
            <ChevronLeft className="mr-2 h-4 w-4" />
            Previous
          </Button>
          {safeActiveIndex === discussionItems.length - 1 ? (
            <PhaseControls
              retro={retro}
              isModerator={!!isModerator}
              showBack={false}
              size="lg"
              nextDisabled={isUpdating}
              nextClassName="w-32 bg-green-600 hover:bg-green-700"
              nextLabel={<>Finish<CheckCircle className="ml-2 h-4 w-4" /></>}
              confirmTitle="Finish the retro?"
              confirmDescription="Everyone will be moved to the summary. A finished retro can't be reopened."
            />
          ) : (
            <Button size="lg" onClick={handleNext} disabled={isUpdating} className="w-32">
              Next
              <ChevronRight className="ml-2 h-4 w-4" />
            </Button>
          )}
        </div>
      )}

      {!isModerator && (
        <div className="mt-8 text-muted-foreground animate-pulse shrink-0">
          Waiting for moderator to navigate...
        </div>
      )}
    </div>
  )
}
