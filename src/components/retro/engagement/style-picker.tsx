'use client'

import { useCallback, useRef, useState, type ReactNode } from 'react'
import { Check, Sparkles } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { EFFECT_IDS, EFFECTS, PLAIN, sameLook, STICKER_IDS, STICKERS, THEME_IDS, THEMES, type EffectId, type Look } from '@/lib/engagement/catalog'
import { gesture, lessMotion } from '@/lib/engagement/motion'
import { DesignArt, designClass } from './card-design'
import { Chili, StickerArt } from './sticker-art'

export const UNPOPULAR_STARTER = 'I might be in the minority, but…'

const FOCUS = 'outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50'
const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <div role="group" aria-label={title}>
    <p className="mb-1.5 text-xs font-medium text-muted-foreground">{title}</p>
    {children}
  </div>
)

function EffectButton({ id, chosen, onChoose }: { id: EffectId; chosen: boolean; onChoose: () => void }) {
  const text = useRef<HTMLSpanElement>(null)
  const show = useCallback(() => { if (text.current && !lessMotion()) gesture(text.current, id) }, [id])
  return (
    <button type="button" aria-pressed={chosen} onClick={() => { onChoose(); show() }} onPointerEnter={(e) => { if (e.pointerType === 'mouse') show() }}
      className={cn('min-h-8 rounded-full border px-3 text-sm transition-colors hover:bg-accent pointer-coarse:min-h-10', FOCUS, chosen && 'border-primary bg-primary/10 font-medium')}>
      <span ref={text} className="inline-block">{EFFECTS[id]}</span>
    </button>
  )
}

/** Everything about how a card looks, in one place. Nothing is saved from here: it goes with the card. */
export function StylePicker({ value, onChange, onClose, compact }: {
  value: Look
  onChange: (look: Look) => void
  /** Where the focus goes afterwards; without it, back to the button. */
  onClose?: () => void
  compact?: boolean
}) {
  const [open, setOpen] = useState(false)
  const plain = sameLook(value, PLAIN)
  const chosen = [
    value.theme !== 'classic' && THEMES[value.theme],
    value.effect !== 'none' && EFFECTS[value.effect],
    value.sticker !== 'none' && STICKERS[value.sticker],
    value.kind === 'unpopular' && 'Unpopular opinion',
  ].filter(Boolean)
  const set = (change: Partial<Look>) => onChange({ ...value, ...change })

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" size="sm" variant="ghost" className={cn('min-w-0 px-2', compact && 'h-7')} aria-label={plain ? 'Card style' : `Card style: ${chosen.join(', ')}`}>
          {value.sticker !== 'none' ? <StickerArt id={value.sticker} className="size-5" /> : value.kind === 'unpopular' ? <Chili className="size-4" /> : <Sparkles />}
          Style
          {!plain && <span className="size-1.5 rounded-full bg-primary" aria-hidden="true" />}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        collisionPadding={8}
        className="max-h-(--radix-popover-content-available-height) w-[21rem] max-w-[calc(100vw-1rem)] space-y-3 overflow-y-auto overscroll-contain p-3"
        onCloseAutoFocus={(e) => { if (onClose) { e.preventDefault(); onClose() } }}
      >
        <div className="flex items-baseline justify-between gap-2">
          <p className="text-sm font-medium">Card style</p>
          <p className="text-xs text-muted-foreground">Others see it when writing ends</p>
        </div>
        <Section title="Mood">
          <div className="grid grid-cols-4 gap-1">
            {THEME_IDS.map((id) => (
              <button key={id} type="button" aria-pressed={value.theme === id} aria-label={THEMES[id]} onClick={() => set({ theme: id })}
                className={cn('rounded-lg p-1 text-left transition-colors hover:bg-accent', FOCUS, value.theme === id && 'bg-primary/10 ring-2 ring-primary')}>
                <span className={cn('relative block h-10 rounded-md border bg-card px-1.5 pt-1.5', designClass(id))}>
                  <DesignArt theme={id} />
                  <span className="block h-1 w-4/5 rounded-full bg-current opacity-60" />
                  {value.theme === id && <span className="absolute -right-1 -top-1 flex size-4 items-center justify-center rounded-full bg-primary text-primary-foreground"><Check className="size-3" /></span>}
                </span>
                <span className="mt-0.5 block truncate text-[11px]">{THEMES[id]}</span>
              </button>
            ))}
          </div>
        </Section>
        <Section title="Text effect">
          <div className="flex flex-wrap gap-1.5">
            {EFFECT_IDS.map((id) => <EffectButton key={id} id={id} chosen={value.effect === id} onChoose={() => set({ effect: id })} />)}
          </div>
        </Section>
        <Section title="Sticker">
          <div className="grid grid-cols-8 gap-1">
            {STICKER_IDS.map((id) => (
              <button key={id} type="button" aria-pressed={value.sticker === id} aria-label={STICKERS[id]} title={STICKERS[id]} onClick={() => set({ sticker: id })}
                className={cn('flex aspect-square items-center justify-center rounded-lg p-0.5 transition-colors hover:bg-accent', FOCUS, value.sticker === id && 'bg-primary/10 ring-2 ring-primary')}>
                {id === 'none' ? <span className="text-xs text-muted-foreground">None</span> : <StickerArt id={id} className="size-full max-w-9" />}
              </button>
            ))}
          </div>
        </Section>
        <Section title="Kind of card">
          <button type="button" aria-pressed={value.kind === 'unpopular'} onClick={() => set({ kind: value.kind === 'unpopular' ? 'normal' : 'unpopular' })}
            className={cn('flex min-h-9 w-full items-center gap-2 rounded-lg border px-2.5 text-left text-sm transition-colors hover:bg-accent', FOCUS, value.kind === 'unpopular' && 'border-primary bg-primary/10 font-medium')}>
            <Chili className="size-5 shrink-0" />
            <span className="flex-1">Unpopular opinion</span>
            {value.kind === 'unpopular' && <Check className="size-4 text-primary" />}
          </button>
          {value.kind === 'unpopular' && <p className="mt-1.5 text-xs text-muted-foreground">You could start with “{UNPOPULAR_STARTER}”</p>}
        </Section>
      </PopoverContent>
    </Popover>
  )
}
