'use client'

import { useEffect, useRef, useState } from 'react'
import { SmilePlus } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { LIVE_REACTION_IDS, LIVE_REACTIONS } from '@/lib/engagement/catalog'
import { reactLive } from '@/lib/engagement/actions'
import { liveReactionsOn } from '@/lib/engagement/flags'
import { listeners } from '@/lib/engagement/sync'
import { liveEffects, refillMs, type Floating } from '@/lib/engagement/live-effects'
import { DockButton } from './dock-button'

const LANE_PX = 30

/** Where reactions float. It takes no clicks and is not read out: it says nothing that matters. */
export const LiveLayer = () => (liveReactionsOn() ? <Layer /> : null)

function Layer() {
  const [floating, setFloating] = useState<Floating[]>([])
  useEffect(() => liveEffects.listen(setFloating), [])
  return (
    <div
      aria-hidden="true"
      data-testid="live-layer"
      className="pointer-events-none fixed bottom-20 left-1/2 z-30 h-80 w-[180px] -translate-x-1/2 md:bottom-6 md:left-auto md:right-6 md:translate-x-0"
    >
      {floating.map(({ id, reaction, lane }) => (
        <span key={id} className="live-float" data-emoji={LIVE_REACTIONS[reaction].emoji} style={{ left: lane * LANE_PX }} onAnimationEnd={(e) => { if (e.target === e.currentTarget && !e.pseudoElement) liveEffects.done(id) }}>
          {LIVE_REACTIONS[reaction].emoji}
        </span>
      ))}
    </div>
  )
}

export function LivePicker() {
  const [resting, setResting] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])

  return (
    <Popover>
      <PopoverTrigger asChild>
        <DockButton label="React" icon={<SmilePlus className="size-4" />} />
      </PopoverTrigger>
      <PopoverContent side="top" align="start" collisionPadding={8} className="w-auto p-2">
        <div className="grid grid-cols-5 gap-1" role="group" aria-label="Send a live reaction">
          {LIVE_REACTION_IDS.map((id) => (
            <button
              key={id}
              type="button"
              aria-label={LIVE_REACTIONS[id].label}
              title={LIVE_REACTIONS[id].label}
              onClick={() => {
                if (reactLive(id)) return
                setResting(true)
                clearTimeout(timer.current)
                timer.current = setTimeout(() => setResting(false), refillMs(listeners()))
              }}
              className={cn(
                'flex h-10 w-10 items-center justify-center rounded-md text-xl outline-none transition hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 motion-safe:active:scale-90',
                resting && 'opacity-40',
              )}
            >
              <span aria-hidden="true">{LIVE_REACTIONS[id].emoji}</span>
            </button>
          ))}
        </div>
        <p className="mt-1.5 px-1 text-[11px] text-muted-foreground" aria-live="polite">
          {resting ? 'One moment, then you can send more' : 'Floats over everyone’s screen, without your name'}
        </p>
      </PopoverContent>
    </Popover>
  )
}
