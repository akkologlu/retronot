'use client'

import { memo, useState, type CSSProperties } from 'react'
import { cn } from '@/lib/utils'
import { useRetroStore } from '@/lib/store/retro-store'
import { ARRIVED } from '@/lib/engagement/catalog'
import { watchEffect } from '@/lib/engagement/motion'
import { useEngagementStore } from '@/lib/engagement/store'

/** Where the rocket is at each step, along the way from its start to the planet. */
const AT = [0, 0.26, 0.52, 0.78, 1] as const
/** From left to right: how far along, how far down (px), size, and whether it is a star with rays. */
const STARS = [[7, 10, 1.1], [17, 45, 1.2], [20, 9, 3.6, true], [35, 47, 3, true], [38, 12, 1.1], [47, 7, 1.4], [59, 45, 1.2], [63, 10, 3.6, true], [74, 47, 1.1], [83, 8, 1.3], [87, 46, 3, true]] as const
const ray = (r: number) => `M0 ${-r}Q${r * .16} ${-r * .16} ${r} 0Q${r * .16} ${r * .16} 0 ${r}Q${-r * .16} ${r * .16} ${-r} 0Q${-r * .16} ${-r * .16} 0 ${-r}Z`
/** The rare small lift of the rocket shares the clock of the text effects, and rests whenever they do. */
const hover = (node: HTMLElement | null) => { if (node) return watchEffect(node, 'rocket', 'hover') }

/** With fewer people there is no rocket (089). */
const PEOPLE = 5

/**
 * The way of a rocket across the board: it comes closer to its planet as more people write.
 * It says neither who nor how many, asks for nothing and is never in the way.
 */
export const BuildTogether = memo(function BuildTogether() {
  const step = useEngagementStore((s) => s.build)
  const news = useEngagementStore((s) => s.buildNews)
  // Its place is kept until it is known, so that the columns do not move down under a pointer.
  const likely = useEngagementStore((s) => s.build === undefined && (!s.offers || s.offers.includes('build')))
  const enough = useRetroStore((s) => s.participants.length >= PEOPLE)
  // It flies once, for whoever sees it happen. What was reached before this page came, or
  // while it was away, is only where the rocket stands.
  const [seen, setSeen] = useState({ step, flies: false })
  if (seen.step !== step) setSeen({ step, flies: !!news && typeof seen.step === 'number' && typeof step === 'number' })

  if (typeof step !== 'number') return likely && enough ? <div className="journey" aria-hidden="true" /> : null
  const flies = seen.step === step && seen.flies
  return (
    <div
      role="img"
      aria-label={`A rocket on its way to a planet${step === ARRIVED ? '. It has arrived' : ''}. The team moves it together by writing.`}
      className={cn('journey', flies && 'journey-flies')}
      data-step={step}
      style={{ '--at': AT[step] } as CSSProperties}
    >
      <Sky />
      <div className="journey-path" aria-hidden="true">
        <span className="journey-ahead" />
        <span className="journey-glow" />
        <span className="journey-trail" />
        {AT.slice(0, ARRIVED).map((at, i) => <span key={i} className={cn('journey-dot', i < step && 'journey-passed')} style={{ left: `${at * 100}%` }} />)}
        <div className="journey-carrier">
          <div ref={hover} className="journey-rocket"><Rocket key={step} /></div>
        </div>
      </div>
      <Planet />
    </div>
  )
})

const Sky = memo(function Sky() {
  return (
    <svg className="journey-sky" aria-hidden="true">
      {STARS.map(([x, y, r, rays], i) => (
        <svg key={i} x={`${x}%`} y={y} overflow="visible" className={i % 3 === 1 ? 'journey-star-warm' : 'journey-star'}>
          {rays ? <path d={ray(r)} /> : <circle r={r} />}
        </svg>
      ))}
    </svg>
  )
})

/** A new one for every step, so that its flame burns from the beginning. */
function Rocket() {
  return (
    <svg viewBox="0 0 64 34" className="block size-full" overflow="visible">
      <defs>
        <linearGradient id="journey-hull" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#fff" /><stop offset=".55" stopColor="#f5f5ff" /><stop offset="1" stopColor="#cfd2f3" /></linearGradient>
        <linearGradient id="journey-nose" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#8f7bff" /><stop offset="1" stopColor="#5b3fd6" /></linearGradient>
        <linearGradient id="journey-glass" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#8be9ff" /><stop offset="1" stopColor="#1b9fe6" /></linearGradient>
        <linearGradient id="journey-fire" x1="1" y1="0" x2="0" y2="0"><stop offset="0" stopColor="#ffd23f" /><stop offset=".5" stopColor="#ff9f1c" /><stop offset="1" stopColor="#ff6b35" stopOpacity=".15" /></linearGradient>
      </defs>
      <g className="journey-flame">
        <path d="M15 11.500C9 11.500 4 14 -1 17c5 3 10 5.500 16 5.500z" fill="url(#journey-fire)" />
        <path d="M15 14c-3.500 0-6.500 1.300-9.500 3 3 1.700 6 3 9.500 3z" fill="#fff3b0" />
      </g>
      <path d="M31 8.500 19.500 1.200c-1.600-1-3.300.2-3 2L18 11z" fill="#4f46e5" />
      <path d="M31 25.500 19.500 32.800c-1.600 1-3.300-.2-3-2L18 23z" fill="#9333ea" />
      <rect x="13" y="11.500" width="5" height="11" rx="1.800" fill="#3a3291" />
      <path d="M17 9.500C28 5.500 46 5.500 60.500 17 46 28.500 28 28.500 17 24.500c-1.300-4.500-1.300-10.500 0-15z" fill="url(#journey-hull)" stroke="#5a55b8" strokeWidth="1.100" />
      <path d="M49.500 10.400C53.500 12.200 57.200 14.400 60.500 17c-3.300 2.600-7 4.800-11 6.600 1.500-4 1.500-9.200 0-13.200z" fill="url(#journey-nose)" />
      <path d="M22.500 8.200c-1.200 5.600-1.200 12 0 17.600" fill="none" stroke="#b9bbea" strokeWidth="1.200" />
      <circle cx="38.500" cy="16.500" r="5.200" fill="#4338ca" />
      <circle cx="38.500" cy="16.500" r="3.700" fill="url(#journey-glass)" />
      <path d="M36.300 15.800a2.400 2.400 0 0 1 1.900-1.800" fill="none" stroke="#fff" strokeWidth="1.100" strokeLinecap="round" />
      <path d="M14.500 15.600H27a1.400 1.400 0 0 1 0 2.800H14.500z" fill="#7c3aed" />
    </svg>
  )
}

const SPARKS = [[8, 6, 4], [34, -1, 3.200], [60, 7, 4], [64, 36, 3.200], [32, 47, 3.600], [3, 38, 3]] as const
const COLOURS = ['#ffb627', '#ff7eb6', '#22c7d6'] as const

const Planet = memo(function Planet() {
  return (
    <svg viewBox="0 0 66 46" className="journey-planet" aria-hidden="true" overflow="visible">
      <defs>
        <linearGradient id="journey-globe" x1="0" y1="0" x2=".6" y2="1"><stop offset="0" stopColor="#ffb454" /><stop offset=".5" stopColor="#ff8757" /><stop offset="1" stopColor="#f2527d" /></linearGradient>
        <linearGradient id="journey-ring" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#ff9ec4" /><stop offset=".5" stopColor="#ffd0a8" /><stop offset="1" stopColor="#f472b6" /></linearGradient>
        <clipPath id="journey-round"><circle cx="34" cy="23" r="15.500" /></clipPath>
      </defs>
      <g className="journey-globe">
        <path d="M7.300 32.400C3.800 27.700 14 18.500 30 12.500S59.600 7.900 61.200 13.300" fill="none" stroke="url(#journey-ring)" strokeWidth="3" strokeLinecap="round" />
        <circle cx="34" cy="23" r="15.500" fill="url(#journey-globe)" />
        <g clipPath="url(#journey-round)">
          <path d="M16 18c8-4.500 22-8 36-6.500v4.200C38 14.500 25 17.500 16 22z" fill="#ffd08a" opacity=".75" />
          <path d="M18 34c10-1 22-4.500 33-10v4.500C41 34 29 38 18 38z" fill="#e0406f" opacity=".45" />
          <circle cx="29" cy="28.500" r="2.300" fill="#e4553f" opacity=".5" /><circle cx="40" cy="18.500" r="1.700" fill="#e4553f" opacity=".4" />
        </g>
        <path d="M7.300 32.400c2.800 4.400 17 2.900 31.700-2.600S64 18.400 61.200 13.300" fill="none" stroke="url(#journey-ring)" strokeWidth="3" strokeLinecap="round" />
      </g>
      {SPARKS.map(([x, y, r], i) => <g key={i} transform={`translate(${x} ${y})`}><path className="journey-spark" opacity="0" d={ray(r * 1.500)} fill={COLOURS[i % 3]} style={{ '--i': i } as CSSProperties} /></g>)}
    </svg>
  )
})
