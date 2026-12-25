'use client'

import { useState } from 'react'
import { BarChart3, Check, Loader2, X } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { createClient } from '@/lib/supabase/client'
import { shownParticipants } from '@/lib/participants'
import { useRetroStore } from '@/lib/store/retro-store'
import { answerPoll, closePoll } from '@/lib/engagement/actions'
import { HIDDEN_ANSWERS, RESULTS_FROM, type Poll } from '@/lib/engagement/catalog'
import { useEngagementStore } from '@/lib/engagement/store'
import { PollResults } from './poll-results'

/** Takes no focus when it appears: somebody may be writing. */
export function PollPanel({ poll, isModerator, onDismiss, onNew, className }: {
  poll: Poll
  isModerator: boolean
  onDismiss: () => void
  onNew: () => void
  className?: string
}) {
  const retro = useRetroStore((s) => s.retro)
  const participants = useRetroStore((s) => s.participants)
  const wish = useEngagementStore((s) => s.wishes[`poll:${poll.id}`] as number | undefined)
  const [closing, setClosing] = useState(false)
  if (!retro) return null

  const mine = wish ?? poll.mine
  const people = Math.max(shownParticipants(retro, participants).length, poll.answered)
  const over = retro.phase === 'summary' || !!retro.archived_at

  const close = async () => {
    setClosing(true)
    const result = await closePoll(createClient(), retro.id, poll.id)
    setClosing(false)
    if ('problem' in result) toast.error(result.problem)
  }

  return (
    <section aria-label="Quick poll" data-testid="poll-panel" className={cn('flex flex-col gap-3.5 bg-card p-4 text-sm', className)}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><BarChart3 className="h-3.5 w-3.5" aria-hidden="true" />{poll.open ? 'Quick poll' : 'Poll results'}</p>
          <h3 id={`poll-${poll.id}`} className="break-words text-base font-semibold leading-snug">{poll.question}</h3>
        </div>
        <Button variant="ghost" size="icon" className="-mr-2 -mt-2 size-9 text-muted-foreground" aria-label="Hide the poll" onClick={onDismiss}><X /></Button>
      </div>

      {poll.open ? (
        <>
          <div className="space-y-2" role="group" aria-labelledby={`poll-${poll.id}`}>
            {poll.options.map((option, i) => {
              const own = mine === i + 1
              return (
                <button
                  key={i}
                  type="button"
                  aria-pressed={own}
                  onClick={() => { if (!own) answerPoll(createClient(), poll.id, i + 1) }}
                  className={cn(
                    'flex min-h-11 w-full items-center gap-2.5 rounded-lg border bg-background px-3 py-2 text-left outline-none transition-colors hover:border-primary/60 focus-visible:ring-[3px] focus-visible:ring-ring/50',
                    own && 'border-primary bg-primary/10 font-medium ring-1 ring-primary',
                  )}
                >
                  <span className={cn('flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-foreground/30', own && 'border-primary bg-primary text-primary-foreground')}>
                    {own && <Check className="h-3 w-3" />}
                  </span>
                  <span className="min-w-0 break-words">{option}</span>
                </button>
              )
            })}
          </div>
          <div className="space-y-1.5 text-xs text-muted-foreground">
            <p aria-live="polite" className="min-h-4">
              {wish !== undefined ? 'Saving…' : mine ? 'Saved until the poll closes, for 24 hours at most. You can change it.' : HIDDEN_ANSWERS}
            </p>
            <div className="h-1.5 overflow-hidden rounded-full bg-foreground/10" aria-hidden="true">
              <div className="h-full origin-left rounded-full bg-primary/60 transition-transform duration-500 motion-reduce:transition-none" style={{ transform: `scaleX(${people ? poll.answered / people : 0})` }} />
            </div>
            <p className="tabular-nums">{poll.answered} of {people} answered</p>
          </div>
          {isModerator && !over && (
            <div className="space-y-1.5">
              <Button size="sm" variant="outline" className="w-full" disabled={closing} onClick={close}>
                {closing && <Loader2 className="animate-spin" />}Close poll and show results
              </Button>
              {poll.answered < RESULTS_FROM && <p className="text-xs text-muted-foreground">With fewer than {RESULTS_FROM} answers the results stay hidden: they would point to single people.</p>}
            </div>
          )}
        </>
      ) : (
        <>
          <PollResults poll={poll} />
          {isModerator && !over && <Button size="sm" variant="outline" onClick={onNew}>New poll</Button>}
        </>
      )}
    </section>
  )
}
