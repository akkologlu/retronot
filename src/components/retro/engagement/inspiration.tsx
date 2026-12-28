'use client'

import { useEffect, useRef } from 'react'
import { Lightbulb, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { BUBBLES } from '@/lib/engagement/prompts'
import { holdMotion, watchEffect } from '@/lib/engagement/motion'

const CLOSE = 'shrink-0 rounded-md p-1 text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 pointer-coarse:p-2.5'

export function IdeaButton({ open, onClick, className }: { open: boolean; onClick: () => void; className?: string }) {
  return (
    <Button type="button" variant="ghost" size="sm" aria-expanded={open} onClick={onClick} className={cn('h-9 px-2.5 text-xs text-muted-foreground', className)}>
      <Lightbulb className="size-4" /> Need an idea?
    </Button>
  )
}

/** One question at a time, for this person only. Nothing is written for them. */
export function IdeaPanel({ prompt, onWrite, onNext, onClose }: { prompt: string; onWrite: () => void; onNext: () => void; onClose: () => void }) {
  return (
    <div
      data-composer
      role="group"
      aria-label="An idea for a card"
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }}
      className="mb-2 rounded-lg border bg-card p-3 shadow-sm"
    >
      <div className="flex items-start gap-2">
        <Lightbulb className="mt-0.5 size-4 shrink-0 text-amber-500" aria-hidden="true" />
        <p aria-live="polite" className="min-h-10 flex-1 text-sm font-medium leading-snug">{prompt}</p>
        <button type="button" aria-label="Close ideas" onClick={onClose} className={CLOSE}><X className="size-4" /></button>
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button type="button" size="sm" onClick={onWrite}>Write about it</Button>
        <Button type="button" size="sm" variant="ghost" onClick={onNext}>Draw another</Button>
      </div>
    </div>
  )
}

/** The question above the box while its answer is written. It is not part of the card. */
export function IdeaNote({ prompt, onClose }: { prompt: string; onClose: () => void }) {
  return (
    <div className="flex items-start gap-1.5 text-xs text-muted-foreground" data-testid="idea-note">
      <Lightbulb className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <p className="flex-1 py-0.5">{prompt} <span className="opacity-80">(only you see this)</span></p>
      <button type="button" aria-label="Hide the question" onClick={onClose} className={CLOSE}><X className="size-3.5" /></button>
    </div>
  )
}

/** In the free space of a column, until this person has begun. `still`: a small screen, where nothing moves. */
export function ThoughtBubble({ index, onOpen, onHide }: { index: number; onOpen: (prompt: string) => void; onHide: () => void }) {
  const { label, prompt } = BUBBLES[index]
  const cloud = useRef<HTMLSpanElement>(null)
  const release = useRef<(() => void) | null>(null)
  const rest = () => { release.current ??= holdMotion() }
  const goOn = () => { release.current?.(); release.current = null }
  useEffect(() => {
    if (!cloud.current || !window.matchMedia?.('(min-width: 768px)').matches) return goOn
    const stop = watchEffect(cloud.current, label, 'float')
    return () => { stop(); goOn() }
  }, [label])
  return (
    <div className={cn('mt-3 flex items-center justify-center gap-0.5', index === 2 && 'max-md:hidden')} onPointerEnter={rest} onPointerLeave={goOn} onFocus={rest} onBlur={goOn}>
      <button type="button" onClick={() => onOpen(prompt)} className="relative isolate min-h-10 rounded-full px-4 py-1.5 text-sm text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50">
        <span ref={cloud} aria-hidden="true" className="thought" />
        {label}
      </button>
      <button type="button" aria-label="Hide these ideas" onClick={onHide} className={cn(CLOSE, 'opacity-60 hover:opacity-100')}><X className="size-3.5" /></button>
    </div>
  )
}
