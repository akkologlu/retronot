'use client'

import type { ComponentProps, CSSProperties } from 'react'
import { useState } from 'react'
import { Check, Palette } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { THEME_IDS, THEMES, themeOf, type ThemeId } from '@/lib/engagement/catalog'
import { usePlayfulPrefs } from '@/lib/engagement/prefs'
import { useEngagementStore, useThemeWish } from '@/lib/engagement/store'

/** The classes of a design. Classic has none: such a card is what cards have always been. */
export const designClass = (theme: ThemeId, { panel, large }: { panel?: boolean; large?: boolean } = {}) =>
  theme === 'classic' ? '' : cn('design', `design-${theme}`, panel && 'design-panel', large && 'design-large')

export function DesignArt({ theme, playing }: { theme: ThemeId; playing?: boolean }) {
  if (theme === 'classic') return null
  return (
    <>
      <span className="design-art" aria-hidden="true" />
      {playing && <span className="design-play" aria-hidden="true" />}
    </>
  )
}

type Themed = { id: string; theme?: string | null }

/** The design of a card, with a choice made here that is still being saved. */
export function useChosenTheme(card: Themed): ThemeId {
  return useThemeWish(card.id) ?? themeOf(card.theme)
}

function useDesign(card: Themed, options: { panel?: boolean; large?: boolean }) {
  const chosen = useChosenTheme(card)
  const theme = usePlayfulPrefs().plainCards ? 'classic' : chosen
  // One number for each card: its place in the reveal, -1 for none, -2 for the simplest way.
  const order = useEngagementStore((s) => {
    const at = s.reveal.length ? s.reveal.indexOf(card.id) : -1
    return at >= 0 && s.light ? -2 : at
  })
  const light = order === -2
  const playing = order !== -1 && theme !== 'classic'
  return {
    className: cn(designClass(theme, options), playing && (light ? 'design-playing design-light' : 'design-playing')),
    style: playing && !light ? ({ '--delay': `${order * 80}ms` } as CSSProperties) : undefined,
    // Where the reveal finds the cards that have something to show.
    'data-design': theme === 'classic' ? undefined : card.id,
    art: <DesignArt theme={theme} playing={playing} />,
  }
}

/** A whole card in its design. */
export function DesignedCard({ card, className, children, ...props }: { card: Themed } & ComponentProps<typeof Card>) {
  const design = useDesign(card, {})
  return (
    <Card className={cn(className, design.className, design.className && 'design-card')} style={design.style} data-design={design['data-design']} {...props}>
      {design.art}
      {children}
    </Card>
  )
}

/** The part of a card that holds its text, where the rest belongs to votes or titles. */
export function DesignedPanel({ card, large, className, children, ...props }: { card: Themed; large?: boolean } & ComponentProps<'div'>) {
  const design = useDesign(card, { panel: true, large })
  return (
    <div className={cn(className, design.className, design.className && 'rounded-lg border px-3 pt-3')} style={design.style} data-design={design['data-design']} {...props}>
      {design.art}
      {children}
    </div>
  )
}

/** The button for the look of a card, with a small picture of each design. */
export function DesignPicker({ value, onChange, onClose, compact }: {
  value: ThemeId
  onChange: (theme: ThemeId) => void
  /** Where the focus goes afterwards; without it, back to the button. */
  onClose?: () => void
  compact?: boolean
}) {
  const [open, setOpen] = useState(false)
  const label = value === 'classic' ? 'Card mood' : `Card mood: ${THEMES[value]}`
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        {compact ? (
          <button type="button" className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground" aria-label={label} title="Card mood">
            <Palette className="h-3 w-3" />
          </button>
        ) : (
          <Button type="button" size="sm" variant="ghost" className="min-w-0 px-2" aria-label={label}>
            {value === 'classic' ? <Palette /> : <span className={cn(designClass(value), 'h-4 w-5 shrink-0 overflow-hidden rounded border')}><DesignArt theme={value} /></span>}
            <span className="truncate">{value === 'classic' ? 'Mood' : THEMES[value]}</span>
          </Button>
        )}
      </PopoverTrigger>
      <PopoverContent
        align="start"
        collisionPadding={8}
        className="w-80 max-w-[calc(100vw-1rem)] p-3"
        onCloseAutoFocus={(e) => { if (onClose) { e.preventDefault(); onClose() } }}
      >
        <div className="mb-2 flex items-baseline justify-between gap-2">
          <p className="text-sm font-medium">Card mood</p>
          <p className="text-xs text-muted-foreground">Others see it when writing ends</p>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3" role="group" aria-label="Card mood">
          {THEME_IDS.map((id) => (
            <button
              key={id}
              type="button"
              aria-pressed={value === id}
              onClick={() => onChange(id)}
              className={cn(
                'group/mood rounded-lg p-1 text-left outline-none transition-colors hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50',
                value === id && 'bg-primary/10 ring-2 ring-primary',
              )}
            >
              <span className={cn('relative block h-14 rounded-md border bg-card px-2 pt-2', designClass(id))}>
                <DesignArt theme={id} />
                <span className="block h-1.5 w-4/5 rounded-full bg-current opacity-60" />
                <span className="mt-1 block h-1.5 w-1/2 rounded-full bg-current opacity-40" />
                {value === id && (
                  <span className="absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full bg-primary text-primary-foreground"><Check className="h-3 w-3" /></span>
                )}
              </span>
              <span className="mt-1 block truncate px-0.5 text-xs font-medium">{THEMES[id]}</span>
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}
