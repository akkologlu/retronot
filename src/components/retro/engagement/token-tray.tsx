import type { Ref } from 'react'
import { cn } from '@/lib/utils'

/** Up to here every vote has its own coin. */
const COINS = 8
const STACK = 3

/** The votes one has left, as coins and as a number. The first coin is the next to go. */
export function TokenTray({ ref, limit, remaining, className }: { ref?: Ref<HTMLDivElement>; limit: number; remaining: number; className?: string }) {
  const stacked = limit > COINS
  const coins = stacked ? Math.min(STACK, remaining) : limit
  return (
    <div ref={ref} data-testid="vote-tray" className={cn('inline-flex min-h-9 items-center gap-3 rounded-full border bg-muted/40 py-1.5 pl-3 pr-4', className)}>
      <span className={cn('flex items-center', stacked ? '-space-x-3' : '-space-x-1')} aria-hidden="true">
        {Array.from({ length: coins }, (_, i) => {
          const spent = !stacked && i >= remaining
          return <span key={i} data-token={i === (stacked ? coins : remaining) - 1 ? 'next' : undefined} className={cn('vote-token', spent && 'vote-token-spent')} />
        })}
      </span>
      <span className="text-sm font-medium" role="status">
        {remaining > 0
          ? <><span className="tabular-nums">{remaining}</span> <span className="font-normal text-muted-foreground">vote{remaining !== 1 ? 's' : ''} left</span></>
          : <span className="text-muted-foreground">No votes left</span>}
      </span>
    </div>
  )
}
