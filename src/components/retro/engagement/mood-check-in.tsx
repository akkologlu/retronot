'use client'

import { useState, type CSSProperties } from 'react'
import { Check } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { createClient } from '@/lib/supabase/client'
import { shownParticipants } from '@/lib/participants'
import { useRetroStore } from '@/lib/store/retro-store'
import { MOOD_COLOURS, MOOD_IDS, MOODS, ANSWERS_NOTE, type MoodId } from '@/lib/engagement/catalog'
import { chooseMood } from '@/lib/engagement/actions'
import { useEngagementStore, useMoodChoice } from '@/lib/engagement/store'
import { MoodFace } from './mood-face'

const gestures = new WeakMap<HTMLElement, number>()
let count = 0
/**
 * Lets a face make its gesture once (engagement.css). A choice begins it anew; otherwise one
 * that is under way goes on. Nothing of it is known to React, the retro or anybody else.
 */
function gesture(button: HTMLElement, chosen = false) {
  if (!chosen && 'lively' in button.dataset) return
  const mine = ++count
  gestures.set(button, mine)
  delete button.dataset.lively
  void button.offsetWidth // otherwise the browser sees no difference
  button.dataset.lively = chosen ? 'chosen' : ''
  const moving = button.getAnimations?.({ subtree: true }) ?? []
  void Promise.allSettled(moving.map((a) => a.finished)).then(() => {
    if (gestures.get(button) === mine) delete button.dataset.lively
  })
}

/** An offer in the lobby. Nothing waits for it. */
export function MoodCheckIn() {
  const retro = useRetroStore((s) => s.retro)
  const participants = useRetroStore((s) => s.participants)
  const mood = useEngagementStore((s) => s.mood)
  const saving = useEngagementStore((s) => 'mood' in s.wishes)
  const mine = useMoodChoice()
  const [skipped, setSkipped] = useState(false)

  if (!retro || !mood?.open) return null
  const people = Math.max(shownParticipants(retro, participants).length, mood.answered)

  if (skipped && !mine)
    return (
      <Button variant="ghost" size="sm" className="shrink-0 text-muted-foreground" onClick={() => setSkipped(false)}>
        <MoodFace mood="good" className="size-5" /> How did this sprint feel?
      </Button>
    )

  const choose = (button: HTMLElement, id: MoodId) => {
    gesture(button, true)
    if (mine !== id) chooseMood(createClient(), retro.id, id)
  }

  return (
    <section aria-labelledby="mood-question" className="flex w-full max-w-4xl shrink-0 flex-col items-center text-center">
      <h2 id="mood-question" className="text-xl font-semibold leading-snug sm:text-2xl">How did this sprint feel?</h2>
      <p className="mt-1.5 max-w-xl text-xs text-balance text-muted-foreground">
        Optional. {ANSWERS_NOTE}
      </p>
      <div className="mt-5 grid w-full max-w-md grid-cols-4 gap-x-1.5 gap-y-3 max-[359px]:gap-x-0 md:max-w-none md:grid-cols-8 md:gap-x-2" role="group" aria-labelledby="mood-question">
        {MOOD_IDS.map((id) => (
          <button
            key={id}
            type="button"
            aria-pressed={mine === id}
            onClick={(e) => choose(e.currentTarget, id)}
            onPointerEnter={(e) => { if (e.pointerType !== 'touch') gesture(e.currentTarget) }}
            onFocus={(e) => { if (e.currentTarget.matches(':focus-visible')) gesture(e.currentTarget) }}
            style={{ '--mood': MOOD_COLOURS[id] } as CSSProperties}
            className="mood-choice flex min-w-0 flex-col items-center gap-2 rounded-2xl px-0.5 pb-2.5 pt-3 max-[359px]:px-0 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <MoodFace mood={id} className={cn('mood-drawing size-13 md:size-15', mine && mine !== id && 'opacity-75')} />
            {/* In the corner of the button: some faces have a Z or a drop in their own corner. */}
            {mine === id && (
              <span className="mood-tick absolute -right-1.5 -top-1.5 grid size-5 place-items-center rounded-full bg-primary text-primary-foreground ring-2 ring-background" aria-hidden="true">
                <Check className="size-3" strokeWidth={3.5} />
              </span>
            )}
            <span className="text-center text-xs font-medium leading-tight tracking-tight max-[359px]:text-[11px] max-[359px]:tracking-tighter">{MOODS[id]}</span>
          </button>
        ))}
      </div>
      <div className="mt-3 flex min-h-8 flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span aria-live="polite" className="empty:hidden">
          {saving ? 'Saving…' : mine ? 'Saved until the retro starts, for 24 hours at most. You can change it.' : null}
        </span>
        {mood.answered > 0 && <span className="shrink-0 tabular-nums">{mood.answered} of {people} checked in</span>}
        <Button
          variant="ghost"
          size="sm"
          className="h-8 shrink-0 px-2.5 text-xs text-muted-foreground"
          onClick={() => {
            if (mine) chooseMood(createClient(), retro.id, null)
            else setSkipped(true)
          }}
        >
          {mine ? 'Clear' : 'Skip'}
        </Button>
      </div>
    </section>
  )
}
