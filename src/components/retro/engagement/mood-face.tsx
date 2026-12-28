import type { ReactNode } from 'react'
import type { MoodId } from '@/lib/engagement/catalog'

const INK = '#3b2f2a'
const line = { fill: 'none', stroke: INK, strokeWidth: 2.6, strokeLinecap: 'round', strokeLinejoin: 'round' } as const
const Eyes = ({ y = 21, r = 2.3 }) => <g className="mf-eyes"><circle cx="17.5" cy={y} r={r} fill={INK} /><circle cx="30.5" cy={y} r={r} fill={INK} /></g>
const Cheeks = ({ color }: { color: string }) => <><circle cx="12.5" cy="28" r="2.8" fill={color} /><circle cx="35.5" cy="28" r="2.8" fill={color} /></>

/** Seen only while a face moves. Where the styles of the check-in are missing they stay invisible too. */
const Spark = ({ x, y, r }: { x: number; y: number; r: number }) => <path className="mf-spark" opacity="0" fill="#ffab00" d={`M${x} ${y - r}q${r * .18} ${r * .82} ${r} ${r}q${-r * .82} ${r * .18} ${-r} ${r}q${-r * .18} ${-r * .82} ${-r} ${-r}q${r * .82} ${-r * .18} ${r} ${-r}z`} />

/**
 * Drawn for RetroNot: every mood has a shape, a colour and an expression of its own. The
 * names of the parts are for engagement.css, which moves them only in the check-in.
 */
const FACES: Record<MoodId, ReactNode> = {
  amazing: <>
    <path fill="#ffc83d" d="m24 2 5.2 6.1 7.6-2.6 1.4 7.9 7.9 1.4-2.6 7.6L49 24l-5.5 4.6 2.6 7.6-7.9 1.4-1.4 7.9-7.6-2.6L24 49l-5.2-6.1-7.6 2.6-1.4-7.9-7.9-1.4 2.6-7.6L-1 24l5.5-4.6-2.6-7.6 7.9-1.4 1.4-7.9 7.6 2.6z" transform="translate(1 .5) scale(.96)" />
    <path fill={INK} d="m17 14.6 1.6 3.3 3.6.5-2.6 2.5.6 3.6-3.2-1.7-3.2 1.7.6-3.6-2.6-2.5 3.6-.5zM31 14.6l1.6 3.3 3.6.5-2.6 2.5.6 3.6-3.2-1.7-3.2 1.7.6-3.6-2.6-2.5 3.6-.5z" />
    <path fill={INK} d="M15 28h18c0 6-4 9.500-9 9.500S15 34 15 28z" /><path fill="#ff7a8a" d="M19 35c1.300-1.800 3-2.500 5-2.500s3.700.7 5 2.500c-1.400 1.600-3.100 2.500-5 2.500S20.400 36.600 19 35z" />
    <Spark x={3} y={6} r={6} /><Spark x={46} y={9} r={4.5} /><Spark x={44} y={42} r={5.5} />
  </>,
  happy: <>
    <circle cx="24" cy="24" r="21" fill="#ffd97a" /><Cheeks color="#ff93b4" />
    <path {...line} d="M13.500 21.500c1-3 6.500-3 7.500 0M27 21.500c1-3 6.500-3 7.500 0M14 28.500c2.500 9 17.500 9 20 0" />
  </>,
  good: <>
    <rect x="3.500" y="3.500" width="41" height="41" rx="15" fill="#a9dfa0" /><Eyes /><path {...line} d="M17 29.500c3 4 11 4 14 0" />
  </>,
  neutral: <>
    <rect x="3" y="6" width="42" height="36" rx="18" fill="#c9d3dd" /><Eyes y={22} /><path {...line} d="M17.500 31h13" />
  </>,
  tired: <>
    <path fill="#cfc3ee" d="M24 5c12 0 21 8.500 21 20.500C45 37 36 44 24 44S3 37 3 25.500C3 13.500 12 5 24 5z" />
    <path {...line} d="M13 21.500h9M26 21.500h9M14.500 21.500c.5 3 5.500 3 6 0M27.500 21.500c.5 3 5.500 3 6 0" /><ellipse cx="24" cy="33" rx="3.200" ry="4" fill={INK} />
    <path className="mf-z" {...line} strokeWidth="2" stroke="#8470c2" d="M36 4h6l-6 6.500h6" />
    <path className="mf-z-more" opacity="0" {...line} strokeWidth="1.700" stroke="#8470c2" d="M44 -2h4l-4 4.500h4" />
  </>,
  frustrated: <>
    <path fill="#ffa184" d="M10 8.500C17 3 31 3 38 8.500 45 14 46.500 25 43 34c-3 7.500-9.500 10-19 10S8 41.500 5 34C1.500 25 3 14 10 8.500z" />
    <path {...line} d="m12 15.500 8 4M36 15.500l-8 4" /><Eyes y={23.500} /><path {...line} d="m14.500 34 4-3.500 3.800 3.500 3.700-3.500 3.800 3.500 3.700-3.500" />
  </>,
  overwhelmed: <>
    <path fill="#8fd3d3" d="M24 4c6 0 8 3 12.500 5S45 16 44 24s1 9-3 14-11 6-17 6-13-1-17-6-2-6-3-14S7 11 11.500 9 18 4 24 4z" />
    <path {...line} strokeWidth="2.100" d="M17 21.500c0-1.500 2.500-1.500 2.500.5s-4 2.500-5-.2 1.700-5.800 5-4.700M31 21.500c0-1.500-2.500-1.500-2.500.5s4 2.500 5-.2-1.700-5.800-5-4.700" />
    <path {...line} d="M14 33.500c2-3 4-3 6 0s4 3 6 0 4-3 6 0" /><path className="mf-sweat" fill="#4aa7d8" d="M39.500 9c2.500 3.500 3.500 5 3.500 6.700a3.500 3.500 0 0 1-7 0C36 14 37 12.500 39.500 9z" />
  </>,
  sad: <>
    <path fill="#9cc4f2" d="M24 3c10 6 21 14 21 25.500C45 38.500 36 45 24 45S3 38.500 3 28.500C3 17 14 9 24 3z" />
    <path {...line} strokeWidth="2.200" d="m12.500 21 7-3M35.500 21l-7-3" /><Eyes y={25.500} /><path {...line} d="M17.500 37c2.500-4 10.500-4 13 0" /><path className="mf-tear" fill="#3f86d6" d="M32.500 28.500c1.800 2.800 2.700 4 2.700 5.300a2.700 2.700 0 0 1-5.400 0c0-1.300.9-2.500 2.700-5.300z" />
  </>,
}

export function MoodFace({ mood, className }: { mood: MoodId; className?: string }) {
  return <svg viewBox="0 0 48 48" className={className} overflow="visible" aria-hidden="true" focusable="false"><g className={`mf mf-${mood}`}>{FACES[mood]}</g></svg>
}
