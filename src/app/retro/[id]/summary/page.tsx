'use client'

import { useRef, useState, useMemo } from 'react'
import { flushSync } from 'react-dom'
import { useRetroStore } from '@/lib/store/retro-store'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Download, CheckCircle2, Image as ImageIcon, LayoutDashboard } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'

import { DesignedPanel } from '@/components/retro/engagement/card-design'
import { ActionOwner } from '@/components/retro/engagement/volunteer-button'
import { CardReactions } from '@/components/retro/engagement/card-reactions'
import { TeamPulse } from '@/components/retro/engagement/team-pulse'
import { useEngagementStore } from '@/lib/engagement/store'
import { intoColumns } from '@/lib/retro-columns'
import { parseRetroConfig } from '@/lib/schemas'
import { cn } from '@/lib/utils'
import { savePdf, savePicture } from '@/lib/summary-files'

/** Longest wait for reactions and their drawings, if somebody saves a file right after opening the page. */
const READY_MS = 2_000

export default function SummaryPage() {
  const { retro, cards, votes, actionItems, groups } = useRetroStore()
  const router = useRouter()
  const [saving, setSaving] = useState<'pdf' | 'image' | null>(null)
  const isSaving = useRef(false) // the state alone lets a second click through until React has drawn it
  const [capturing, setCapturing] = useState<'pdf' | 'image' | null>(null)
  const isCapturing = capturing !== null
  const contentRef = useRef<HTMLDivElement>(null)

  const carriedItems = actionItems.filter(item => item.carried_over_from)

  // A carried copy has no card of its own; the review snapshot remembers which
  // card the original item was written for, keyed by the original's id.
  const carriedSourceCard = useMemo(() => {
    const review = parseRetroConfig(retro?.config).previousActionReview
    return new Map((review?.items ?? []).map(item => [item.id, item.cardContent]))
  }, [retro?.config])

  const columns = useMemo(() => {
    if (!retro) return []
    const votesOf = new Map<string, number>()
    votes.forEach(v => votesOf.set(v.card_id, (votesOf.get(v.card_id) ?? 0) + 1))

    const inGroup = new Set<string>()
    const together = groups.map(group => cards.filter(c => c.group_id === group.id)).filter(g => g.length > 0)
    together.forEach(g => g.forEach(c => inGroup.add(c.id)))

    const items = [...together, ...cards.filter(c => !inGroup.has(c.id)).map(c => [c])]
      .map(itemCards => ({
        id: itemCards[0].id,
        cards: itemCards,
        voteCount: itemCards.reduce((sum, c) => sum + (votesOf.get(c.id) ?? 0), 0),
        column: itemCards[0].column_name, // the cards of a group are all in one
      }))
      .sort((a, b) => b.voteCount - a.voteCount)
    return intoColumns(retro, items)
  }, [retro, cards, votes, groups])

  // Written for a card that was deleted afterwards.
  const looseActions = useMemo(() => {
    const ids = new Set(cards.map(c => c.id))
    return actionItems.filter(ai => !ai.carried_over_from && !(ai.card_id && ids.has(ai.card_id)))
  }, [actionItems, cards])

  // Expand the (normally scroll-clipped) columns to their natural full size
  // so the export captures everything, not just what fits on screen.
  const expandForCapture = async (what: 'pdf' | 'image') => {
    const until = Date.now() + READY_MS
    const waiting = () => {
      const { reactionsOffered, reactions } = useEngagementStore.getState()
      return (reactionsOffered && !reactions) || !!contentRef.current?.querySelector('[data-loading]')
    }
    const ready = async () => {
      while (waiting() && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 50))
    }
    await ready()
    // Two frames alone may pass before React has drawn it, and then the file
    // shows cut columns and which reactions the person who made it chose.
    flushSync(() => setCapturing(what))
    await ready() // a file shows reactions that the page keeps behind a button
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  }

  const fileName = (ending: string) => `retro-summary-${new Date().toISOString().split('T')[0]}.${ending}`

  const save = async (what: 'pdf' | 'image') => {
    if (!contentRef.current || isSaving.current) return
    isSaving.current = true
    setSaving(what)

    try {
      await expandForCapture(what)
      if (what === 'pdf') await savePdf(contentRef.current, retro?.name ?? '', fileName('pdf'), () => setCapturing(null))
      else await savePicture(contentRef.current, fileName('png'))
    } catch {
      toast.error(what === 'pdf' ? 'Failed to export PDF' : 'Failed to save image')
    } finally {
      isSaving.current = false
      setCapturing(null)
      setSaving(null)
    }
  }

  // The names data-file are for the PDF: see summary-files.ts.
  const columnClass = `w-80 flex flex-col bg-muted/30 rounded-lg p-4 border ${isCapturing ? 'h-auto' : 'h-full'}`
  const listClass = `flex-1 space-y-4 pr-2 ${isCapturing ? 'h-auto' : 'overflow-x-hidden overflow-y-auto thin-scrollbar'}`
  const cardClass = capturing === 'pdf' ? 'py-0' : '' // paper is short
  const actionClass = 'text-xs bg-green-50 dark:bg-green-950 text-green-900 dark:text-green-100 p-2 rounded border border-green-100 dark:border-green-900 break-words'

  if (!retro) {
    // ... existing loading
  }

  return (
    <div className="flex h-full flex-col p-8 space-y-8 overflow-hidden">
      <div className="flex items-center justify-between shrink-0">
        <div>
          <h1 className="text-3xl font-bold">Retro Summary</h1>
          <p className="text-muted-foreground mt-1">
            Review the outcome of your retrospective.
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => router.push('/dashboard')}>
            <LayoutDashboard className="mr-2 h-4 w-4" />
            Back to Dashboard
          </Button>
          <Button variant="outline" onClick={() => save('image')} disabled={saving !== null} aria-busy={saving === 'image'}>
            <ImageIcon className={`mr-2 h-4 w-4 ${saving === 'image' ? 'animate-pulse' : ''}`} />
            {saving === 'image' ? 'Saving...' : 'Save as Image'}
          </Button>
          <Button variant="outline" onClick={() => save('pdf')} disabled={saving !== null} aria-busy={saving === 'pdf'}>
            <Download className={`mr-2 h-4 w-4 ${saving === 'pdf' ? 'animate-bounce' : ''}`} />
            {saving === 'pdf' ? 'Exporting...' : 'Export PDF'}
          </Button>
        </div>
      </div>

      <div className="flex-1 overflow-x-auto">
        <div ref={contentRef} className={`flex gap-6 min-w-max w-fit pb-4 p-1 ${isCapturing ? 'h-auto' : 'h-full'}`}> {/* Added p-1 to prevent shadow clipping */}
          {carriedItems.length > 0 && (
            <div data-file="column" className={columnClass}>
              <div data-file="heading" className="font-semibold mb-4 px-2 py-1 rounded w-fit bg-blue-500/10 text-blue-600 dark:text-blue-400">
                Carried over
              </div>
              <div data-file="list" className={listClass}>
                {carriedItems.map(item => {
                  const sourceCard = item.carried_over_from ? carriedSourceCard.get(item.carried_over_from) : null
                  return (
                    <Card key={item.id} data-testid="carried-summary-item" className={cn('shadow-sm mt-2', cardClass)}>
                      <CardContent className="p-4 space-y-3">
                        {sourceCard && (
                          <p className="text-sm leading-relaxed break-words">{sourceCard}</p>
                        )}
                        <div className={sourceCard ? 'pt-3 border-t space-y-2' : 'space-y-2'}>
                          <div className="text-xs font-semibold text-muted-foreground flex items-center gap-1">
                            <CheckCircle2 className="w-3 h-3" />
                            Action Item
                          </div>
                          <div className={actionClass}>
                            {item.content}
                            {item.due_date && <span className="block mt-1 opacity-70">Due {item.due_date}</span>}
                            {!isCapturing && <ActionOwner item={item} />}
                          </div>
                        </div>
                      </CardContent>
                    </Card>
                  )
                })}
              </div>
            </div>
          )}
          {columns.map((column) => {
            return (
              <div key={column.id} data-file="column" className={columnClass}>
                <div
                  data-file="heading"
                  className="font-semibold mb-4 px-2 py-1 rounded w-fit"
                  style={{ backgroundColor: `${column.color}20`, color: column.color }}
                >
                  {column.name}
                </div>

                <div data-file="list" className={listClass}>
                  {column.items.map((item) => {
                    // Get action items for this item (group or single)
                    const itemCardIds = new Set(item.cards.map(c => c.id))
                    const itemActionItems = actionItems.filter(ai => ai.card_id && itemCardIds.has(ai.card_id))

                    return (
                      <Card key={item.id} className={cn('shadow-sm hover:shadow-md transition-shadow relative overflow-visible mt-2', cardClass)}>
                        <CardContent className="p-4 pt-6 space-y-3">
                          {/* Votes - Top Center Dots */}
                          {item.voteCount > 0 && (
                            <div className="absolute -top-3 left-1/2 -translate-x-1/2 bg-background px-2 py-1 rounded-full border shadow-sm flex items-center gap-1 z-10">
                              {Array.from({ length: Math.min(item.voteCount, 5) }).map((_, i) => (
                                <div key={i} className="w-2 h-2 rounded-full bg-primary" />
                              ))}
                              {item.voteCount > 5 && (
                                <span className="text-[10px] font-bold leading-none text-muted-foreground">+{item.voteCount - 5}</span>
                              )}
                            </div>
                          )}

                          {/* Content */}
                          <div className="space-y-2">
                            {item.cards.map(card => (
                              <DesignedPanel key={card.id} card={card} data-file="part">
                                <p className="text-sm leading-relaxed break-words">{card.content}</p>
                                <CardReactions cardId={card.id} readOnly forSharing={isCapturing} className="mt-2" />
                              </DesignedPanel>
                            ))}
                          </div>

                          {/* Action Items */}
                          {itemActionItems.length > 0 && (
                            <div className="pt-3 border-t space-y-2">
                              <div className="text-xs font-semibold text-muted-foreground flex items-center gap-1">
                                <CheckCircle2 className="w-3 h-3" />
                                Action Items
                              </div>
                              <ul className="space-y-1">
                                {itemActionItems.map(ai => (
                                  <li key={ai.id} data-file="part" className={actionClass}>
                                    {ai.content}
                                    {!isCapturing && <ActionOwner item={ai} />}
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )}
                        </CardContent>
                      </Card>
                    )
                  })}
                  
                  {column.items.length === 0 && (
                    <div className="text-center text-muted-foreground text-sm italic py-8">
                      No cards
                    </div>
                  )}
                </div>
              </div>
            )
          })}
          {looseActions.length > 0 && (
            <div data-file="column" className={columnClass}>
              <div data-file="heading" className="font-semibold mb-4 px-2 py-1 rounded w-fit bg-green-500/10 text-green-700 dark:text-green-400">
                Other action items
              </div>
              <div data-file="list" className={listClass}>
                {looseActions.map(ai => <div key={ai.id} className={actionClass}>{ai.content}{!isCapturing && <ActionOwner item={ai} />}</div>)}
              </div>
            </div>
          )}
          <TeamPulse capturing={isCapturing} />
        </div>
      </div>
    </div>
  )
}
