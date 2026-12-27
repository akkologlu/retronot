'use client'

import { memo, useState, useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'
import { useRetroStore } from '@/lib/store/retro-store'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Card, CardContent } from '@/components/ui/card'
import { DesignArt, designClass, DesignedCard, DesignPicker, useChosenTheme } from '@/components/retro/engagement/card-design'
import { CardFace } from '@/components/retro/engagement/card-face'
import { BuildTogether } from '@/components/retro/engagement/build-together'
import { IdeaButton, IdeaNote, IdeaPanel, ThoughtBubble } from '@/components/retro/engagement/inspiration'
import { StylePicker } from '@/components/retro/engagement/style-picker'
import { cn } from '@/lib/utils'
import { chooseTheme } from '@/lib/engagement/actions'
import { lookOf, PLAIN, sameLook, themeOf, type Look } from '@/lib/engagement/catalog'
import { endRest, restMotion, showNow } from '@/lib/engagement/motion'
import { BUBBLES, drawPrompt } from '@/lib/engagement/prompts'
import { useOffered } from '@/lib/engagement/store'
import { Plus, Send, Pencil, Check, X } from 'lucide-react'
import { motion, AnimatePresence } from 'framer-motion'
import { toast } from 'sonner'
import { z } from 'zod'
import { columnNames } from '@/lib/retro-columns'
import { ParticipantCount } from '@/components/retro/participant-count'
import { PhaseControls } from '@/components/retro/phase-controls'
import { createCard, updateCardContent, deleteCard } from '@/app/actions/card'
import { CardContentSchema, parseRetroConfig } from '@/lib/schemas'
import PhaseTimer from '@/components/retro/phase-timer'
import type { MutationOutcome } from '@/lib/store/card-sync'
import { cardWriteQueue, withWriteTimeout } from '@/lib/store/card-write-queue'
import { useKeptText } from '@/lib/kept-text'
import { createTypingSignal } from '@/lib/typing-signal'
import { announced, readThemedCards, type CardRow } from '@/lib/board-cards'

const CARD_MAX = 1000

// A server action that throws never answered: the change may or may not have
// been saved. The card store treats that as ambiguous and lets the next
// snapshot or realtime event settle it.
const NETWORK_ERROR = "Couldn't reach the server. Check your connection."
const NOT_SAVED = "Your card wasn't saved. Check your connection and try again."
const NOT_SENT = "Your card wasn't sent, because the page is still loading. Try again in a moment."
const SAVE_UNCONFIRMED = "Couldn't confirm your card was saved. It will disappear if it wasn't."

const KeptLook = z.object({ theme: z.string().nullish(), effect: z.string().nullish(), sticker: z.string().nullish(), kind: z.string().nullish() })
const KeptText = z.object({
  // `theme`: what a page from before the other looks has kept.
  boxes: z.array(z.object({ column: z.string(), content: z.string(), id: z.string().optional(), theme: z.string().optional(), look: KeptLook.optional() })),
  edits: z.array(z.object({ id: z.string(), content: z.string(), look: KeptLook.optional() })),
})
type KeptText = z.infer<typeof KeptText>

type CreateResult = { outcome: MutationOutcome; saved?: CardRow; message?: string; writingOver?: boolean }

/**
 * Enter sends, Shift+Enter is a new line. The Enter that picks a word in an input
 * method (Safari: only key code 229) belongs to that, and a held key sends once.
 */
function onEnter(e: KeyboardEvent, send: () => void) {
  if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return
  e.preventDefault()
  if (!e.repeat) send()
}

const SHOWN_OF_TEXT = 140

/** For a text that has no box to go back to at the moment. Stays until it is closed. */
function offerCopy(message: string, content: string) {
  toast.error(message, {
    description: content.length > SHOWN_OF_TEXT ? `${content.slice(0, SHOWN_OF_TEXT)}…` : content,
    duration: Infinity,
    closeButton: true,
    action: {
      label: 'Copy text',
      onClick: () => {
        navigator.clipboard.writeText(content).then(
          () => toast.success('Copied!'),
          () => toast.error("Couldn't copy the text."),
        )
      },
    },
  })
}

export default function WritePhase() {
  const { retro, userId, cards, drafts, realtimeChannel, cardSync } = useRetroStore()
  const [newCardContent, setNewCardContent] = useState('')
  // Every new card starts as a plain one.
  const [newLook, setNewLook] = useState<Look>(PLAIN)
  const newText = useRef<HTMLTextAreaElement>(null)
  const [activeColumn, setActiveColumn] = useState<string | null>(null)
  const [editingCardId, setEditingCardId] = useState<string | null>(null)
  const [editContent, setEditContent] = useState('')
  const [editLook, setEditLook] = useState<Look>(PLAIN)
  const looksOffered = useOffered('looks')
  // A question to begin with: the one that is looked at, and the one that is answered right
  // now. Neither ever becomes part of a card by itself.
  const [idea, setIdea] = useState<{ column: string; prompt: string } | null>(null)
  const [note, setNote] = useState<string | null>(null)
  // The bubbles are for somebody who has not begun. Once put away they stay away.
  const [begun, setBegun] = useState(false)
  // Texts brought back by a reload, offered one after another.
  const [waitingBoxes, setWaitingBoxes] = useState<KeptText['boxes']>([])
  const [waitingEdits, setWaitingEdits] = useState<KeptText['edits']>([])
  const [typing] = useState(() => createTypingSignal(() => useRetroStore.getState().realtimeChannel))

  const openEdit = (next?: KeptText['edits'][number]) => {
    setEditingCardId(next?.id ?? null)
    if (!next) return
    setEditContent(next.content)
    setEditLook(lookOf(next.look ?? cards.find((c) => c.id === next.id)))
  }
  const closeEdit = () => {
    const [next, ...rest] = waitingEdits
    setWaitingEdits(rest)
    openEdit(next)
  }
  const openBox = (next?: KeptText['boxes'][number]) => {
    setActiveColumn(next?.column ?? null)
    setNewLook(lookOf(next?.look ?? { theme: next?.theme }))
    if (next) setNewCardContent(next.content)
  }
  const closeBox = () => {
    const [next, ...rest] = waitingBoxes
    setWaitingBoxes(rest)
    openBox(next)
    setNote(null)
  }
  const showIdea = (column: string) => {
    setBegun(true)
    setIdea(idea?.column === column ? null : { column, prompt: drawPrompt() })
  }
  // An open box stays where it is, with its text, its look and the place of the cursor.
  const writeAbout = (prompt: string, column: string) => {
    setNote(prompt)
    setIdea(null)
    if (activeColumn) newText.current?.focus()
    else setActiveColumn(column)
  }

  // Unsent text, over a reload the user asked for: the open box, an open edit,
  // and own cards and edits whose saving had not been confirmed.
  const currentText = () => {
    const unsaved = cards
      .filter((c) => userId && c.author_id === userId && c.content && (cardSync.pending[c.id]?.creating || cardSync.placeholders[c.id]))
      .map((c) => ({ column: c.column_name, content: c.content, id: c.id, look: lookOf(c) }))
    const box = activeColumn && newCardContent ? [{ column: activeColumn, content: newCardContent, look: newLook }] : []
    const boxes = [...box, ...waitingBoxes, ...unsaved]
    const edit = editingCardId ? [{ id: editingCardId, content: editContent, look: editLook }] : []
    const unsavedEdits = cards
      .filter((c) => c.id !== editingCardId && (cardSync.pending[c.id]?.visibleRev ?? 0) > (cardSync.pending[c.id]?.confirmedRev ?? 0))
      .map((c) => ({ id: c.id, content: c.content, look: lookOf(c) }))
    const edits = [...edit, ...waitingEdits, ...unsavedEdits]
    return boxes.length || edits.length ? { boxes, edits } : null
  }
  // What was saved after all is not offered, and nothing typed since is replaced.
  const restoreText = (kept: KeptText) => {
    const boxes = kept.boxes.filter((b) => !cards.some((c) => c.id === b.id))
    if (!(activeColumn && newCardContent) && boxes.length) openBox(boxes.shift())
    setWaitingBoxes(boxes)
    const edits = kept.edits.filter((e) => cards.some((c) => c.id === e.id && (c.content !== e.content || (e.look && !sameLook(lookOf(e.look), lookOf(c))))))
    if (!editingCardId && edits.length) openEdit(edits.shift())
    setWaitingEdits(edits)
  }
  useKeptText({ userId, visit: retro, schema: KeptText, current: currentText, restore: restoreText })

  // Texts that were not saved, or not sent when the phase ended, are offered as
  // soon as there is a box for them: now, or when the retro is back in writing.
  const unsavedTexts = useRetroStore((s) => s.unsavedTexts)
  const latest = useRef({ offer: () => {}, leave: () => {} })
  useEffect(() => {
    latest.current = {
      offer: () => {
        if (!userId || !retro) return
        const boxes = useRetroStore.getState().takeUnsavedTexts(retro.id, userId).map(({ column, content, look }) => ({ column, content, look }))
        if (!boxes.length) return
        if (!(activeColumn && newCardContent)) openBox(boxes.shift())
        setWaitingBoxes([...waitingBoxes, ...boxes])
      },
      leave: () => {
        if (!userId || !retro) return
        const open = activeColumn && newCardContent ? [{ column: activeColumn, content: newCardContent, look: newLook }] : []
        useRetroStore.getState().keepUnsavedTexts(
          [...open, ...waitingBoxes].map(({ column, content, look }) => ({ retroId: retro.id, userId, column, content, look: lookOf(look) })),
        )
      },
    }
  })
  useEffect(() => { if (userId && unsavedTexts.length) latest.current.offer() }, [userId, unsavedTexts])
  useEffect(() => () => latest.current.leave(), [])

  const supabase = createClient()

  // A second Enter or click before the page has caught up still sees the text that
  // was just sent. It is that same submission, not another one.
  const sending = useRef(false)
  useEffect(() => { sending.current = false })

  if (!retro) return null

  const config = parseRetroConfig(retro.config)
  const columns = columnNames(retro)
  const isOwner = !!userId && (retro.moderator_id ?? retro.created_by) === userId
  const bubbles = !begun && !!userId && !activeColumn && !waitingBoxes.length && !cards.some((c) => c.author_id === userId)

  const sendCardSync = (payload: Record<string, unknown>) => {
    realtimeChannel?.send({ type: 'broadcast', event: 'card_sync', payload })
  }

  const handleAddCard = async (column: string) => {
    if (sending.current) return
    const parsed = CardContentSchema.safeParse(newCardContent)
    if (!parsed.success) { toast.error(parsed.error.issues[0].message); return }
    if (!userId) { toast.error(NOT_SENT); return }
    sending.current = true

    // The card keeps this id once saved, so every copy of it (broadcast,
    // realtime row, poll, action result) refers to the same card.
    const cardId = crypto.randomUUID()
    const optimisticCard: CardRow = {
      id: cardId,
      retro_id: retro.id,
      content: parsed.data,
      column_name: column,
      author_id: userId,
      participant_id: null,
      group_id: null,
      author_revealed: false,
      created_at: new Date().toISOString(),
      ...newLook,
    }

    const token = useRetroStore.getState().beginCardCreate(optimisticCard)
    setNewCardContent('')
    closeBox()

    // Announced at once, so that the others see a card right away. It takes the
    // place of the typing indicator.
    sendCardSync({ action: 'insert', card: announced(optimisticCard), draft_id: typing.submitted() })

    let save: CreateResult = { outcome: 'unknown' }
    try {
      save = await saveNewCard(optimisticCard, token.epoch)
    } finally {
      const { live, saved } = useRetroStore.getState().settleCardCreate(token, save.outcome, save.saved)
      if (live && !saved && save.outcome === 'failed') {
        useRetroStore.getState().keepUnsavedTexts([{ retroId: retro.id, userId, column, content: parsed.data, look: newLook }])
        if (save.writingOver || useRetroStore.getState().retro?.phase !== 'write') offerCopy(save.message ?? NOT_SAVED, parsed.data)
        else toast.error(save.message ?? NOT_SAVED)
        // Notify others to remove the card
        sendCardSync({ action: 'delete', cardId })
      } else if (live && !saved && save.outcome === 'unknown') {
        // Kept as unconfirmed: the next snapshot or realtime row decides.
        toast.warning(SAVE_UNCONFIRMED)
      }
    }
  }

  // Saves a new card with exactly one createCard call; no INSERT is ever
  // repeated, so a slow first one cannot land after a deletion of its retry.
  // - An answer is final: the card is saved, or the error rolls it back.
  // - No answer (thrown, or no reply within CARD_WRITE_TIMEOUT_MS): the insert
  //   may still commit. A read-only lookup of the id, equally bounded, confirms
  //   a row by this author in this retro. Anything short of that leaves the
  //   card unconfirmed for realtime and the next complete snapshots to settle;
  //   only a row owned by someone else proves this insert cannot exist.
  // - A row or a deletion seen meanwhile (realtime or the poll) settles it
  //   without a lookup; a stale result can then no longer restore the card.
  const saveNewCard = async (card: CardRow, epoch: number): Promise<CreateResult> => {
    const { theme, ...style } = lookOf(card)
    // Said only where it is not what every card is.
    const look: [string?, Omit<Look, 'theme'>?] =
      sameLook(lookOf(card), PLAIN) ? [] : sameLook(lookOf(card), { ...PLAIN, theme }) ? [theme] : [theme, style]
    try {
      const result = await withWriteTimeout(createCard(card.retro_id!, card.content, card.column_name, card.id, ...look))
      if (result.card) return { outcome: 'ok', saved: result.card }
      return { outcome: 'failed', message: result.error ?? 'Failed to add card', writingOver: result.writingOver }
    } catch {
      // No answer: the insert may or may not have committed.
    }
    const { cardSync } = useRetroStore.getState()
    if (cardSync.epoch !== epoch) return { outcome: 'unknown' }
    if (cardSync.pending[card.id]?.rowSeen || cardSync.deleted[card.id]) return { outcome: 'ok' }
    try {
      const { data, error } = await withWriteTimeout(
        readThemedCards((name) => supabase.rpc(name, { p_retro_id: card.retro_id }).eq('id', card.id).maybeSingle()),
      )
      if (error || !data) return { outcome: 'unknown' }
      if (data.author_id !== card.author_id || data.retro_id !== card.retro_id)
        return { outcome: 'failed', message: 'Could not save card' }
      return { outcome: 'ok', saved: data }
    } catch {
      return { outcome: 'unknown' }
    }
  }

  // Edits and deletes of one card go out one at a time (card-write-queue.ts),
  // so a slower earlier request can never be saved after a later one.
  const handleEditCard = (cardId: string) => {
    const parsed = CardContentSchema.safeParse(editContent)
    if (!parsed.success) { toast.error(parsed.error.issues[0].message); return }

    const look = looksOffered ? editLook : undefined
    const token = useRetroStore.getState().beginCardEdit(cardId, parsed.data, look)
    if (!token) return
    closeEdit()

    // No broadcast: it could only carry metadata, which an edit does not
    // change; the saved row reaches others through postgres_changes.
    cardWriteQueue.enqueue(cardId, {
      kind: 'edit',
      supersede: () => { useRetroStore.getState().settleCardEdit(token, 'superseded') },
      run: async () => {
        let outcome: MutationOutcome = 'ambiguous'
        let message = NETWORK_ERROR
        let saved: Look | undefined
        try {
          const result = await withWriteTimeout(updateCardContent(cardId, parsed.data, ...(look ? [look] : [])))
          if (result.error) {
            outcome = 'failed'
            message = result.error
          } else {
            outcome = 'ok'
            if (result.saved) saved = lookOf(result.saved)
          }
        } catch {
          // Ambiguous: rolled back here; the next snapshot shows what was saved.
        } finally {
          const { live, rolledBack } = useRetroStore.getState().settleCardEdit(token, outcome, saved)
          // A failure hidden by a newer edit on screen is not worth a message.
          if (live && rolledBack) toast.error(message)
        }
      },
    })
  }

  const handleDeleteCard = (cardId: string) => {
    const token = useRetroStore.getState().beginCardDelete(cardId)
    if (!token) return

    cardWriteQueue.enqueue(cardId, {
      kind: 'delete',
      run: async () => {
        let outcome: MutationOutcome = 'ambiguous'
        let message = NETWORK_ERROR
        try {
          const result = await withWriteTimeout(deleteCard(cardId))
          if (result.error) {
            outcome = 'failed'
            message = `Failed to delete card: ${result.error}`
          } else {
            outcome = 'ok'
          }
        } catch {
          // Ambiguous: the card stays; the next snapshot removes it if it is gone.
        } finally {
          const live = useRetroStore.getState().settleCardDelete(token, outcome)
          if (live) {
            if (outcome === 'ok') sendCardSync({ action: 'delete', cardId })
            else toast.error(message)
          }
        }
      },
    })
  }

  return (
    <div className="flex h-full flex-col p-4 sm:p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 sm:mb-6">
        <div className="flex items-center gap-4">
          <h2 className="whitespace-nowrap text-xl font-bold sm:text-2xl">Write Phase</h2>
          {config.phaseTimers?.write && retro.phase_started_at && (
            <PhaseTimer
              durationMinutes={config.phaseTimers.write}
              startedAt={retro.phase_started_at}
              isHost={!!isOwner}
              retroId={retro.id}
              phase="write"
            />
          )}
          <BuildTogether />
        </div>
        <div className="flex items-center gap-4">
          <div className="text-sm text-muted-foreground">
            <ParticipantCount />
          </div>
          <PhaseControls retro={retro} isModerator={!!isOwner} />
        </div>
      </div>

      <div className="grid h-full grid-cols-1 gap-6 md:grid-cols-3">
        {columns.map((column, at) => (
          <div key={column} className="flex flex-col rounded-xl bg-muted/50 p-4">
            <h3 className="mb-4 font-semibold text-lg text-center uppercase tracking-wide text-muted-foreground">
              {column}
            </h3>

            <div className="flex-1 space-y-4 overflow-y-auto pr-2">
              <Still when={retro.phase !== 'write' && !editingCardId}>
              <AnimatePresence mode="popLayout">
                {cards
                  .filter((c) => c.column_name === column)
                  .map((card) => {
                    const isMyCard = !!userId && card.author_id === userId
                    // Not while the card is still being saved or deleted, nor
                    // while its save is unconfirmed.
                    const pending = cardSync.pending[card.id]
                    const canChange = isMyCard && !pending?.creating && !pending?.deleting &&
                      !cardSync.placeholders[card.id]
                    const isEditing = editingCardId === card.id
                    return (
                      <motion.div
                        key={card.id}
                        initial={{ opacity: 0, scale: 0.9 }}
                        animate={{ opacity: 1, scale: 1 }}
                        exit={{ opacity: 0, scale: 0.9 }}
                        layout
                      >
                        <DesignedCard card={card} className="bg-card shadow-sm group relative">
                          <CardContent className="p-3">
                            {isEditing ? (
                              <div className="space-y-2">
                                <Textarea
                                  value={editContent}
                                  onChange={(e) => { setEditContent(e.target.value.slice(0, CARD_MAX)); restMotion() }}
                                  className="min-h-[60px] text-sm"
                                  autoFocus
                                  onKeyDown={(e) => {
                                    onEnter(e, () => handleEditCard(card.id))
                                    if (e.key === 'Escape') closeEdit()
                                  }}
                                />
                                {looksOffered && <LookPreview id={card.id} content={editContent} look={editLook} />}
                                <div className="flex flex-wrap items-center justify-between gap-x-2">
                                  <span className="text-xs text-muted-foreground">{editContent.length} / {CARD_MAX}</span>
                                  <div className="flex items-center gap-1">
                                    {looksOffered && <StylePicker compact value={editLook} onChange={setEditLook} />}
                                    <Button size="sm" variant="ghost" className="h-6 w-6 p-0 pointer-coarse:size-9" aria-label="Save changes" onClick={() => handleEditCard(card.id)}>
                                      <Check className="h-3 w-3" />
                                    </Button>
                                    <Button size="sm" variant="ghost" className="h-6 w-6 p-0 pointer-coarse:size-9" aria-label="Cancel changes" onClick={() => closeEdit()}>
                                      <X className="h-3 w-3" />
                                    </Button>
                                  </div>
                                </div>
                              </div>
                            ) : (
                              <>
                                <div
                                  className={isMyCard ? 'cursor-pointer wrap-anywhere' : 'blur-sm select-none'}
                                  onDoubleClick={() => {
                                    if (canChange) openEdit(card)
                                  }}
                                >
                                  {isMyCard ? <CardFace card={card} /> : 'Hidden Content'}
                                </div>
                                {canChange && (
                                  <div className={cn('absolute top-1 right-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 has-data-[state=open]:opacity-100 transition-opacity flex gap-1', themeOf(card.theme) !== 'classic' && 'rounded-md border bg-background')}>
                                    {!looksOffered && <OwnDesign card={card} />}
                                    <button
                                      className="rounded p-1 text-muted-foreground hover:text-foreground hover:bg-muted"
                                      onClick={() => openEdit(card)}
                                      aria-label="Edit card"
                                    >
                                      <Pencil className="h-3 w-3" />
                                    </button>
                                    <DeleteButton onDelete={() => handleDeleteCard(card.id)} />
                                  </div>
                                )}
                              </>
                            )}
                          </CardContent>
                        </DesignedCard>
                      </motion.div>
                    )
                  })}

                {Object.entries(drafts)
                  .filter(([, draft]) => draft.column === column)
                  .map(([id, draft]) => (
                    <motion.div
                      key={`draft-${id}`}
                      initial={{ opacity: 0, scale: 0.9 }}
                      animate={{ opacity: 0.7, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.9 }}
                      layout
                    >
                      <Card className="bg-card/50 border-dashed shadow-sm">
                        <CardContent className="p-3">
                          <div className="flex items-center gap-2 mb-2">
                            <span className="text-xs text-muted-foreground animate-pulse">Someone is typing...</span>
                          </div>
                          <div className="space-y-2">
                            <div className="h-4 bg-muted rounded w-full animate-pulse" />
                            {draft.length > 20 && <div className="h-4 bg-muted rounded w-3/4 animate-pulse" />}
                            {draft.length > 50 && <div className="h-4 bg-muted rounded w-5/6 animate-pulse" />}
                          </div>
                        </CardContent>
                      </Card>
                    </motion.div>
                  ))}
              </AnimatePresence>
              </Still>
            </div>

            {bubbles && at < BUBBLES.length && (
              <ThoughtBubble index={at} onOpen={(prompt) => writeAbout(prompt, column)} onHide={() => setBegun(true)} />
            )}

            <div className="mt-4">
              {idea?.column === column && (
                <IdeaPanel
                  prompt={idea.prompt}
                  onWrite={() => writeAbout(idea.prompt, column)}
                  onNext={() => setIdea({ column, prompt: drawPrompt() })}
                  onClose={() => setIdea(null)}
                />
              )}
              {activeColumn === column ? (
                <div className="space-y-2" data-composer>
                  {note && <IdeaNote prompt={note} onClose={() => { setNote(null); newText.current?.focus() }} />}
                  <div className={cn('rounded-md', designClass(newLook.theme), newLook.theme !== 'classic' && 'border')}>
                  <DesignArt theme={newLook.theme} />
                  <Textarea
                    ref={newText}
                    placeholder="Type your thought..."
                    value={newCardContent}
                    onChange={(e) => {
                      const content = e.target.value.slice(0, CARD_MAX)
                      setNewCardContent(content)
                      if (content) setBegun(true)
                      typing.typed(column, content.length)
                      restMotion()
                    }}
                    onBlur={(e) => {
                      // Choosing a look belongs to writing the card: nobody has to hear of it.
                      if (!e.relatedTarget?.closest('[data-composer], [data-radix-popper-content-wrapper]')) typing.stop()
                      endRest()
                    }}
                    className={cn('min-h-[80px]', newLook.theme !== 'classic' && 'border-transparent bg-transparent pb-9 text-inherit shadow-none placeholder:text-inherit placeholder:opacity-70 dark:bg-transparent')}
                    autoFocus
                    onKeyDown={(e) => onEnter(e, () => handleAddCard(column))}
                  />
                  </div>
                  {looksOffered && <LookPreview id="new" content={newCardContent} look={newLook} />}
                  <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                    <span className={`text-xs ${newCardContent.length >= CARD_MAX ? 'text-destructive' : 'text-muted-foreground'}`}>
                      {newCardContent.length} / {CARD_MAX}
                    </span>
                    <div className="flex gap-2">
                      {looksOffered
                        ? <StylePicker value={newLook} onChange={setNewLook} onClose={() => newText.current?.focus()} />
                        : <DesignPicker value={newLook.theme} onChange={(theme) => setNewLook({ ...PLAIN, theme })} onClose={() => newText.current?.focus()} />}
                      <Button size="sm" onClick={() => handleAddCard(column)} disabled={newCardContent.length === 0 || newCardContent.length > CARD_MAX}>
                        <Send className="mr-2 h-3 w-3" /> Add
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => {
                        closeBox()
                        typing.stop()
                      }}>
                        Cancel
                      </Button>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-x-1">
                  <Button
                    variant="outline"
                    className="min-w-32 flex-1 border-dashed"
                    onClick={() => setActiveColumn(column)}
                  >
                    <Plus className="mr-2 h-4 w-4" />
                    Add Card
                  </Button>
                  <IdeaButton open={idea?.column === column} onClick={() => showIdea(column)} />
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

/**
 * Writing is over and this page fades out while the next one is built: its cards
 * stay as they are, instead of following every change of the board once more.
 */
const Still = memo(
  function Still({ children }: { when: boolean; children: ReactNode }) { return <>{children}</> },
  (_, next) => next.when,
)

/** How the text will look, apart from the box it is typed in, which stays still. */
const LookPreview = memo(function LookPreview({ id, content, look }: { id: string; content: string; look: Look }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const text = box.current?.querySelector<HTMLElement>('[data-effect]')
    if (text) showNow(text)
  }, [look.effect])
  // The mood is on the box itself, or on the card around it.
  if (sameLook({ ...look, theme: 'classic' }, PLAIN)) return null
  return (
    <div ref={box} className="rounded-md border border-dashed bg-card px-3 py-2 text-sm wrap-anywhere" data-testid="look-preview">
      <p className="mb-1.5 text-xs text-muted-foreground">Preview</p>
      <CardFace pop card={{ id: `${id}-preview`, content: content.trim() || 'Your text', ...look }} />
    </div>
  )
})

/** Another look for a card that is saved already. */
function OwnDesign({ card }: { card: CardRow }) {
  const shown = useChosenTheme(card)
  return <DesignPicker compact value={shown} onChange={(theme) => { if (theme !== shown) chooseTheme(createClient(), card.id, theme) }} />
}

function DeleteButton({ onDelete }: { onDelete: () => void }) {
  const [isHolding, setIsHolding] = useState(false)

  return (
    <button
      className="relative rounded p-1 text-red-500 hover:bg-red-50 overflow-hidden"
      onMouseDown={() => setIsHolding(true)}
      onMouseUp={() => setIsHolding(false)}
      onMouseLeave={() => setIsHolding(false)}
      onTouchStart={() => setIsHolding(true)}
      onTouchEnd={() => setIsHolding(false)}
    >
      <span className="sr-only">Delete</span>
      <motion.div
        className="absolute inset-0 bg-red-200/50"
        initial={{ width: 0 }}
        animate={{ width: isHolding ? '100%' : 0 }}
        transition={{ duration: 1, ease: 'linear' }}
        onAnimationComplete={() => {
          if (isHolding) {
            onDelete()
            setIsHolding(false)
          }
        }}
      />
      <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="relative z-10"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
    </button>
  )
}
