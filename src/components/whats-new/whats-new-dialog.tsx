'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { AnimatePresence, MotionConfig, motion, useReducedMotion } from 'framer-motion'
import { BellRing, ListChecks, Loader2, LogOut, Sparkles, X, Zap, type LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import { NEWS, type Feature, type SceneName } from '@/lib/whats-new'
import { SCENES } from './scenes'

const LOOKS: Record<SceneName, { icon: LucideIcon; tile: string }> = {
  notify: { icon: BellRing, tile: 'bg-amber-400/15 text-amber-600 dark:text-amber-400' },
  actions: { icon: ListChecks, tile: 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-400' },
  votes: { icon: Zap, tile: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400' },
  leave: { icon: LogOut, tile: 'bg-rose-500/15 text-rose-600 dark:text-rose-400' },
}

const SCENE_MS = 3_600

interface WhatsNewDialogProps {
  features: readonly Feature[]
  /** With the question about notifications. */
  asks: boolean
  enabling: boolean
  onEnable: () => void
  onClose: () => void
}

export function WhatsNewDialog({ features, asks, enabling, onEnable, onClose }: WhatsNewDialogProps) {
  const reducedMotion = useReducedMotion()
  const [shown, setShown] = useState(0)
  // Goes through the scenes once and ends where it began. Choosing one stops it.
  const [touring, setTouring] = useState(true)

  useEffect(() => {
    if (!touring || reducedMotion || enabling) return
    const timer = setTimeout(() => {
      const next = (shown + 1) % features.length
      setShown(next)
      if (next === 0) setTouring(false)
    }, SCENE_MS)
    return () => clearTimeout(timer)
  }, [touring, reducedMotion, enabling, shown, features.length])

  const show = (index: number) => {
    setTouring(false)
    setShown(index)
  }

  const Scene = SCENES[features[shown].scene]

  return (
    <Dialog open onOpenChange={(open) => !open && !enabling && onClose()}>
      <DialogContent
        showCloseButton={false}
        // A click beside it is too easily an accident, and would be an answer.
        onInteractOutside={(event) => event.preventDefault()}
        // Not on the first button: Enter would press it.
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          ;(event.target as HTMLElement).focus()
        }}
        className="max-h-[calc(100dvh-2rem)] gap-0 overflow-x-hidden overflow-y-auto rounded-2xl p-0 shadow-2xl outline-none sm:max-w-md md:max-w-[min(48rem,calc(100%-2rem))] md:grid-cols-[5fr_6fr]"
      >
        <MotionConfig reducedMotion="user">
          <div className="relative flex flex-col overflow-hidden bg-[#0F172A] text-white">
            <div aria-hidden="true" className="absolute -left-16 -top-16 h-56 w-56 rounded-full bg-indigo-500/40 blur-3xl" />
            <div aria-hidden="true" className="absolute -bottom-20 -right-12 h-56 w-56 rounded-full bg-amber-400/25 blur-3xl" />
            <div aria-hidden="true" className="relative h-44 max-md:[@media(max-height:700px)]:h-36 md:h-auto md:flex-1">
              <AnimatePresence mode="wait" initial={false}>
                <motion.div
                  key={features[shown].scene}
                  data-scene={features[shown].scene}
                  className="absolute inset-0 flex items-center justify-center"
                  initial={{ opacity: 0, scale: 0.96 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 1.03 }}
                  transition={{ duration: 0.2 }}
                >
                  <Scene />
                </motion.div>
              </AnimatePresence>
            </div>
            <div className="relative space-y-2 px-6 pb-6 md:px-8 md:pb-8">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/25 bg-amber-400/10 px-2.5 py-1 text-xs font-medium text-amber-300">
                <Sparkles className="h-3 w-3" aria-hidden="true" />
                {NEWS.label}
              </span>
              <DialogTitle className="text-2xl font-bold leading-tight tracking-tight md:text-3xl">
                What’s new in RetroNot
              </DialogTitle>
              <DialogDescription className="text-sm text-slate-300">
                A few things that make your next retro better.
              </DialogDescription>
            </div>
          </div>

          <div className="flex min-w-0 flex-col">
            <ul className="space-y-1 p-3 md:px-4 md:pb-4 md:pt-12">
              {features.map((feature, index) => {
                const { icon: Icon, tile } = LOOKS[feature.scene]
                const active = index === shown
                return (
                  <li key={feature.scene}>
                    <button
                      type="button"
                      aria-pressed={active}
                      onClick={() => show(index)}
                      // Not onPointerEnter: that also fires when the window opens under a resting mouse.
                      onPointerMove={(event) => event.pointerType === 'mouse' && !(active && !touring) && show(index)}
                      className={cn(
                        'flex w-full gap-3 rounded-xl p-3 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring',
                        active && 'bg-muted',
                      )}
                    >
                      <span className={cn('flex h-10 w-10 shrink-0 items-center justify-center rounded-lg', tile)}>
                        <Icon className="h-5 w-5" aria-hidden="true" />
                      </span>
                      <span className="min-w-0">
                        <span className="block text-sm font-semibold">{feature.title}</span>
                        <span className="mt-0.5 block text-sm text-muted-foreground">{feature.text}</span>
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>

            <div className="sticky bottom-0 mt-auto space-y-2.5 border-t bg-background p-4 md:px-6">
              {asks ? (
                <>
                  <div className="flex gap-2 sm:justify-end">
                    <Button variant="ghost" className="px-3 sm:px-4" onClick={onClose} disabled={enabling}>
                      Maybe later
                    </Button>
                    <Button className="flex-1 px-3 sm:flex-none sm:px-4" onClick={onEnable} disabled={enabling}>
                      {enabling ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <BellRing className="mr-2 hidden h-4 w-4 sm:block" />}
                      Enable notifications
                    </Button>
                  </div>
                  <p className="text-center text-xs text-muted-foreground sm:text-right">
                    Change it any time in Settings.{' '}
                    {/* In a new tab: the question is still here afterwards. */}
                    <Link href="/privacy#notifications" target="_blank" className="underline underline-offset-4 hover:text-foreground">
                      Privacy policy
                    </Link>
                  </p>
                </>
              ) : (
                <div className="flex sm:justify-end">
                  <Button className="w-full sm:w-auto" onClick={onClose}>
                    Got it
                  </Button>
                </div>
              )}
            </div>
          </div>

          <DialogClose
            disabled={enabling}
            aria-label="Close"
            className="absolute right-3 top-3 rounded-md p-1.5 text-white/70 outline-none transition-colors hover:text-white focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 md:text-muted-foreground md:hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </DialogClose>
        </MotionConfig>
      </DialogContent>
    </Dialog>
  )
}
