import { Equal, Trophy } from 'lucide-react'
import { RESULTS_FROM, type Poll } from '@/lib/engagement/catalog'
import { ResultBars } from './result-bars'

/** Several options with the most answers, as one line of text; null if one leads or nobody answered. */
export function tieOf({ options, counts }: Pick<Poll, 'options' | 'counts'>) {
  const most = Math.max(0, ...(counts ?? []))
  const leading = options.filter((_, i) => most > 0 && counts?.[i] === most)
  return leading.length > 1 ? `Tie: ${leading.join(' · ')}` : null
}

export function PollResults({ poll, still }: { poll: Poll; still?: boolean }) {
  const { options, counts, answered } = poll
  if (!counts)
    return (
      <p className="text-xs text-muted-foreground">
        {answered === 0 ? 'Nobody answered.' : `${answered} ${answered === 1 ? 'answer' : 'answers'}.`} Results are shown only from {RESULTS_FROM} answers on: fewer would point to single people.
      </p>
    )
  const most = Math.max(0, ...counts)
  const tie = tieOf(poll)
  const Icon = tie ? Equal : Trophy
  const lead = <p className="mb-0.5 flex items-center gap-1 text-[11px] font-medium text-foreground/80"><Icon className="h-3 w-3" aria-hidden="true" />{tie ? 'Tie' : 'Most chosen'}</p>
  return (
    <div className="space-y-2">
      <ResultBars still={still} rows={options.map((label, i) => ({ key: `${i}`, label, n: counts[i] ?? 0, lead: most > 0 && counts[i] === most ? lead : undefined }))} />
      <p className="text-xs text-muted-foreground">
        {answered} answers{tie && <> · <span className="font-medium text-foreground">{tie}</span></>}
      </p>
    </div>
  )
}
