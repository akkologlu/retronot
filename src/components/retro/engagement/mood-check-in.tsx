'use client'

import { useState, type CSSProperties } from 'react'
import { Check } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { createClient } from '@/lib/supabase/client'
import { shownParticipants } from '@/lib/participants'
import { useRetroStore } from '@/lib/store/retro-store'
import { MOOD_COLOURS, MOOD_IDS, MOODS, ANSWERS_NOTE } from '@/lib/engagement/catalog'
import { chooseMood } from '@/lib/engagement/actions'
import { useEngagementStore, useMoodChoice } from '@/lib/engagement/store'
import { MoodFace } from './mood-face'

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
      <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => setSkipped(false)}>
        <MoodFace mood="good" className="size-5" /> How did this sprint feel?
      </Button>
    )

  return (
    <section aria-labelledby="mood-question" className="w-full shrink-0 rounded-xl border bg-card p-4 shadow-sm sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 id="mood-question" className="text-lg font-semibold leading-snug">How did this sprint feel?</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            Optional. {ANSWERS_NOTE}
          </p>
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="-mr-2 -mt-1 shrink-0 text-muted-foreground"
          onClick={() => {
            if (mine) chooseMood(createClient(), retro.id, null)
            else setSkipped(true)
          }}
        >
          {mine ? 'Clear' : 'Skip'}
        </Button>
      </div>
      <div className="mt-4 grid grid-cols-4 gap-1.5 sm:grid-cols-8 in-[.lobby-pair]:lg:grid-cols-4" role="group" aria-labelledby="mood-question">
        {MOOD_IDS.map((id) => (
          <button
            key={id}
            type="button"
            aria-pressed={mine === id}
            onClick={() => { if (mine !== id) chooseMood(createClient(), retro.id, id) }}
            style={{ '--mood': MOOD_COLOURS[id] } as CSSProperties}
            className="mood-choice group/face flex min-h-20 flex-col items-center gap-1.5 rounded-xl px-0.5 py-2.5 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <MoodFace mood={id} className={cn('mood-drawing h-12 w-12 sm:h-14 sm:w-14', mine === id ? 'mood-picked' : mine && 'opacity-85 group-hover/face:opacity-100')} />
            <span className="text-center text-xs font-medium leading-tight tracking-tight">{MOODS[id]}</span>
          </button>
        ))}
      </div>
      <div className="mt-3 flex min-h-5 items-center justify-between gap-3 text-xs text-muted-foreground">
        <span aria-live="polite" className="flex items-center gap-1">
          {saving ? 'Saving…' : mine ? <><Check className="h-3.5 w-3.5 text-green-600 dark:text-green-500" /> Saved until the retro starts, for 24 hours at most. You can change it.</> : null}
        </span>
        {mood.answered > 0 && <span className="shrink-0 tabular-nums">{mood.answered} of {people} checked in</span>}
      </div>
    </section>
  )
}
