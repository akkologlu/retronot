import type { ReactNode } from 'react'
import type { StickerId } from '@/lib/engagement/catalog'

// Drawn for RetroNot. Each has a pale edge, like something cut out and stuck on.
const EDGE = { stroke: '#fff', strokeWidth: 5, strokeLinejoin: 'round', strokeLinecap: 'round' } as const

const FLAME = 'M24 5c2 7 11 11 11 22a11 11 0 0 1-22 0c0-5 3-8 4-12 2 1 3 3 3 5 3-4 5-9 4-15z'
const CROWN = 'M8 17l8 7 8-13 8 13 8-7-4 20H12z'
const CLOUD = 'M14 28a7 7 0 0 1 0-14 10 10 0 0 1 19-2 8 8 0 0 1 1 16z'
const SPARK = 'M24 5c2 11 6 15 18 18-12 3-16 7-18 20-2-13-6-17-18-20C18 20 22 16 24 5z'
const CUP = 'M11 18h22v14a8 8 0 0 1-8 8h-6a8 8 0 0 1-8-8z'
const FACE = 'M24 7c10 0 16 7 16 16 0 4 1 6 1 9 0 2-3 3-4 1-1 4-1 8-4 8s-2-4-4-4-2 3-5 3-2-3-5-3-1 4-4 4-3-5-4-8c-1 2-4 1-4-1 0-3 1-5 1-9C8 14 14 7 24 7z'

const ART: Record<Exclude<StickerId, 'none'>, ReactNode> = {
  flame: (
    <>
      <path d={FLAME} {...EDGE} />
      <path d={FLAME} fill="#f4511e" />
      <path d="M24 19c1 4 6 6 6 11a6 6 0 0 1-12 0c0-3 2-4 3-6 1 1 1 1 2 2 1-2 2-4 1-7z" fill="#ffb300" />
      <path d="M24 28c1 2 3 3 3 5a3 3 0 0 1-6 0c0-2 2-3 3-5z" fill="#fff3c4" />
    </>
  ),
  bandage: (
    <g transform="rotate(-38 24 24)">
      <rect x="4" y="15" width="40" height="18" rx="9" {...EDGE} />
      <rect x="4" y="15" width="40" height="18" rx="9" fill="#eebd92" />
      <rect x="15" y="15" width="18" height="18" fill="#f9dfc6" />
      <g fill="#b97f50">
        {[20, 24, 28].flatMap((x) => [20, 24, 28].map((y) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.1" />))}
        {[8, 11.5, 36.5, 40].map((x) => <circle key={x} cx={x} cy="24" r="1" />)}
      </g>
    </g>
  ),
  crown: (
    <>
      <path d={CROWN} {...EDGE} />
      <path d={CROWN} fill="#f6b81a" />
      <path d="M11.6 33h24.8l-.8 4H12.4z" fill="#d18e00" />
      <g stroke="#fff" strokeWidth="1.2">
        <circle cx="8" cy="16" r="3" fill="#e0457b" /><circle cx="24" cy="10" r="3" fill="#2f8fe0" /><circle cx="40" cy="16" r="3" fill="#e0457b" />
      </g>
      <circle cx="24" cy="27" r="2.4" fill="#fff3c4" />
    </>
  ),
  rain_cloud: (
    <>
      <path d={`${CLOUD}M15 34l-2 6M24 34l-2 7M33 34l-2 6`} {...EDGE} strokeWidth="7" />
      <path d="M15 34l-2 6M24 34l-2 7M33 34l-2 6" stroke="#2f8fe0" strokeWidth="3" strokeLinecap="round" />
      <path d={CLOUD} fill="#7f93ab" />
      <path d="M14 28a7 7 0 0 1-5-12c0 6 4 8 10 8h22a8 8 0 0 1-7 4z" fill="#64778f" />
      <path d="M18 14a6 6 0 0 1 6-4" stroke="#c9d5e3" strokeWidth="2" strokeLinecap="round" fill="none" />
    </>
  ),
  spark: (
    <>
      <path d={SPARK} {...EDGE} />
      <path d={SPARK} fill="#8a5cf6" />
      <path d="M24 14c1 5 3 8 9 9-6 2-8 4-9 10-1-6-3-8-9-10 6-1 8-4 9-9z" fill="#d9c8ff" />
      <path d="M38 7c.6 2.7 1.5 3.5 4 4-2.5.6-3.4 1.5-4 4-.6-2.5-1.5-3.4-4-4 2.5-.5 3.4-1.3 4-4z" fill="#f6b81a" stroke="#fff" strokeWidth="1.5" />
    </>
  ),
  coffee: (
    <>
      <path d={`${CUP}M33 21h3a5 5 0 0 1 0 11h-3`} {...EDGE} strokeWidth="8" />
      <path d="M33 21h3a5 5 0 0 1 0 11h-4" fill="none" stroke="#1c7f79" strokeWidth="3.2" />
      <path d={CUP} fill="#2aa198" />
      <ellipse cx="22" cy="18" rx="11" ry="3" fill="#5b3418" />
      <path d="M14 23v8a5 5 0 0 0 3 5" stroke="#8fd9d2" strokeWidth="2" strokeLinecap="round" fill="none" />
      <path d="M17 12c-2-2 2-4 0-7M25 12c-2-2 2-4 0-7" stroke="#fff" strokeWidth="5" strokeLinecap="round" fill="none" />
      <path d="M17 12c-2-2 2-4 0-7M25 12c-2-2 2-4 0-7" stroke="#8a97a6" strokeWidth="2.2" strokeLinecap="round" fill="none" />
    </>
  ),
  melting: (
    <>
      <path d={FACE} {...EDGE} />
      <path d={FACE} fill="#ffc83d" />
      <path d="M13 15c3-4 7-5 11-5" stroke="#ffe59a" strokeWidth="2.5" strokeLinecap="round" fill="none" />
      <g fill="#5a3700"><ellipse cx="18" cy="21" rx="2.2" ry="2.8" /><ellipse cx="30.5" cy="22.5" rx="2.2" ry="2.8" /></g>
      <path d="M17 28c3 3 9 4 14 1" stroke="#5a3700" strokeWidth="2.2" strokeLinecap="round" fill="none" />
    </>
  ),
}

export function StickerArt({ id, className }: { id: StickerId; className?: string }) {
  if (id === 'none') return null
  return <svg viewBox="0 0 48 48" fill="none" className={className} aria-hidden="true">{ART[id]}</svg>
}

/** The mark of an unpopular opinion. */
export const Chili = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <path d="M17 7c2 5-1 13-14 13 6-2 7-5 7-9 0-3 5-6 7-4z" fill="#d6321f" />
    <path d="M14.5 9c.8 3-1 6-3.5 7.5" stroke="#ff9b87" strokeWidth="1.3" strokeLinecap="round" />
    <path d="M10.5 9c1-3 5-4 7.5-1.500M15 6c0-2 1-3 3-3.5" stroke="#3a8f3e" strokeWidth="2" strokeLinecap="round" />
  </svg>
)
