import { MOOD_COLOURS, MOOD_IDS, MOODS, RESULTS_FROM, type Mood } from '@/lib/engagement/catalog'
import { MoodFace } from './mood-face'
import { ResultBars } from './result-bars'

/** Team Mood: totals only, and only from three answers on. */
export function MoodResults({ mood, still }: { mood: Mood; still?: boolean }) {
  const { answered, counts } = mood
  if (!counts)
    return (
      <p className="text-xs text-muted-foreground">
        {answered} {answered === 1 ? 'person' : 'people'} checked in. Totals are shown only from {RESULTS_FROM} answers on: fewer would point to single people.
      </p>
    )
  return (
    <div className="space-y-3">
      <ResultBars
        still={still}
        rows={MOOD_IDS.filter((id) => counts[id]).map((id) => ({
          key: id,
          label: MOODS[id],
          n: counts[id],
          colour: MOOD_COLOURS[id],
          icon: <MoodFace mood={id} className="h-8 w-8 shrink-0" />,
        }))}
      />
      <p className="text-xs text-muted-foreground">{answered} people checked in</p>
    </div>
  )
}

/** In one line, for the moment the retro starts. */
export const MoodGlance = ({ mood }: { mood: Mood }) => (
  <ul className="flex flex-wrap gap-x-3 gap-y-1.5">
    {MOOD_IDS.filter((id) => mood.counts?.[id])
      .sort((a, b) => mood.counts![b] - mood.counts![a])
      .map((id) => (
        <li key={id} className="flex items-center gap-1 text-xs font-semibold tabular-nums">
          <MoodFace mood={id} className="h-6 w-6 shrink-0" />
          <span className="sr-only">{MOODS[id]}: </span>
          {mood.counts![id]}
        </li>
      ))}
  </ul>
)
