'use client'

import { memo, type CSSProperties } from 'react'
import { Check } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { useRetroStore } from '@/lib/store/retro-store'
import { WORD_IDS, WORDS, type WordId } from '@/lib/engagement/catalog'
import { chooseWord } from '@/lib/engagement/actions'
import { useEngagementStore, useWish } from '@/lib/engagement/store'

const FULL_AT = 20
/** 0 for one person, 1 for seven, 2.1 at most: by the square root, so that the area tells the number. */
const growth = (n: number) => (Math.sqrt(Math.min(Math.max(n, 1), FULL_AT)) - 1) / (Math.sqrt(7) - 1)
/**
 * The height of a bubble, as a part of its place. It depends on nothing but the own number:
 * a bubble never shrinks because another one grows, and never leaves its place.
 */
export const bubbleSize = (n: number) => (n <= 0 ? 0.5 : Math.min(1, 0.58 + 0.2 * growth(n)))
/** The number in it: seven is written 30 % larger than one, and bolder. The word stays as it is. */
export const countSize = (n: number) => 1 + 0.3 * growth(n)
export const countWeight = (n: number) => Math.min(800, Math.round(500 + 200 * growth(n)))

/** One word for the sprint, in the lobby. Nothing waits for it. */
export function OneWord() {
  const retroId = useRetroStore((s) => s.retro?.id)
  const words = useEngagementStore((s) => s.words)
  const totals = useEngagementStore((s) => s.wordTotals)
  const wish = useWish<WordId>('word')
  const unsure = useWish<boolean>('word:unsure')
  if (!retroId || !words?.open) return null

  const mine = words.mine ?? wish ?? null
  const note = words.mine ? null : unsure ? "We couldn't confirm it." : wish ? 'Saving…' : null
  return (
    <section aria-labelledby="word-question" className="w-full shrink-0 rounded-xl border bg-card p-4 shadow-sm sm:p-5">
      <h2 id="word-question" className="text-lg font-semibold leading-snug">How would you describe this sprint?</h2>
      <p className="mt-1 text-xs text-muted-foreground">
        Optional. Choose one · final once submitted. Everyone sees the totals, not who chose what.
      </p>
      <div className="mt-3 grid grid-cols-3 gap-1 sm:grid-cols-4" role="group" aria-labelledby="word-question">
        {WORD_IDS.map((id, i) => (
          <WordBubble
            key={id}
            id={id}
            hue={i}
            count={(totals?.counts[id] ?? 0) + (wish === id && !words.mine ? 1 : 0)}
            mine={mine === id}
            locked={mine !== null}
            retroId={retroId}
          />
        ))}
      </div>
      <div className="mt-2 flex min-h-8 items-center gap-2 text-xs text-muted-foreground" aria-live="polite">
        {words.mine && <span className="flex items-center gap-1"><Check className="h-3.5 w-3.5 text-green-600 dark:text-green-500" /> You chose “{WORDS[words.mine]}”.</span>}
        {note}
        {unsure && wish && !words.mine && (
          <Button variant="outline" size="sm" className="h-8" onClick={() => chooseWord(retroId, wish)}>Try “{WORDS[wish]}” again</Button>
        )}
      </div>
    </section>
  )
}

const WordBubble = memo(function WordBubble({ id, hue, count, mine, locked, retroId }: { id: WordId; hue: number; count: number; mine: boolean; locked: boolean; retroId: string }) {
  return (
    <button
      type="button"
      aria-pressed={mine}
      aria-disabled={locked}
      aria-label={`${WORDS[id]}${count ? `, chosen ${count} ${count === 1 ? 'time' : 'times'}` : ''}`}
      onClick={() => { if (!locked) chooseWord(retroId, id) }}
      style={{ '--word-hue': hue * 30 + 15, '--word-size': bubbleSize(count) } as CSSProperties}
      className={cn('word relative isolate flex h-16 min-w-0 flex-col items-center justify-center rounded-xl outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50', locked ? 'cursor-default' : 'word-free')}
    >
      <span className="word-bubble" aria-hidden="true" />
      <span className="max-w-full text-xs font-medium leading-tight wrap-break-word">{WORDS[id]}</span>
      {count > 0 && <span className="word-count text-[13px] leading-4 tabular-nums" style={{ '--count-size': countSize(count), fontWeight: countWeight(count) } as CSSProperties} aria-hidden="true">{count}</span>}
    </button>
  )
})
