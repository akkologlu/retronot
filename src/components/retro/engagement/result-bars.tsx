import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

export type ResultRow = {
  key: string
  label: string
  icon?: ReactNode
  n: number
  /** Without one: the colour of the app. What a row stands for is always written next to it. */
  colour?: string
  /** Ahead of the others: a word that says so, next to its label. */
  lead?: ReactNode
}

/** Totals of a team. */
export function ResultBars({ rows, still }: { rows: ResultRow[]; still?: boolean }) {
  const total = rows.reduce((sum, r) => sum + r.n, 0)
  const someLead = rows.some((r) => r.lead)
  return (
    <ul className={someLead ? 'space-y-1' : 'space-y-2.5'}>
      {rows.map(({ key, label, icon, n, colour, lead }) => {
        const percent = total ? Math.round((n / total) * 100) : 0
        return (
          <li key={key} data-lead={lead ? true : undefined}
            className={cn('flex items-center gap-2.5 text-[13px]', someLead && 'rounded-lg border border-transparent px-2.5 py-2', lead && 'border-primary/35 bg-primary/10')}>
            {icon}
            <div className="min-w-0 flex-1">
              {lead}
              <div className="flex items-baseline justify-between gap-3">
                <span className={cn('min-w-0 break-words leading-snug', lead && 'font-semibold')}>{label}</span>
                <span className="shrink-0 tabular-nums text-xs text-muted-foreground"><span className="text-[13px] font-semibold text-foreground">{percent}%</span> · {n}</span>
              </div>
              <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-foreground/10" aria-hidden="true">
                <div className={cn('h-full rounded-full bg-primary', !still && 'result-bar', someLead && !lead && 'opacity-50')} style={{ width: `${percent}%`, backgroundColor: colour }} />
              </div>
            </div>
          </li>
        )
      })}
    </ul>
  )
}
