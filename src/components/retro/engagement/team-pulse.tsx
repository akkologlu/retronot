'use client'

import { cn } from '@/lib/utils'
import { useEngagementStore } from '@/lib/engagement/store'
import { MoodResults } from './mood-results'
import { PollResults } from './poll-results'

/** One more column of the summary, if there was a check-in or a poll. */
export function TeamPulse({ capturing }: { capturing: boolean }) {
  const mood = useEngagementStore((s) => s.mood)
  const polls = useEngagementStore((s) => s.polls)
  const checkedIn = !!mood && !mood.open && mood.answered > 0
  const closed = polls?.filter((p) => !p.open) ?? []
  if (!checkedIn && !closed.length) return null

  return (
    <div data-testid="team-pulse" data-file="column" className={cn('w-80 flex flex-col bg-muted/30 rounded-lg p-4 border', capturing ? 'h-auto' : 'h-full')}>
      <div data-file="heading" className="font-semibold mb-4 px-2 py-1 rounded w-fit bg-primary/10 text-primary dark:text-foreground">Team pulse</div>
      <div data-file="list" className={cn('flex-1 space-y-4 pr-2', capturing ? 'overflow-visible h-auto' : 'overflow-y-auto overflow-x-hidden thin-scrollbar')}>
        {checkedIn && (
          <section className="rounded-xl border bg-card p-4 shadow-sm">
            <h2 className="mb-3 text-sm font-semibold">Team Mood</h2>
            <MoodResults mood={mood} still={capturing} />
          </section>
        )}
        {closed.map((poll) => (
          <section key={poll.id} className="rounded-xl border bg-card p-4 shadow-sm">
            <h2 className="mb-3 break-words text-sm font-semibold">{poll.question}</h2>
            <PollResults poll={poll} still={capturing} />
          </section>
        ))}
      </div>
    </div>
  )
}
