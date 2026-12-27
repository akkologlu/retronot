'use client'

import { useState } from 'react'
import { cn } from '@/lib/utils'
import { useEngagementStore } from '@/lib/engagement/store'

const SAYS = ['The launch pad is ready', 'The rocket has a body', 'The rocket has fins', 'The rocket has fuel', 'Lift-off'] as const

/**
 * A rocket that the team builds by writing: a part appears as more people join in. It says
 * neither who nor how many, asks for nothing and is never in the way.
 */
export function BuildTogether({ className }: { className?: string }) {
  const step = useEngagementStore((s) => s.build)
  // What was already there when this page came is not news: a part arrives and the rocket
  // lifts off once, for whoever sees it happen.
  const [shown, setShown] = useState({ from: step, step })
  if (shown.step !== step) setShown({ from: shown.step ?? step, step })
  if (step === null) return null
  const from = (shown.step === step ? shown.from : shown.step) ?? step
  const has = (n: number) => step >= n
  const part = (n: number) => (n > from ? 'build-new' : undefined)
  return (
    <div role="img" aria-label={`${SAYS[step]}. The team builds it together by writing.`} title={SAYS[step]} className={cn('build h-11 w-16 shrink-0 overflow-hidden rounded-lg border', className)} data-step={step}>
      <svg viewBox="0 0 64 44" className="size-full" aria-hidden="true">
        <g fill="#fff" opacity=".85"><circle cx="9" cy="9" r="1" /><circle cx="52" cy="7" r="1.2" /><circle cx="57" cy="19" r=".8" /><circle cx="16" cy="20" r=".8" /></g>
        <circle cx="46" cy="13" r="4" fill="#ffd97a" />
        <path d="M0 40c14-4 50-4 64 0v4H0z" fill="#4c4a78" />
        <path d="M22 39h20l2 3H20z" fill="#b9b6d6" />
        <path d="M43 39V18h2v21M43 23h-4M43 30h-4" stroke="#8f8cb8" strokeWidth="1.5" fill="none" />
        <g className={cn('build-rocket', has(4) && from < 4 && 'build-lifts')}>
          {has(4) && <path d="M29 37h6l-3 9z" fill="#ffb300" />}
          {has(2) && <g className={part(2)}><path d="M28 28l-5 8 5-1zM36 28l5 8-5-1z" fill="#ef5b5b" /></g>}
          {has(1) && (
            <g className={part(1)}>
              <path d="M32 9c4 4 5 9 5 15v12h-10V24c0-6 1-11 5-15z" fill="#f4f3ff" />
              <path d="M32 9c2.200 2.200 3.500 4.600 4.200 7.500h-8.400C28.500 13.600 29.800 11.200 32 9z" fill="#ef5b5b" />
              <circle cx="32" cy="21.500" r="2.400" fill="#5aa9e6" stroke="#8f8cb8" strokeWidth="1" />
            </g>
          )}
          {has(3) && <g className={part(3)}><rect x="28.500" y="27" width="7" height="7" rx="1.500" fill="#5dbb7a" /><path d="M30 30.500h4" stroke="#fff" strokeWidth="1.200" /></g>}
        </g>
      </svg>
    </div>
  )
}
