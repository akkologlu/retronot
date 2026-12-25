import type { ReactNode } from 'react'
import type { AnimatedReactionId } from '@/lib/engagement/catalog'

const INK = '#33272a'
const SKIN = '#ffd27a'
const line = { fill: 'none', stroke: INK, strokeWidth: 2.4, strokeLinecap: 'round', strokeLinejoin: 'round' } as const
const Head = ({ fill = SKIN, y = 25, r = 17 }) => <circle cx="24" cy={y} r={r} fill={fill} />
const Dots = ({ y = 23, r = 2.2 }) => <><circle cx="18" cy={y} r={r} fill={INK} /><circle cx="30" cy={y} r={r} fill={INK} /></>
/** A mitten, pointing up. */
const Hand = ({ fill = SKIN }) => <path fill={fill} stroke={INK} strokeWidth="1.600" strokeLinejoin="round" d="M-5 9V-4c0-3.500 1.800-6 5-6s5 2.500 5 6l3-2.500c1.600-1.200 3.600.6 2.500 2.400L6 3v6z" />
const FLAME = 'M0 0c-4-1-6-4-5-8 .8-3 3.500-4.500 3-9 4 2 7.500 6 7.500 11C5.500-2.500 3.500 0 0 0z'

/**
 * Twelve small drawings made for RetroNot. They are still; with `playing` each
 * moves once and stops (engagement.css), and not at all for whoever asked their
 * system for less motion.
 */
const ART: Record<AnimatedReactionId, ReactNode> = {
  applause: <>
    <g transform="translate(17 29) rotate(18)"><g className="ra-clap-l"><Hand /></g></g>
    <g transform="translate(31 29) scale(-1 1) rotate(18)"><g className="ra-clap-l"><Hand fill="#ffbe5c" /></g></g>
    <path className="ra-pop" {...line} stroke="#f59e0b" d="M24 4v6M12 8l3 5M36 8l-3 5" />
  </>,
  mind_blown: <>
    <g className="ra-blast">
      <path fill="#ff8a3d" d="M24 22c-8 0-15-2-15-7 0-4 4-5 6-4 0-5 5-8 9-8s9 3 9 8c2-1 6 0 6 4 0 5-7 7-15 7z" /><path fill="#ffd34d" d="M24 21c-5 0-9-2-9-5s3-3 4.500-2c0-3 2-5 4.500-5s4.500 2 4.500 5c1.500-1 4.500-1 4.500 2s-4 5-9 5z" />
    </g>
    <path fill={SKIN} d="M8 25h32c0 11-7 19-16 19S8 36 8 25z" /><path {...line} d="m8 25 4-3 4 3 4-3 4 3 4-3 4 3 4-3 4 3" /><Dots y={31} r={2.600} /><ellipse cx="24" cy="38.500" rx="3" ry="3.200" fill={INK} />
  </>,
  facepalm: <>
    <Head /><path {...line} d="M18 36c3-2.500 9-2.500 12 0" /><path {...line} d="M28 21h6" />
    <g className="ra-palm"><path fill="#ffbe5c" stroke={INK} strokeWidth="1.600" strokeLinejoin="round" d="M8 47c-1-8 0-13 3-18l-1-9c-.2-2.600 3.200-3 3.700-.5l1.300 6 .5-9c.2-2.600 3.700-2.500 3.800 0l.2 8.500 1.800-7.500c.7-2.400 4-1.700 3.600.9L23.500 27l2.500-4c1.400-2 4.200-.3 3.200 1.900C26 32 23 36 20 38l-1 9z" /></g>
  </>,
  this_is_fine: <>
    <g fill="#ff7a2f"><g transform="translate(8 45) scale(1.100)"><path className="ra-flame" d={FLAME} /></g><g transform="translate(40 45) scale(1.200)"><path className="ra-flame ra-late" d={FLAME} /></g></g>
    <g fill="#ffc53d"><g transform="translate(14 46) scale(.7)"><path className="ra-flame ra-late" d={FLAME} /></g><g transform="translate(34 46) scale(.7)"><path className="ra-flame" d={FLAME} /></g></g>
    <Head y={24} r={15} /><path fill={INK} d="M10 19h28v3c0 4-3 6-6.500 6S25.500 26 25 23h-2c-.5 3-3 5-6.500 5S10 26 10 22z" /><path stroke="#fff" strokeWidth="1.500" strokeLinecap="round" d="m14 24 3-3M28.500 24l3-3" opacity=".7" /><path {...line} d="M18 32.500c3 2.500 9 2.500 12 0" />
    <path className="ra-drop" fill="#58b4ec" d="M38.500 14c1.600 2.500 2.400 3.600 2.400 4.700a2.400 2.400 0 0 1-4.800 0c0-1.100.8-2.200 2.400-4.700z" />
  </>,
  celebration: <>
    <path fill="#8b5cf6" d="m6 43 9-23 14 14z" /><path fill="#c4b5fd" d="m11.200 29.700 8.600 8.600-4.500 1.800-6-6z" /><ellipse cx="22" cy="27" rx="10" ry="3.800" transform="rotate(45 22 27)" fill="#5b32c4" />
    <g className="ra-burst"><rect x="27" y="6" width="4" height="4" rx="1" fill="#f5b52e" transform="rotate(20 29 8)" /><circle cx="38" cy="12" r="2.300" fill="#f472b6" /><rect x="37" y="23" width="5" height="3" rx="1" fill="#38bdf8" transform="rotate(-25 39 24)" /><circle cx="20" cy="10" r="2" fill="#34d399" /><path {...line} stroke="#f5b52e" d="M27 21c2-3 0-5 3-7s3 1 6-2" /><circle cx="43" cy="33" r="2" fill="#f5b52e" /></g>
  </>,
  happy_dance: <>
    <ellipse cx="24" cy="45" rx="11" ry="2" fill={INK} opacity=".15" />
    <g className="ra-dance"><path {...line} stroke="#2f9c78" d="M19 36v7h-4M29 36v7h4" /><path className="ra-wave" {...line} stroke="#2f9c78" d="M12 24C7 22 6 17 7 13M36 24c5-2 6-7 5-11" /><path fill="#5ec9a3" d="M24 7c8 0 12.500 6 12.500 15.500S32 38 24 38s-12.500-6-12.500-15.500S16 7 24 7z" /><path {...line} d="M16.500 20c.8-2.500 4.200-2.500 5 0M26.500 20c.8-2.500 4.200-2.500 5 0" /><path fill={INK} d="M17.500 25.500h13c0 4.500-3 6.500-6.500 6.500s-6.500-2-6.500-6.500z" /></g>
  </>,
  crying: <>
    <Head y={23} /><path {...line} d="M14 22c1 2.500 6 2.500 7 0M27 22c1 2.500 6 2.500 7 0" /><path fill={INK} d="M18 35c0-4 2.500-6 6-6s6 2 6 6z" />
    <g fill="#58b4ec"><path className="ra-stream" d="M15 25h5v15c0 3-5 3-5 0zM28 25h5v15c0 3-5 3-5 0z" /><ellipse cx="24" cy="44" rx="17" ry="3" opacity=".75" /></g>
  </>,
  shocked: <>
    <Head y={24} r={18} /><g className="ra-eyes"><circle cx="17" cy="20" r="5.500" fill="#fff" stroke={INK} strokeWidth="1.600" /><circle cx="31" cy="20" r="5.500" fill="#fff" stroke={INK} strokeWidth="1.600" /><circle cx="17" cy="20" r="1.900" fill={INK} /><circle cx="31" cy="20" r="1.900" fill={INK} /></g>
    <path {...line} d="M13 11.500c1.500-2 4-2.500 6-1.500M35 11.500c-1.500-2-4-2.500-6-1.500" /><ellipse className="ra-jaw" cx="24" cy="34" rx="4.500" ry="5.500" fill={INK} />
  </>,
  slow_clap: <>
    <Head y={17} r={14} /><path {...line} d="M13.500 15.500h8M26.500 15.500h8" /><path fill={INK} d="M15 15.500h5c0 3.500-5 3.500-5 0zM28 15.500h5c0 3.500-5 3.500-5 0z" /><path {...line} d="M19.500 24.500h9" />
    <g transform="translate(17 40) rotate(28) scale(.8)"><g className="ra-slow"><Hand fill="#ffbe5c" /></g></g><g transform="translate(31 40) scale(-.8 .8) rotate(28)"><g className="ra-slow"><Hand fill="#ffbe5c" /></g></g>
  </>,
  coffee_needed: <>
    <g className="ra-steam" {...line} stroke="#a8968c"><path d="M16 12c-2-3 2-4 0-7M23 12c-2-3 2-4 0-7M30 12c-2-3 2-4 0-7" /></g>
    <path {...line} strokeWidth="3.500" stroke="#c2543d" d="M35 21c7-2 9 4 7 8s-6 6-9 5" /><path fill="#e2694f" d="M8 17h29v15c0 7-5 12-12 12h-5C13 44 8 39 8 32z" /><ellipse cx="22.500" cy="17" rx="14.500" ry="3.500" fill="#5a3424" />
    <path {...line} stroke="#fff" d="M14 28c1 2.200 5 2.200 6 0M25 28c1 2.200 5 2.200 6 0M20 36c1.500-1.500 3.500-1.500 5 0" />
  </>,
  legendary: <>
    <g className="ra-rays" stroke="#fbbf24" strokeWidth="2.400" strokeLinecap="round"><path d="M24 2v4M7 9l3 3M41 9l-3 3M3 24h4M41 24h4" /></g>
    <g className="ra-lift"><path {...line} stroke="#d18a12" strokeWidth="3" d="M13 14H8c0 8 3 11 8 12M35 14h5c0 8-3 11-8 12" /><path fill="#fbbf24" d="M12 10h24v9c0 8-5 13-12 13S12 27 12 19z" /><path fill="#d18a12" d="M21 31h6v5h-6zM15 36h18v7H15z" /><path fill="#fff7d6" d="m24 13 2 4.200 4.600.6-3.400 3.200.9 4.600-4.100-2.300-4.100 2.300.9-4.600-3.400-3.200 4.600-.6z" /></g>
  </>,
  mission_accomplished: <>
    <path fill="#7c8ca3" d="M2 44 18 20l8 10 5-6 15 20z" /><path fill="#eef3f9" d="m18 20 5 6.300-3 2.200-2.500-2-3 1.300z" /><path {...line} d="M18 21V4" />
    <g className="ra-flag"><path fill="#22a06b" d="M18 4c5-3 8 3 15 0v11c-7 3-10-3-15 0z" /><path {...line} stroke="#fff" strokeWidth="2.200" d="m22 9 2.500 2.500L29 7.500" /></g>
  </>,
}

export default function ReactionArt({ id, playing }: { id: AnimatedReactionId; playing?: boolean }) {
  return <svg viewBox="0 0 48 48" className={playing ? 'ra ra-play' : 'ra'} aria-hidden="true" focusable="false">{ART[id]}</svg>
}
