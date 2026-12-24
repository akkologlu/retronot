'use client'

/** Small pictures for the "What's new" window. Decoration: the text next to them says it all. */
import type { ReactNode } from 'react'
import { motion } from 'framer-motion'
import { Bell, Check } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { SceneName } from '@/lib/whats-new'

const SPRING = { type: 'spring', stiffness: 320, damping: 22 } as const

function Note({ className, children }: { className?: string; children?: ReactNode }) {
  return <div className={cn('rounded-lg p-3 text-amber-950 shadow-xl shadow-black/30', className)}>{children}</div>
}

const Lines = ({ widths }: { widths: string[] }) => (
  <div className="space-y-1.5">
    {widths.map((width, i) => (
      <div key={i} className={cn('h-1.5 rounded-full bg-amber-950/25', width)} />
    ))}
  </div>
)

/** A notification lands on the notes. */
function Notify() {
  return (
    <div className="relative h-36 w-64">
      <motion.div className="absolute left-2 top-10" initial={{ rotate: 0, y: 12 }} animate={{ rotate: -8, y: 0 }} transition={SPRING}>
        <Note className="h-24 w-28 bg-amber-400"><Lines widths={['w-20', 'w-16', 'w-12']} /></Note>
      </motion.div>
      <motion.div className="absolute right-3 top-12" initial={{ rotate: 0, y: 12 }} animate={{ rotate: 7, y: 0 }} transition={{ ...SPRING, delay: 0.08 }}>
        <Note className="h-24 w-28 bg-amber-300"><Lines widths={['w-16', 'w-20', 'w-10']} /></Note>
      </motion.div>
      <motion.div
        className="absolute inset-x-0 top-5 flex items-center gap-3 rounded-xl border border-white/15 bg-slate-800/95 p-3 shadow-2xl shadow-black/50"
        initial={{ y: -70, opacity: 0, scale: 0.9 }}
        animate={{ y: 0, opacity: 1, scale: 1 }}
        transition={{ ...SPRING, delay: 0.45 }}
      >
        <motion.span
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-indigo-500"
          animate={{ rotate: [0, -16, 14, -10, 8, 0] }}
          transition={{ duration: 0.7, delay: 0.95 }}
        >
          <Bell className="h-4 w-4 text-white" />
        </motion.span>
        <span className="min-w-0 text-left">
          <span className="block truncate text-xs font-semibold">Ana started a retro</span>
          <span className="block truncate text-xs text-slate-400">Sprint 24 · Falcon</span>
        </span>
        <span className="ml-auto self-start text-[10px] text-slate-500">now</span>
      </motion.div>
    </div>
  )
}

/** What was left open last time is ticked off. */
function Actions() {
  return (
    <motion.div initial={{ rotate: 0, y: 16 }} animate={{ rotate: -3, y: 0 }} transition={SPRING}>
      <Note className="w-56 bg-amber-400 p-4">
        <p className="mb-3 text-xs font-bold">From your last retro</p>
        <ul className="space-y-2.5">
          {['Shorter stand-ups', 'Fix the flaky test', 'Write release notes'].map((item, i) => (
            <li key={item} className="flex items-center gap-2 text-xs font-medium">
              <span className="relative flex h-4 w-4 shrink-0 items-center justify-center rounded border-2 border-amber-950/40">
                {i < 2 && (
                  <motion.span
                    className="absolute -inset-0.5 flex items-center justify-center rounded bg-emerald-600 text-white"
                    initial={{ scale: 0 }}
                    animate={{ scale: 1 }}
                    transition={{ ...SPRING, delay: 0.6 + i * 0.5 }}
                  >
                    <Check className="h-3 w-3" strokeWidth={3} />
                  </motion.span>
                )}
              </span>
              <span className="relative">
                {item}
                {i < 2 && (
                  <motion.span
                    className="absolute inset-x-0 top-1/2 h-px origin-left bg-amber-950"
                    initial={{ scaleX: 0 }}
                    animate={{ scaleX: 1 }}
                    transition={{ duration: 0.25, delay: 0.75 + i * 0.5 }}
                  />
                )}
              </span>
              {i === 2 && (
                <motion.span
                  className="ml-auto rounded-full bg-amber-950 px-1.5 py-0.5 text-[9px] font-semibold text-amber-300"
                  initial={{ opacity: 0, x: -8 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ delay: 1.7 }}
                >
                  open
                </motion.span>
              )}
            </li>
          ))}
        </ul>
      </Note>
    </motion.div>
  )
}

export const SCENES: Record<SceneName, () => ReactNode> = { notify: Notify, actions: Actions }
