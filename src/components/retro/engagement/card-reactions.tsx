'use client'

import { lazy, memo, Suspense, useCallback, useEffect, useRef, useState, type Ref, type RefObject } from 'react'
import { cn } from '@/lib/utils'
import { createClient } from '@/lib/supabase/client'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import {
  ANIMATED_REACTION_IDS,
  CARD_REACTION_IDS,
  EMOJI_REACTION_IDS,
  EMOJI_REACTIONS,
  isAnimated,
  MAX_REACTIONS_PER_CARD,
  reactionLabel,
  type AnimatedReactionId,
  type CardReactionId,
} from '@/lib/engagement/catalog'
import { reactToCard } from '@/lib/engagement/actions'
import { onArrival, PLAY_MS, takePlace } from '@/lib/engagement/arrivals'
import { useItsTurn } from '@/lib/engagement/quiet'
import { NO_REACTIONS, useEngagementStore, withWishes } from '@/lib/engagement/store'

// Loaded when the first of them is to be shown.
const ReactionArt = lazy(() => import('./reaction-art'))

const SHOWN = 5

// Bigger under a finger than under a pointer.
const HEIGHT = 'h-7 pointer-coarse:h-9'

/** In its place until its turn comes. */
const ReactionsLater = ({ className, place }: { className?: string; place?: Ref<HTMLDivElement> }) => <div ref={place} className={`${HEIGHT} ${className ?? ''}`} />

/** For a long board: the cards come first, then their reactions, a few at a time. */
export function ReactionsInTurn({ cardId, className }: { cardId: string; className?: string }) {
  const { turn, place } = useItsTurn(cardId)
  return turn ? <CardReactions cardId={cardId} className={className} /> : <ReactionsLater className={className} place={place} />
}

/** Still, and moving once when asked. Its place has its size before the drawing is loaded. */
function Animated({ id, className, arrivesAt }: { id: AnimatedReactionId; className: string; arrivesAt?: string }) {
  const [playing, setPlaying] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const play = useCallback(() => {
    if (timer.current || !takePlace()) return
    setPlaying(true)
    timer.current = setTimeout(() => {
      timer.current = undefined
      setPlaying(false)
    }, PLAY_MS)
  }, [])
  useEffect(() => (arrivesAt ? onArrival(arrivesAt, id, play) : undefined), [arrivesAt, id, play])
  useEffect(() => () => { clearTimeout(timer.current); timer.current = undefined }, [])
  return (
    <span className={cn('block shrink-0', className)} onPointerEnter={play} data-playing={playing || undefined}>
      <Suspense fallback={<span data-loading hidden />}><ReactionArt id={id} playing={playing} /></Suspense>
    </span>
  )
}

const Picture = ({ id, big, ...props }: { id: CardReactionId; big?: boolean; arrivesAt?: string }) =>
  isAnimated(id)
    ? <Animated id={id} className={big ? 'h-10 w-10' : 'h-5 w-5'} {...props} />
    : <span aria-hidden="true" className={big ? 'text-2xl leading-none' : 'text-[17px] leading-none'}>{EMOJI_REACTIONS[id].emoji}</span>

const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`

/**
 * What people think of a card, next to its text and apart from the votes: totals
 * and one's own choices. Nobody is told who reacted. Not rendered again with the
 * board, which happens often.
 */
export const CardReactions = memo(function CardReactions({ cardId, readOnly, forSharing, className }: { cardId: string; readOnly?: boolean; forSharing?: boolean; className?: string }) {
  // Null: this database has none.
  const saved = useEngagementStore((s) => (s.reactionsOffered ? (s.reactions?.[cardId] ?? NO_REACTIONS) : null))
  // Only what was clicked on this card: another card's click does not render this one.
  const wished = useEngagementStore((s) => {
    const prefix = `react:${cardId}:`
    const own = Object.keys(s.wishes).filter((k) => k.startsWith(prefix))
    return !own.length ? '' : own.map((k) => `${k}=${s.wishes[k]}`).join()
  })
  const [open, setOpen] = useState(false)
  // What was chosen here just now: it jumps once.
  const [popped, setPopped] = useState<CardReactionId | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)

  // The place stays, so that nothing moves when a database without them says so.
  if (!saved) return readOnly ? null : <ReactionsLater className={className} />

  const wishes = !wished ? {} : Object.fromEntries(wished.split(',').filter(Boolean).map((w) => [w.split('=')[0], w.endsWith('=true')]))
  const { counts, mine } = withWishes(cardId, saved, wishes)
  // Most cards have none, and a board has many cards.
  const ids = saved === NO_REACTIONS && !wished ? [] : CARD_REACTION_IDS.filter((id) => counts[id])
  const toggle = (id: CardReactionId) => {
    setPopped(mine.includes(id) ? null : id)
    reactToCard(createClient(), cardId, id, !mine.includes(id))
  }

  if (readOnly && !ids.length) return null

  const chip = (id: CardReactionId) => {
    // A picture that goes to others does not say what its maker chose.
    const own = !forSharing && mine.includes(id)
    const look = cn(
      // Never see-through: a design may be drawn behind it.
      'inline-flex items-center gap-1.5 rounded-full border border-foreground/20 bg-background px-2 text-[13px] font-semibold tabular-nums text-foreground shadow-xs pointer-coarse:px-3 pointer-coarse:text-sm',
      HEIGHT,
      own && 'border-primary bg-[color-mix(in_oklab,var(--primary)_16%,var(--background))] ring-1 ring-primary',
    )
    const label = `${reactionLabel(id)}: ${people(counts[id]!)}${own ? ', including you' : ''}`
    if (readOnly) return <span key={id} role="img" aria-label={label} title={reactionLabel(id)} className={look}><Picture id={id} />{counts[id]}</span>
    return (
      <button key={id} type="button" aria-pressed={own} aria-label={label} title={reactionLabel(id)} onClick={() => toggle(id)}
        onAnimationEnd={(e) => { if (e.target === e.currentTarget) setPopped(null) }}
        className={cn(look, popped === id && 'reaction-pop', 'outline-none transition-colors hover:border-primary focus-visible:ring-[3px] focus-visible:ring-ring/50')}>
        <Picture id={id} arrivesAt={cardId} />{counts[id]}
      </button>
    )
  }

  // Nobody can open the rest in a file.
  const shown = ids.length > SHOWN + 1 && !forSharing ? ids.slice(0, SHOWN) : ids
  const more = ids.length - shown.length

  return (
    <div className={`flex flex-wrap items-center gap-1.5 ${className ?? ''}`} role="group" aria-label="Reactions" data-testid="card-reactions">
      {shown.map(chip)}
      {(!readOnly || more > 0) && (
        <button
          ref={trigger}
          type="button"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          aria-label={more ? `${more} more reactions` : 'Add a reaction'}
          title={readOnly ? 'All reactions' : 'React'}
          className={`${readOnly ? '' : 'react-add '}inline-flex ${HEIGHT} min-w-8 items-center justify-center gap-0.5 rounded-full border border-foreground/20 bg-background px-2 text-[13px] font-semibold text-muted-foreground shadow-xs pointer-coarse:min-w-11 outline-none hover:border-primary hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50`}
        >
          {more > 0 && `+${more}`}
        </button>
      )}
      {/* A board has many cards: what the picker needs is made when one is opened. */}
      {open && (
        <Popover open onOpenChange={setOpen}>
          <PopoverAnchor virtualRef={trigger as RefObject<HTMLButtonElement>} />
          <PopoverContent
            align="start"
            aria-label={readOnly ? 'All reactions' : 'React to this card'}
            onCloseAutoFocus={(e) => { e.preventDefault(); trigger.current?.focus() }}
            // The button closes it by itself.
            onInteractOutside={(e) => { if (trigger.current?.contains(e.target as Node)) e.preventDefault() }}
            collisionPadding={8}
            className="max-h-(--radix-popover-content-available-height) w-80 max-w-[calc(100vw-1rem)] overflow-y-auto p-3">
            {!readOnly && (
              <>
                <div className="grid grid-cols-5 gap-1" role="group" aria-label="Emoji">
                  {EMOJI_REACTION_IDS.map((id) => (
                    <button key={id} type="button" aria-pressed={mine.includes(id)} aria-label={reactionLabel(id)} title={reactionLabel(id)} onClick={() => toggle(id)}
                      className={cn('flex h-11 items-center justify-center rounded-md outline-none transition-colors hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50', mine.includes(id) && 'bg-primary/10 ring-2 ring-primary')}>
                      <Picture id={id} big />
                    </button>
                  ))}
                </div>
                <div className="mt-2 grid grid-cols-4 gap-1 border-t pt-2" role="group" aria-label="Animated reactions">
                  {ANIMATED_REACTION_IDS.map((id) => (
                    <button key={id} type="button" aria-pressed={mine.includes(id)} onClick={() => toggle(id)}
                      className={cn('flex flex-col items-center gap-0.5 rounded-md px-0.5 py-1.5 outline-none transition-colors hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50', mine.includes(id) && 'bg-primary/10 ring-2 ring-primary')}>
                      <Picture id={id} big />
                      <span className="text-center text-[11px] leading-tight text-muted-foreground">{reactionLabel(id)}</span>
                    </button>
                  ))}
                </div>
                <p className="mt-2 text-[11px] text-muted-foreground">
                  {mine.length} of {MAX_REACTIONS_PER_CARD} used · only totals are shown
                </p>
              </>
            )}
            {ids.length > 0 && (
              <ul className={cn('space-y-1', !readOnly && 'mt-2 border-t pt-2')} aria-label="On this card">
                {ids.map((id) => (
                  <li key={id} className="flex items-center gap-2 text-xs">
                    <span className="flex h-7 w-7 items-center justify-center">{isAnimated(id) ? <Animated id={id} className="h-7 w-7" /> : <Picture id={id} big />}</span>
                    <span className="flex-1">{reactionLabel(id)}</span>
                    <span className="tabular-nums text-muted-foreground">{people(counts[id]!)}</span>
                  </li>
                ))}
              </ul>
            )}
          </PopoverContent>
        </Popover>
      )}
    </div>
  )
})
