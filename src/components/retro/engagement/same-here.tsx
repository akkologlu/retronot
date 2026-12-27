'use client'

import { memo } from 'react'
import { Hand } from 'lucide-react'
import { cn } from '@/lib/utils'
import { saySame } from '@/lib/engagement/actions'
import { useWish } from '@/lib/engagement/store'

/** "I know this too": a number and one's own part in it, never who. It changes nothing about votes or order. */
export const SameHere = memo(function SameHere({ cardId, total, mine, className }: { cardId: string; total: number; mine: boolean; className?: string }) {
  const wish = useWish<boolean>(`same:${cardId}`)
  const on = wish ?? mine
  const count = Math.max(0, total + Number(on) - Number(mine))
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={`Same here${count ? `: ${count} ${count === 1 ? 'person' : 'people'}${on ? ', including you' : ''}` : ''}`}
      onClick={() => saySame(cardId, !on)}
      className={cn(
        'inline-flex h-8 items-center gap-1.5 rounded-full border bg-background px-3 text-sm font-medium text-foreground transition-colors hover:border-primary pointer-coarse:h-10',
        'outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
        on && 'border-primary bg-[color-mix(in_oklab,var(--primary)_16%,var(--background))]',
        className,
      )}
    >
      <Hand className={cn('size-4', on && 'same-here-on')} aria-hidden="true" />
      Same here{on || count ? '' : '!'}
      {count > 0 && <span className="tabular-nums">· {count}</span>}
    </button>
  )
})
