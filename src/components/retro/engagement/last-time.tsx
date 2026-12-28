'use client'

import { useState } from 'react'
import { X } from 'lucide-react'
import { useRetroStore } from '@/lib/store/retro-store'
import type { Recap } from '@/lib/engagement/catalog'
import { useEngagementStore } from '@/lib/engagement/store'

const HIDDEN = 'retronot:last-time'
const isHidden = (key: string) => { try { return sessionStorage.getItem(HIDDEN) === key } catch { return false } }
const hide = (key: string) => { try { sessionStorage.setItem(HIDDEN, key) } catch { /* Until the page is loaded again. */ } }

/** Fixed sentences around what the team wrote itself. At most three, and only what the database gave. */
export function sentences({ topics, done, open }: Recap): { before: string; quotes: string[]; after: string }[] {
  const lines = []
  if (topics) lines.push({ before: 'Last time we talked about', quotes: topics, after: '.' })
  if (open?.carried) lines.push({ before: 'Still with us:', quotes: [open.text], after: '.' })
  else if (open) lines.push({ before: topics ? 'We agreed on' : 'Last time we agreed on', quotes: [open.text], after: '.' })
  if (done) lines.push({ before: '', quotes: [done], after: ' got done.' })
  return lines
}

/** What this team did in its last finished retro. Nothing is shown, not even a title, when there is nothing to tell. */
export function LastTime() {
  const recap = useEngagementStore((s) => s.recap)
  const key = useRetroStore((s) => `${s.userId}:${s.retro?.id}`)
  const [closed, setClosed] = useState('')
  if (!recap || closed === key || isHidden(key)) return null
  return (
    <section aria-labelledby="last-time" className="flex w-full max-w-2xl shrink-0 items-start gap-2 rounded-xl border border-dashed bg-card/60 py-2.5 pl-4 pr-2">
      <div className="min-w-0 flex-1">
        <h2 id="last-time" className="text-xs font-medium text-muted-foreground">Previously on RetroNot</h2>
        <p className="mt-0.5 text-sm leading-relaxed wrap-break-word">
          {sentences(recap).map(({ before, quotes, after }, i) => (
            <span key={i}>
              {i > 0 && ' '}{before && `${before} `}
              {quotes.map((q, j) => <span key={j}>{j > 0 && ' and '}<span className="font-medium">“{q}”</span></span>)}
              {after}
            </span>
          ))}
        </p>
      </div>
      <button
        type="button"
        aria-label="Hide what happened last time"
        onClick={() => { hide(key); setClosed(key) }}
        className="shrink-0 rounded-md p-1.5 text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 pointer-coarse:p-2.5"
      >
        <X className="size-4" />
      </button>
    </section>
  )
}
