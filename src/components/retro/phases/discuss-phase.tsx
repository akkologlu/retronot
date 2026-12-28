'use client'

import { useEffect, useState, useMemo, useRef } from 'react'
import { cn } from '@/lib/utils'
import { useKeptText } from '@/lib/kept-text'
import { useRetroStore } from '@/lib/store/retro-store'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { createClient } from '@/lib/supabase/client'
import { ChevronLeft, ChevronRight, CheckCircle, Plus, Trash2, Calendar, User } from 'lucide-react'
import { toast } from 'sonner'
import { z } from 'zod'
import { setDiscussionCard, revealCardAuthor } from '@/app/actions/retro'
import { DesignedPanel } from '@/components/retro/engagement/card-design'
import { CardFace } from '@/components/retro/engagement/card-face'
import { CardReactions } from '@/components/retro/engagement/card-reactions'
import { AuthorName, RevealMyself, useAppears } from '@/components/retro/engagement/author-reveal'
import { SameHere } from '@/components/retro/engagement/same-here'
import { VolunteerButton } from '@/components/retro/engagement/volunteer-button'
import { revealMyself } from '@/lib/engagement/actions'
import { ranked, topicsOf } from '@/lib/topics'
import { playDesigns } from '@/lib/engagement/reveal'
import { VoteTotal } from '@/components/retro/vote-total'
import { PhaseControls } from '@/components/retro/phase-controls'
import { motion } from 'framer-motion'
import { Database } from '@/types/supabase'
import { shownParticipants } from '@/lib/participants'
import { refusalText } from '@/lib/refusal'

type ParticipantWithUser = Database['public']['Tables']['retro_participants']['Row'] & {
  users?: { full_name: string | null; email: string | null; avatar_url?: string | null } | null
}

function CardAuthor({ user }: { user: { fullName: string | null; avatarUrl: string | null } | null }) {
  const appears = useAppears(!!user)
  return user && <AuthorName name={user.fullName ?? 'Anonymous'} avatarUrl={user.avatarUrl} appears={appears} />
}

const KeptAction = z.object({ content: z.string(), assigneeId: z.string(), dueDate: z.string() })

export default function DiscussPhase() {
  const { retro, cards, votes, votesComplete, actionItems, groups, addActionItem, removeActionItem, participants, participantUsers, updateCard, setLocalDiscussionCard, realtimeChannel } = useRetroStore()
  const [isUpdating, setIsUpdating] = useState(false)
  const [isAddingItem, setIsAddingItem] = useState(false)
  const [addingId, setAddingId] = useState<string | null>(null)
  const [newActionItem, setNewActionItem] = useState('')
  const [assigneeId, setAssigneeId] = useState<string>('')
  const [dueDate, setDueDate] = useState<string>('')
  const supabase = createClient()
  const initializedRef = useRef(false)

  const liveItems = useMemo(() => {
    // The order in which the voting board has shown them, and the database's choice of the first.
    return ranked(topicsOf(cards, groups, votes)).map((topic) => ({
      type: topic.group ? 'group' as const : 'single' as const,
      id: topic.cardId,
      name: topic.group?.name,
      cards: topic.cards,
      voteCount: topic.votes,
    }))
  }, [cards, votes, groups])

  // Freeze order as soon as all votes are known: prevents later changes from
  // re-sorting items mid-discussion and silently jumping to a different card.
  // Kept in state (set once, during render) rather than a ref, which must not be
  // read or written while rendering.
  const [frozenOrder, setFrozenOrder] = useState<string[] | null>(null)
  if (frozenOrder === null && votesComplete && liveItems.length > 0) {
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
    if (isModerator && !currentCardId && votesComplete && discussionItems.length > 0 && retro && !initializedRef.current) {
      initializedRef.current = true
      updateCurrentCard(discussionItems[0].id)
    }
  }, [isModerator, currentCardId, votesComplete, discussionItems, retro]) // eslint-disable-line react-hooks/exhaustive-deps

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
    setAddingId(tempId)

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

  /** For good. Returns what went wrong. */
  const handleKeepName = async (cardId: string) => {
    try {
      const result = await revealCardAuthor(cardId)
      if (result?.error) return result.error
      const card = useRetroStore.getState().cards.find(c => c.id === cardId)
      if (card) updateCard({ ...card, author_revealed: true })
      // Broadcast reveal so other clients see it immediately
      // (postgres_changes may not include the new column until publication is refreshed)
      realtimeChannel?.send({ type: 'broadcast', event: 'card_reveal', payload: { card_id: cardId } })
      return null
    } catch {
      return "Couldn't confirm it. Check your connection and try again."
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
  const votesOf = (cardId: string) => votes.filter(v => v.card_id === cardId).length
  // A group is voted on as one topic, so its votes belong to no card. Only cards that were
  // voted on before they were put together have votes of their own.
  const splitVotes = votesComplete && activeItem.type === 'group' && activeItem.cards.filter(c => votesOf(c.id) > 0).length > 1
  const relevantActionItems = actionItems.filter(item => item.card_id && activeCardIds.has(item.card_id))
  const participantOptions = (shownParticipants(retro, participants) as ParticipantWithUser[]).filter(p => p.user_id)

  // Until all votes are read only the own ones are known: no total, place or next topic can be told from them.
  const total = <VoteTotal count={activeItem.voteCount} />
  const shownTotal = votesComplete ? total : <span className="invisible">{total}</span>

  // On a phone the whole page scrolls and the buttons stay at its bottom; from there on only the cards do.
  return (
    <div className="flex min-h-full flex-col items-center px-4 pt-4 max-w-4xl mx-auto w-full sm:h-full sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 w-full mb-4 sm:mb-8 shrink-0">
        <div className="flex items-center gap-1 sm:gap-3">
          <h2 className="whitespace-nowrap text-xl font-bold sm:text-3xl">Discussion Phase</h2>
          <PhaseControls retro={retro} isModerator={!!isModerator} showNext={false} size="sm" />
        </div>
        <div className="flex w-full items-center gap-3 sm:w-64">
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-foreground/10" aria-hidden="true">
            <div className="h-full origin-left rounded-full bg-primary transition-transform duration-300 motion-reduce:transition-none" style={{ transform: `scaleX(${votesComplete ? (safeActiveIndex + 1) / discussionItems.length : 0})` }} />
          </div>
          <div className={cn('whitespace-nowrap text-sm tabular-nums text-muted-foreground sm:text-base', !votesComplete && 'invisible')}>Topic {safeActiveIndex + 1} of {discussionItems.length}</div>
        </div>
      </div>

      <div className="w-full max-w-2xl sm:min-h-0 sm:overflow-y-auto sm:overflow-x-hidden">
        <motion.div
          key={activeItem.id}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.15, ease: 'easeOut' }}
          className="space-y-4"
        >
          {activeItem.type === 'group' && (
            <div data-testid="group-result" className="flex items-center justify-between gap-3 rounded-lg border border-primary/30 bg-primary/5 px-4 py-2.5">
              <div className="min-w-0">
                <h3 className="font-semibold leading-snug wrap-break-word">{activeItem.name}</h3>
                <p className="text-xs text-muted-foreground">{activeItem.cards.length} {activeItem.cards.length === 1 ? 'card' : 'cards'}, voted on together</p>
              </div>
              {shownTotal}
            </div>
          )}
          {activeItem.cards.map((card) => {
            const isCardAuthor = userId !== null && card.author_id !== null && card.author_id === userId
            // Kept for good, or shown by the author for this discussion only.
            const author = card.author_revealed ? card.author_id : card.shown_author
            const authorUser = author ? nameOf(author) : null
            const start = retro.phase_started_at
            return (
              <Card key={card.id} className="shadow-lg border-2 border-primary/20">
                <CardHeader className="pb-2 border-b">
                  <CardTitle className="text-xl flex justify-between items-center gap-2">
                    <span className="text-sm font-normal text-muted-foreground">{card.column_name}</span>
                    <div className="flex items-center gap-2 ml-auto">
                      <CardAuthor user={authorUser} />
                      {isCardAuthor && !author && (
                        <RevealMyself
                          name={nameOf(card.author_id!)?.fullName ?? null}
                          onReveal={'shown_author' in card && start ? () => revealMyself(supabase, card.id, start) : undefined}
                          onKeep={() => handleKeepName(card.id)}
                        />
                      )}
                      {activeItem.type === 'single' && shownTotal}
                      {splitVotes && <span className="whitespace-nowrap text-xs font-normal tabular-nums text-muted-foreground">{votesOf(card.id)} of {activeItem.voteCount}</span>}
                    </div>
                  </CardTitle>
                </CardHeader>
                <CardContent className="p-4 sm:p-6">
                  <DesignedPanel card={card} large>
                    <div className="text-xl font-medium leading-relaxed wrap-anywhere sm:text-2xl"><CardFace card={card} large /></div>
                    <div className="mt-4 flex flex-wrap items-center gap-2">
                      {typeof card.same_here === 'number' && <SameHere cardId={card.id} total={card.same_here} mine={!!card.same_mine} />}
                      <CardReactions cardId={card.id} />
                    </div>
                  </DesignedPanel>
                </CardContent>
              </Card>
            )
          })}
        </motion.div>
      </div>

      <div className="w-full max-w-2xl mt-4 sm:mt-6 shrink-0">
        <h3 className="text-lg font-semibold mb-2 sm:mb-3 sm:text-xl">Action Items</h3>
        <div className="space-y-2 mb-3">
          {relevantActionItems.map(item => (
            <div key={item.id} className="flex items-start gap-2 bg-muted/50 p-3 rounded-md">
              <div className="flex-1 min-w-0">
                <p className="text-sm">{item.content}</p>
                <div className="flex flex-wrap items-center gap-3 mt-1">
                  {/* Not while it is still being added. */}
                  {item.id !== addingId && <VolunteerButton item={item} />}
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
            {/* Next to each other where both can be read, below each other on a very narrow phone. */}
            <div className="flex flex-wrap gap-2">
              <label className="sr-only" htmlFor="assignee-select">Assign to</label>
              <span id="assignee-hint" className="sr-only">Optional</span>
              <select
                id="assignee-select"
                aria-describedby="assignee-hint"
                value={assigneeId}
                onChange={(e) => setAssigneeId(e.target.value)}
                className="min-w-0 flex-1 basis-40 text-ellipsis rounded-md border border-input bg-background px-3 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-ring"
              >
                <option value="">Assign to</option>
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
                className="min-w-0 flex-1 basis-40 text-ellipsis rounded-md border border-input bg-background px-3 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-ring"
                aria-label="Due date"
              />
            </div>
          </div>
        )}
      </div>

      {isModerator && (
        <div className="sticky bottom-0 -mx-4 mt-auto flex items-center justify-center gap-4 self-stretch border-t bg-background px-4 py-3 shrink-0 sm:static sm:mx-0 sm:border-0 sm:p-0 sm:pt-6">
          <Button variant="outline" size="lg" onClick={handlePrevious} disabled={!votesComplete || safeActiveIndex === 0 || isUpdating} className="w-32">
            <ChevronLeft className="mr-2 h-4 w-4" />
            Previous
          </Button>
          {votesComplete && safeActiveIndex === discussionItems.length - 1 ? (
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
            <Button size="lg" onClick={handleNext} disabled={!votesComplete || isUpdating} className="w-32">
              Next
              <ChevronRight className="ml-2 h-4 w-4" />
            </Button>
          )}
        </div>
      )}

      {!isModerator && (
        <div className="mt-auto py-4 text-sm text-muted-foreground animate-pulse shrink-0 sm:pb-0 sm:pt-6 sm:text-base">
          Waiting for moderator to navigate...
        </div>
      )}
    </div>
  )
}
