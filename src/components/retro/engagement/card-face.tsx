'use client'

import { memo, useCallback } from 'react'
import { cn } from '@/lib/utils'
import { effectOf, kindOf, stickerOf, STICKERS, type AnyLook, type EffectId, type StickerId } from '@/lib/engagement/catalog'
import { waveParts, watchEffect } from '@/lib/engagement/motion'
import { Chili, StickerArt } from './sticker-art'

/** The text of a card with its effect. It moves without React (motion.ts), and looks the same when it does not. */
export const ExpressiveText = memo(function ExpressiveText({ id, effect, text }: { id: string; effect: EffectId; text: string }) {
  const watch = useCallback((node: HTMLElement | null) => (node ? watchEffect(node, id, effect) : undefined), [id, effect])
  if (effect === 'none') return text
  const parts = effect === 'wave' ? waveParts(text) : null
  return (
    <span ref={watch} data-effect={effect} className="text-effect">
      {parts ? parts.map((p, i) => (p.moves ? <span key={i} data-word className="inline-block">{p.text}</span> : p.text)) : text}
    </span>
  )
})

export function Sticker({ id, large, pop }: { id: StickerId; large?: boolean; pop?: boolean }) {
  if (id === 'none') return null
  return (
    <span key={id} role="img" aria-label={`Sticker: ${STICKERS[id]}`} data-sticker={id} className={cn('card-sticker', large && 'card-sticker-large', pop && 'sticker-pop')}>
      <StickerArt id={id} className="size-full" />
    </span>
  )
}

export const UnpopularBadge = ({ className }: { className?: string }) => (
  <span className={cn('inline-flex items-center gap-1 rounded-full border border-red-700/25 bg-background px-1.5 py-0.5 text-[11px] font-medium leading-tight @[7rem]:px-2 @[7rem]:text-xs text-foreground', className)}>
    {/* In a very narrow column the words matter more. */}
    <Chili className="hidden size-3.5 shrink-0 @[7rem]:block" />
    Unpopular opinion
  </span>
)

/**
 * What a card says and how: its text, with the effect, the sticker and the label its author
 * gave it. In every phase the same. A card without any of them is its text, as always.
 */
export function CardFace({ card, large, pop }: { card: { id: string; content: string } & AnyLook; large?: boolean; pop?: boolean }) {
  const sticker = stickerOf(card.sticker)
  const text = <ExpressiveText id={card.id} effect={effectOf(card.effect)} text={card.content} />
  return (
    <>
      {kindOf(card.kind) === 'unpopular' && <span className="@container mb-1.5 flex"><UnpopularBadge /></span>}
      {/* Stands at the first line; the text makes room for it. */}
      {sticker === 'none' ? <span className="wrap-anywhere">{text}</span> : <span className="has-sticker wrap-anywhere"><Sticker id={sticker} large={large} pop={pop} />{text}</span>}
    </>
  )
}
