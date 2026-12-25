'use client'

/** Small pictures for the "What's new" window. Decoration: the text next to them says it all. */
import type { ReactNode } from 'react'
import { motion } from 'framer-motion'
import { Check, SmilePlus } from 'lucide-react'
import { cn } from '@/lib/utils'
import { MOOD_IDS, type AnimatedReactionId, type MoodId, type ThemeId } from '@/lib/engagement/catalog'
import type { SceneName } from '@/lib/whats-new'
import { DesignArt, designClass } from '@/components/retro/engagement/card-design'
import { MoodFace } from '@/components/retro/engagement/mood-face'
import ReactionArt from '@/components/retro/engagement/reaction-art'
import '@/components/retro/engagement/engagement.css'

const SPRING = { type: 'spring', stiffness: 320, damping: 22 } as const

/** A piece of paper, also in the dark: this side of the window looks the same in both. */
const Paper = ({ className, children }: { className?: string; children?: ReactNode }) => (
  <div className={cn('rounded-xl bg-white p-3 text-slate-900 shadow-xl shadow-black/30', className)}>{children}</div>
)

const Lines = ({ widths }: { widths: string[] }) => (
  <div className="space-y-1.5">
    {widths.map((width, i) => (
      <div key={i} className={cn('h-1.5 rounded-full bg-current opacity-30', width)} />
    ))}
  </div>
)

const PICKED: MoodId = 'happy'

/** The faces arrive, and one is chosen. */
function Mood() {
  return (
    <Paper className="w-60 p-3.5">
      <p className="mb-2.5 text-center text-xs font-bold">How did this sprint feel?</p>
      <div className="grid grid-cols-4 gap-1.5">
        {MOOD_IDS.map((mood, i) => (
          <motion.span
            key={mood}
            className="relative flex justify-center rounded-lg p-1"
            initial={{ scale: 0, rotate: -25 }}
            animate={{ scale: 1, rotate: 0 }}
            transition={{ ...SPRING, delay: 0.06 * i }}
          >
            {mood === PICKED && (
              <motion.span
                className="absolute inset-0 rounded-lg bg-indigo-500/15 ring-2 ring-indigo-500"
                initial={{ opacity: 0, scale: 1.4 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ ...SPRING, delay: 1 }}
              />
            )}
            <motion.span
              className="relative"
              animate={mood === PICKED ? { y: [0, -9, 0, -4, 0] } : undefined}
              transition={{ duration: 0.7, delay: 1.05 }}
            >
              <MoodFace mood={mood} className="size-9" />
            </motion.span>
          </motion.span>
        ))}
      </div>
    </Paper>
  )
}

const FAN: { theme: ThemeId; className: string; rotate: number }[] = [
  { theme: 'love_it', className: 'left-0 top-5', rotate: -9 },
  { theme: 'celebration', className: 'right-0 top-5', rotate: 9 },
  { theme: 'on_fire', className: 'left-1/2 -ml-16 top-1', rotate: 0 },
]

/** Plain cards that are dealt, each in its own look. */
function Designs() {
  return (
    <div className="relative h-32 w-72">
      {FAN.map(({ theme, className, rotate }, i) => (
        <motion.div
          key={theme}
          className={cn('absolute w-32', className)}
          initial={{ rotate: 0, y: 60, opacity: 0 }}
          animate={{ rotate, y: 0, opacity: 1 }}
          transition={{ ...SPRING, delay: 0.14 * i }}
        >
          <div className={cn('relative h-28 overflow-hidden rounded-xl border p-3 shadow-xl shadow-black/40', designClass(theme))}>
            <DesignArt theme={theme} />
            <Lines widths={['w-20', 'w-16', 'w-10']} />
          </div>
        </motion.div>
      ))}
    </div>
  )
}

const FLOATS = [
  { emoji: '👏', left: 6, delay: 0.1 }, { emoji: '🎉', left: 74, delay: 0.35 }, { emoji: '❤️', left: 40, delay: 0.6 }, { emoji: '🔥', left: 88, delay: 0.95 },
  { emoji: '😂', left: 22, delay: 1.2 }, { emoji: '🚀', left: 58, delay: 1.5 }, { emoji: '👏', left: 10, delay: 1.8 }, { emoji: '💯', left: 78, delay: 2.05 },
]

/** They rise over a small board. */
function Live() {
  return (
    <div className="relative h-36 w-64">
      <div className="absolute inset-x-0 bottom-0 grid grid-cols-3 gap-2 rounded-xl border border-white/10 bg-white/5 p-2.5">
        {['w-10', 'w-12', 'w-8'].map((width, i) => (
          <div key={i} className="space-y-2">
            <div className="h-9 rounded-md bg-white/15 p-2"><div className={cn('h-1 rounded-full bg-white/40', width)} /></div>
            <div className="h-9 rounded-md bg-white/10 p-2"><div className="h-1 w-7 rounded-full bg-white/30" /></div>
          </div>
        ))}
      </div>
      {FLOATS.map(({ emoji, left, delay }, i) => (
        <motion.span
          key={i}
          className="absolute bottom-2 text-3xl leading-none"
          style={{ left: `${left}%` }}
          initial={{ opacity: 0, y: 0, scale: 0.4 }}
          animate={{ opacity: [0, 1, 1, i % 3 ? 0 : 0.95], y: [0, -30, -80, i % 3 ? -125 : -95], scale: [0.4, 1.1, 1, 1], x: [0, 5, -6, 4] }}
          transition={{ duration: 1.7, delay, ease: 'easeOut' }}
        >
          {emoji}
        </motion.span>
      ))}
    </div>
  )
}

const TINY: AnimatedReactionId[] = ['applause', 'mind_blown', 'happy_dance', 'legendary']

/** The small animations play under a card, and its totals go up. */
function Reactions() {
  return (
    <div className="flex flex-col items-center gap-3">
      <motion.div initial={{ y: 14, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={SPRING}>
        <Paper className="w-60">
          <p className="text-xs font-semibold">We shipped it two days early!</p>
          <div className="mt-2.5 flex items-center gap-1.5 text-[11px] font-semibold">
            {[['🎉', 6], ['👏', 4], ['🔥', 3]].map(([emoji, n], i) => (
              <motion.span
                key={emoji}
                className={cn('flex items-center gap-1 rounded-full border px-1.5 py-0.5', i === 0 ? 'border-indigo-500 bg-indigo-500/10' : 'border-slate-200')}
                initial={{ scale: 0 }}
                animate={{ scale: 1 }}
                transition={{ ...SPRING, delay: 0.35 + i * 0.18 }}
              >
                <span>{emoji}</span>{n}
              </motion.span>
            ))}
            <span className="rounded-full border border-slate-200 p-1 text-slate-400"><SmilePlus className="size-3" /></span>
          </div>
        </Paper>
      </motion.div>
      <div className="flex gap-2">
        {TINY.map((id, i) => (
          <motion.span
            key={id}
            className="flex size-13 items-center justify-center rounded-xl bg-white/95 p-1.5 shadow-lg shadow-black/30"
            initial={{ y: 26, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            transition={{ ...SPRING, delay: 0.3 + i * 0.1 }}
          >
            <ReactionArt id={id} playing />
          </motion.span>
        ))}
      </div>
    </div>
  )
}

/** The totals of a closed poll. */
function Polls() {
  return (
    <motion.div initial={{ rotate: 0, y: 16 }} animate={{ rotate: -2, y: 0 }} transition={SPRING}>
      <Paper className="w-60 p-4">
        <p className="mb-3 text-xs font-bold">Ready to move on?</p>
        <ul className="space-y-2.5">
          {[['Ready', 6, 75], ['Almost', 2, 25], ['Not yet', 0, 0]].map(([option, n, percent], i) => (
            <li key={option} className="text-[11px] font-medium">
              <div className="mb-1 flex items-center gap-1">
                {i === 0 && <Check className="size-3 text-indigo-600" strokeWidth={3} />}
                {option}
                <span className="ml-auto tabular-nums text-slate-500">{n}</span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-slate-200">
                <motion.div
                  className="h-full origin-left rounded-full bg-indigo-500"
                  style={{ width: `${percent}%` }}
                  initial={{ scaleX: 0 }}
                  animate={{ scaleX: 1 }}
                  transition={{ duration: 0.7, delay: 0.4 + i * 0.15, ease: 'easeOut' }}
                />
              </div>
            </li>
          ))}
        </ul>
      </Paper>
    </motion.div>
  )
}

export const SCENES: Record<SceneName, () => ReactNode> = { mood: Mood, designs: Designs, live: Live, reactions: Reactions, polls: Polls }
