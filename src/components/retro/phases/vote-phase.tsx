'use client'

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useRetroStore } from '@/lib/store/retro-store'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { createClient } from '@/lib/supabase/client'
import { toast } from 'sonner'
import { motion } from 'framer-motion'
import { Minus, Plus } from 'lucide-react'
import { cn } from '../../../lib/utils'
import { DesignedPanel } from '@/components/retro/engagement/card-design'
import { CardFace } from '@/components/retro/engagement/card-face'
import { CardReactions } from '@/components/retro/engagement/card-reactions'
import { TokenTray } from '@/components/retro/engagement/token-tray'
import { VoteTotal } from '@/components/retro/vote-total'
import { PhaseControls } from '@/components/retro/phase-controls'
import { deleteVote, saveVote } from '@/lib/votes'
import { parseRetroConfig } from '@/lib/schemas'
import { ranked, topicsOf, type Topic } from '@/lib/topics'
import { holdMotion } from '@/lib/engagement/motion'
import { cancelFlights, flyToken } from '@/lib/engagement/tokens'
import { playVoteReveal, RESULTS_WITHIN_MS } from '@/lib/engagement/vote-reveal'
import PhaseTimer from '@/components/retro/phase-timer'
import type { Database } from '@/types/supabase'

type VoteRow = Database['public']['Tables']['retro_votes']['Row']

const NO_ANSWER = "Couldn't confirm your vote. Check your connection."
const nameOf = (topic: Topic) => topic.group?.name ?? topic.cards[0].content

/**
 * Everybody sees their own votes here and nobody else's; the database gives out no others.
 * `onRevealed`: voting has just ended while this page was open. The board stays as it is,
 * shows the totals and goes over into the discussion, which the retro is in already.
 */
export default function VotePhase({ onRevealed }: { onRevealed?: () => void }) {
  const retro = useRetroStore((s) => s.retro)
  const liveCards = useRetroStore((s) => s.cards)
  const liveGroups = useRetroStore((s) => s.groups)
  const votes = useRetroStore((s) => s.votes)
  const votesComplete = useRetroStore((s) => s.votesComplete)
  const participants = useRetroStore((s) => s.participants)
  const addVote = useRetroStore((s) => s.addVote)
  const removeVote = useRetroStore((s) => s.removeVote)
  const [userId, setUserId] = useState<string | null>(null)
  const [supabase] = useState(createClient)
  const board = useRef<HTMLDivElement>(null)
  const tray = useRef<HTMLDivElement>(null)
  // Votes on their way. While there are any, the totals may still change.
  const [underWay, setUnderWay] = useState(0)

  useEffect(() => {
    let cancelled = false
    supabase.auth.getUser().then(({ data }) => {
      if (!cancelled) setUserId(data.user?.id || null)
    })
    return () => { cancelled = true }
  }, [supabase])

  const participantId = participants.find(p => p.user_id === userId)?.id
  const isOwner = userId && retro && (retro.moderator_id ?? retro.created_by) === userId

  const config = parseRetroConfig(retro?.config)
  const { voteLimit } = config
  const mine = useMemo(() => {
    const perCard = new Map<string, number>()
    votes.forEach((v) => { if (v.participant_id === participantId && v.card_id) perCard.set(v.card_id, (perCard.get(v.card_id) ?? 0) + 1) })
    return perCard
  }, [votes, participantId])
  const votesRemaining = Math.max(0, voteLimit - [...mine.values()].reduce((a, b) => a + b, 0))

  // ---- the end of voting
  const closing = !!onRevealed
  const [frozen, setFrozen] = useState<{ cards: typeof liveCards; groups: typeof liveGroups } | null>(null)
  if (closing && !frozen) setFrozen({ cards: liveCards, groups: liveGroups })
  const { cards, groups } = frozen ?? { cards: liveCards, groups: liveGroups }
  const topics = useMemo(() => topicsOf(cards, groups, []), [cards, groups])
  const [results, setResults] = useState<Topic[] | null>(null)
  if (closing && votesComplete && !underWay && !results) setResults(ranked(topicsOf(cards, groups, votes)))
  const [placed, setPlaced] = useState(false)
  const shown = placed && results ? results.map((r) => topics.find((t) => t.id === r.id)!) : topics

  const revealed = useRef(onRevealed)
  useEffect(() => { revealed.current = onRevealed })
  useEffect(() => {
    if (!closing) return
    cancelFlights()
    if (!results) {
      const late = setTimeout(() => revealed.current?.(), RESULTS_WITHIN_MS)
      return () => clearTimeout(late)
    }
    if (!board.current || !results.some((t) => t.votes)) return revealed.current?.()
    const release = holdMotion()
    const stop = playVoteReveal({
      board: board.current,
      totals: new Map(results.map((t) => [t.id, t.votes])),
      reorder: () => flushSync(() => setPlaced(true)),
      done: () => revealed.current?.(),
    })
    return () => { stop(); release() }
  }, [closing, results])
  useEffect(() => cancelFlights, [])

  // ---- voting
  /** The votes as they are now: of two quick taps the second counts with the first. */
  const myVotesNow = useCallback(() => useRetroStore.getState().votes.filter((v) => v.participant_id === participantId), [participantId])
  const place = (topic: Topic) => board.current?.querySelector(`[data-topic="${topic.id}"] [data-mine]`)

  const handleVote = useCallback(async (topic: Topic) => {
    const retroId = useRetroStore.getState().retro?.id
    if (!retroId || !participantId) return
    if (myVotesNow().length >= voteLimit) {
      toast.error('No votes remaining')
      return
    }
    flyToken(tray.current?.querySelector('[data-token="next"]'), place(topic))

    // The vote keeps this id once saved, so its row and the answer refer to the same vote.
    const vote: VoteRow = { id: crypto.randomUUID(), retro_id: retroId, card_id: topic.cardId, participant_id: participantId, created_at: new Date().toISOString() }
    addVote(vote, 'own')
    setUnderWay((n) => n + 1)
    const result = await saveVote(supabase, vote)
    setUnderWay((n) => n - 1)

    const now = useRetroStore.getState()
    if (now.retro?.id !== retroId) return
    // Taken back meanwhile: that request has the last word.
    const stillShown = now.votes.some((v) => v.id === vote.id)
    if (!result) {
      // No answer: it may have been saved. The next reads decide.
      if (stillShown) addVote(vote, 'notice')
      toast.warning(NO_ANSWER)
    } else if (result.vote) {
      if (stillShown) addVote(result.vote)
    } else {
      removeVote(vote.id)
      if (stillShown) toast.error(result.error)
    }
  }, [supabase, participantId, voteLimit, myVotesNow, addVote, removeVote])

  const handleRemoveVote = useCallback(async (topic: Topic) => {
    const retroId = useRetroStore.getState().retro?.id
    const vote = myVotesNow().find((v) => topic.cards.some((c) => c.id === v.card_id))
    if (!retroId || !vote) return
    flyToken(place(topic), tray.current?.querySelector('[data-token="next"]') ?? tray.current)
    removeVote(vote.id, 'own')
    setUnderWay((n) => n + 1)
    const result = await deleteVote(supabase, vote.id)
    setUnderWay((n) => n - 1)

    if (useRetroStore.getState().retro?.id !== retroId) return
    if (!result) {
      removeVote(vote.id, 'notice')
      toast.warning(NO_ANSWER)
    } else if (result.error) {
      addVote(vote, 'notice')
      toast.error('Failed to remove vote')
    } else {
      removeVote(vote.id, 'notice')
    }
  }, [supabase, myVotesNow, addVote, removeVote])

  const winner = placed ? results?.[0] : undefined

  return (
    <div className="flex h-full flex-col p-4 sm:p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 sm:mb-6">
        <div>
          <div className="flex items-center gap-4">
            <h2 className="whitespace-nowrap text-xl font-bold sm:text-2xl">Voting Phase</h2>
            {!closing && config.phaseTimers?.vote && retro?.phase_started_at && (
              <PhaseTimer
                durationMinutes={config.phaseTimers.vote}
                startedAt={retro.phase_started_at}
                isHost={!!isOwner}
                retroId={retro.id}
                phase="vote"
              />
            )}
          </div>
          <TokenTray ref={tray} limit={voteLimit} remaining={votesRemaining} className="mt-3" />
        </div>
        {retro && (
          <div className="flex min-h-9 items-center gap-2">
            {closing
              ? <Button variant="outline" onClick={onRevealed}>Skip</Button>
              : <PhaseControls retro={retro} isModerator={!!isOwner} />}
          </div>
        )}
      </div>
      <p className="sr-only" role="status">
        {winner ? `Voting is over. First topic: ${nameOf(winner).slice(0, 120)}, ${winner.votes} ${winner.votes === 1 ? 'vote' : 'votes'}.` : ''}
      </p>

      <div ref={board} data-revealing={closing || undefined} className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 group-has-[[data-poll-beside]]/retro:max-[1700px]:lg:grid-cols-3">
        {shown.map((topic) => (
          <VoteCard
            key={topic.id}
            topic={topic}
            mine={topic.cards.reduce((sum, c) => sum + (mine.get(c.id) ?? 0), 0)}
            canVote={votesRemaining > 0 && !!participantId}
            total={closing ? (results?.find((t) => t.id === topic.id)?.votes ?? 0) : undefined}
            onVote={handleVote}
            onTakeBack={handleRemoveVote}
          />
        ))}
      </div>
    </div>
  )
}

/** One topic: a group, or a card. A vote for one of them does not render the others. */
const VoteCard = memo(function VoteCard({ topic, mine, canVote, total, onVote, onTakeBack }: {
  topic: Topic
  mine: number
  canVote: boolean
  /** Known only once voting is over. */
  total?: number
  onVote: (topic: Topic) => void
  onTakeBack: (topic: Topic) => void
}) {
  const closed = total !== undefined
  const footer = (
    <div className="@container flex flex-wrap items-center justify-between gap-2 border-t pt-3">
      <VoteTotal counting={total} />
      <div className={cn('flex items-center gap-1.5', closed && 'pointer-events-none')} role="group" aria-label="Your votes" inert={closed}>
        <span className="mr-0.5 hidden text-xs text-muted-foreground @[9rem]:inline" aria-hidden="true">Yours</span>
        <button
          onClick={() => onTakeBack(topic)}
          disabled={!mine}
          aria-label="Remove a vote"
          title="Remove a vote"
          className="flex h-7 w-7 shrink-0 pointer-coarse:h-10 pointer-coarse:w-10 items-center justify-center rounded-full border border-border text-muted-foreground transition-colors hover:border-destructive/40 hover:bg-destructive/10 hover:text-destructive disabled:pointer-events-none disabled:opacity-30"
        >
          <Minus className="h-3.5 w-3.5" />
        </button>
        <motion.div
          key={mine}
          data-mine
          initial={{ scale: 1.25 }}
          animate={{ scale: 1 }}
          transition={{ type: 'spring', stiffness: 500, damping: 20 }}
          className={cn(
            "flex h-7 min-w-7 items-center justify-center rounded-full px-1.5 text-sm font-semibold tabular-nums",
            mine > 0 ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"
          )}
        >
          {mine}
        </motion.div>
        <button
          onClick={() => onVote(topic)}
          disabled={!canVote}
          aria-label="Add a vote"
          title={canVote ? "Add a vote" : "No votes remaining"}
          className="flex h-7 w-7 shrink-0 pointer-coarse:h-10 pointer-coarse:w-10 items-center justify-center rounded-full border border-primary/30 text-primary transition-colors hover:bg-primary hover:text-primary-foreground disabled:pointer-events-none disabled:border-border disabled:text-muted-foreground disabled:opacity-40"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  )
  if (topic.group) return (
    <Card data-topic={topic.id} className={cn('relative flex flex-col border-primary/50 bg-primary/5 transition-shadow', mine > 0 && 'ring-2 ring-primary/40')}>
      <CardContent className="flex flex-1 flex-col p-4 pt-4">
        <div className="mb-2 text-sm font-semibold text-primary">{topic.group.name}</div>
        <div className="mb-4 flex-1 space-y-2">
          {topic.cards.map(card => (
            <DesignedPanel key={card.id} card={card} className="rounded border bg-background p-2 text-sm shadow-sm wrap-anywhere">
              <CardFace card={card} />
              <CardReactions cardId={card.id} className="mt-2" />
            </DesignedPanel>
          ))}
        </div>
        {footer}
      </CardContent>
    </Card>
  )
  const [card] = topic.cards
  return (
    <Card data-topic={topic.id} className={cn('relative transition-shadow', mine > 0 && 'ring-2 ring-primary/40 border-primary/40')}>
      <CardContent className="p-4 pt-8">
        <DesignedPanel card={card} className="mb-4 wrap-anywhere">
          <CardFace card={card} />
          <CardReactions cardId={card.id} className="mt-3" />
        </DesignedPanel>
        {footer}
      </CardContent>
    </Card>
  )
})
