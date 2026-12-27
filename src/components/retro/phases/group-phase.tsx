'use client'

import { useRetroStore } from '@/lib/store/retro-store'
import { DndProvider, useDrag, useDragLayer, useDrop } from 'react-dnd'
import { MultiBackend, TouchTransition, MouseTransition } from 'react-dnd-multi-backend'
import { HTML5Backend } from 'react-dnd-html5-backend'
import { TouchBackend } from 'react-dnd-touch-backend'
import { CardContent } from '@/components/ui/card'
import { DesignedCard } from '@/components/retro/engagement/card-design'
import { CardFace } from '@/components/retro/engagement/card-face'
import { ReactionsInTurn } from '@/components/retro/engagement/card-reactions'
import { createClient } from '@/lib/supabase/client'
import { Database } from '@/types/supabase'
import { toast } from 'sonner'
import { memo, useCallback, useLayoutEffect, useMemo, useState, useRef, useEffect } from 'react'
import { columnNames } from '@/lib/retro-columns'
import { PhaseControls } from '@/components/retro/phase-controls'
import { refusalText } from '@/lib/refusal'
import { useDrawingTime } from '@/lib/engagement/reveal'
import { createFusion, letGo, reachFor } from '@/lib/engagement/fusion'
import { holdMotion } from '@/lib/engagement/motion'

const HTML5toTouch = {
  backends: [
    { id: 'html5', backend: HTML5Backend, transition: MouseTransition },
    {
      id: 'touch',
      backend: TouchBackend,
      options: { enableMouseEvents: true },
      preview: true,
      transition: TouchTransition,
    },
  ],
}

const ItemType = { CARD: 'card' }

type CardRow = Database['public']['Tables']['retro_cards']['Row']
type GroupRow = Database['public']['Tables']['retro_groups']['Row']

// The board renders again with every change of the retro; a card only when it changed itself.
const DraggableCard = memo(function DraggableCard({ card, onDropOnCard }: { card: CardRow; onDropOnCard: (draggedId: string, targetId: string) => void }) {
  const [{ isDragging }, drag, preview] = useDrag(() => ({
    type: ItemType.CARD,
    item: { id: card.id, groupId: card.group_id },
    collect: (monitor) => ({ isDragging: monitor.isDragging() }),
  }), [card.id, card.group_id])

  const [{ isOver }, drop] = useDrop(() => ({
    accept: ItemType.CARD,
    drop: (item: { id: string }, monitor) => {
      if (item.id === card.id) return
      reachFor(item.id, monitor.getSourceClientOffset(), document.querySelector(`[data-card="${card.id}"]`))
      onDropOnCard(item.id, card.id)
    },
    collect: (monitor) => ({ isOver: monitor.isOver() }),
  }), [card.id, onDropOnCard])

  return (
    <div ref={(node) => { drop(preview(node)) }} data-card={card.id} style={{ opacity: isDragging ? 0.5 : 1 }}>
      <DesignedCard card={card} className={`mb-2 gap-0 bg-card pb-3 pt-0 shadow-sm hover:shadow-md transition-all ${isOver ? 'ring-2 ring-primary ring-offset-2' : ''}`}>
        {/* Held by its text. The reactions are for clicking. */}
        <CardContent ref={(node) => { drag(node) }} className="cursor-move px-3 pb-3 pt-9 wrap-anywhere"><CardFace card={card} /></CardContent>
        <ReactionsInTurn cardId={card.id} className="px-3" />
      </DesignedCard>
    </div>
  )
})

function GroupContainer({
  group, cards, onDropOnGroup, onDropOnCard,
}: {
  group: GroupRow
  cards: CardRow[]
  onDropOnGroup: (cardId: string, groupId: string) => void
  onDropOnCard: (draggedId: string, targetId: string) => void
}) {
  const [{ isOver }, drop] = useDrop(() => ({
    accept: ItemType.CARD,
    drop: (item: { id: string; groupId?: string }, monitor) => {
      if (item.groupId === group.id) return
      if (!monitor.didDrop()) reachFor(item.id, monitor.getSourceClientOffset(), document.querySelector(`[data-group="${group.id}"]`))
      onDropOnGroup(item.id, group.id)
    },
    collect: (monitor) => ({ isOver: monitor.isOver() }),
  }), [group.id])

  const [editing, setEditing] = useState(false)
  const [nameValue, setNameValue] = useState(group.name)
  const inputRef = useRef<HTMLInputElement>(null)
  const updateGroup = useRetroStore((s) => s.updateGroup)
  const supabase = createClient()

  const saveGroupName = async () => {
    const trimmed = nameValue.trim()
    if (!trimmed || trimmed === group.name) { setEditing(false); return }
    updateGroup({ ...group, name: trimmed })
    setEditing(false)
    const { error } = await supabase.from('retro_groups').update({ name: trimmed }).eq('id', group.id)
    if (error) { toast.error(refusalText(error, 'Failed to rename group')); updateGroup(group) }
  }

  return (
    <div
      ref={drop as unknown as React.LegacyRef<HTMLDivElement>}
      data-group={group.id}
      className={`mb-4 rounded-lg border-2 border-dashed p-3 transition-colors shadow-sm ${
        isOver ? 'border-primary bg-primary/15' : 'border-primary/20 bg-primary/5 hover:bg-primary/10'
      }`}
    >
      <div className="mb-2 flex items-center justify-between">
        {editing ? (
          <input
            ref={inputRef}
            className="flex-1 rounded border border-border bg-background px-2 py-0.5 text-sm font-medium focus:outline-none focus:ring-1 focus:ring-primary"
            value={nameValue}
            autoFocus
            onChange={(e) => setNameValue(e.target.value)}
            onBlur={saveGroupName}
            onKeyDown={(e) => {
              if (e.key === 'Enter') saveGroupName()
              if (e.key === 'Escape') { setEditing(false); setNameValue(group.name) }
            }}
            maxLength={80}
          />
        ) : (
          <h4
            className="font-medium text-sm text-muted-foreground cursor-pointer hover:text-foreground min-w-0 wrap-break-word"
            onDoubleClick={() => { setEditing(true); setNameValue(group.name) }}
            title="Double-click to rename"
          >
            {group.name}
          </h4>
        )}
        <span className="ml-2 text-xs text-muted-foreground bg-background px-2 py-0.5 rounded-full border shrink-0">{cards.length}</span>
      </div>
      <div className="space-y-2">
        {cards.map((card) => (
          <DraggableCard key={card.id} card={card} onDropOnCard={onDropOnCard} />
        ))}
      </div>
    </div>
  )
}

function ColumnDropZone({ column, children, onUngroup }: { column: string; children: React.ReactNode; onUngroup: (cardId: string, column: string) => void }) {
  const [{ isOver }, drop] = useDrop(() => ({
    accept: ItemType.CARD,
    drop: (item: { id: string; groupId?: string }, monitor) => { if (monitor.didDrop()) return; onUngroup(item.id, column) },
    collect: (monitor) => ({ isOver: monitor.isOver() }),
  }), [column])

  return (
    <div
      ref={drop as unknown as React.LegacyRef<HTMLDivElement>}
      className={`flex flex-col rounded-xl bg-muted/50 p-4 h-full transition-colors ${isOver ? 'bg-muted/80 ring-2 ring-inset ring-primary/20' : ''}`}
    >
      <h3 className="mb-4 font-semibold text-lg text-center uppercase tracking-wide text-muted-foreground">
        {column}
      </h3>
      <div className="flex-1 space-y-4 overflow-y-auto pr-2">{children}</div>
    </div>
  )
}

/** Nothing else moves while a card is being dragged. */
function StillWhileDragging() {
  const dragging = useDragLayer((monitor) => monitor.isDragging())
  useEffect(() => (dragging ? holdMotion() : undefined), [dragging])
  return null
}

export default function GroupPhase() {
  useDrawingTime()
  const retro = useRetroStore((s) => s.retro)
  const cards = useRetroStore((s) => s.cards)
  const groups = useRetroStore((s) => s.groups)
  const addGroup = useRetroStore((s) => s.addGroup)
  const updateCard = useRetroStore((s) => s.updateCard)
  const [supabase] = useState(createClient)
  const [userId, setUserId] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    supabase.auth.getUser().then(({ data }) => {
      if (!cancelled) setUserId(data.user?.id ?? null)
    })
    return () => { cancelled = true }
  }, [])

  const isOwner = userId && retro && (retro.moderator_id ?? retro.created_by) === userId

  const columns = useMemo(() => (retro ? columnNames(retro) : []), [retro])

  // Atomically dissolve via RPC: DB checks card count under a lock, preventing
  // the race where two clients concurrently drag the last card out of a group.
  const checkAndDissolveGroup = useCallback(async (groupId: string) => {
    await supabase.rpc('dissolve_group_if_empty', { p_group_id: groupId })
    // Realtime DELETE event on retro_groups will remove it from the store.
  }, [supabase])

  const handleAddToGroup = useCallback(async (cardId: string, groupId: string) => {
    const currentCards = useRetroStore.getState().cards
    const card = currentCards.find(c => c.id === cardId)
    if (!card || card.group_id === groupId) return
    const groupCards = currentCards.filter(c => c.group_id === groupId)
    const targetColumn = groupCards.length > 0 ? groupCards[0].column_name : card.column_name
    const sourceGroupId = card.group_id
    updateCard({ ...card, group_id: groupId, column_name: targetColumn })
    const { error } = await supabase.from('retro_cards').update({ group_id: groupId, column_name: targetColumn }).eq('id', cardId)
    if (error) { toast.error(refusalText(error, 'Failed to group card')); updateCard(card) }
    else if (sourceGroupId) await checkAndDissolveGroup(sourceGroupId)
  }, [supabase, updateCard, checkAndDissolveGroup])

  const handleMergeCards = useCallback(async (draggedCardId: string, targetCardId: string) => {
    const { retro } = useRetroStore.getState()
    if (!retro) return
    const currentCards = useRetroStore.getState().cards
    const currentGroups = useRetroStore.getState().groups
    const draggedCard = currentCards.find(c => c.id === draggedCardId)
    const targetCard = currentCards.find(c => c.id === targetCardId)
    if (!draggedCard || !targetCard) return

    const targetGroupExists = targetCard.group_id && currentGroups.some(g => g.id === targetCard.group_id)
    if (targetGroupExists) { handleAddToGroup(draggedCardId, targetCard.group_id!); return }

    const targetColumn = targetCard.column_name
    const sourceGroupId = draggedCard.group_id

    const { data, error } = await supabase.from('retro_groups').insert({ retro_id: retro.id, name: 'Group' }).select('*').single()
    if (error || !data) { letGo(); toast.error(refusalText(error, 'Failed to create group')); return }

    const group = data as GroupRow
    addGroup(group)
    updateCard({ ...draggedCard, group_id: group.id, column_name: targetColumn })
    updateCard({ ...targetCard, group_id: group.id, column_name: targetColumn })

    const [dragged, target] = await Promise.all([
      supabase.from('retro_cards').update({ group_id: group.id, column_name: targetColumn }).eq('id', draggedCardId),
      supabase.from('retro_cards').update({ group_id: group.id, column_name: targetColumn }).eq('id', targetCardId),
    ])
    // Show only what was saved: the others vote on that.
    if (dragged.error) updateCard(draggedCard)
    if (target.error) updateCard(targetCard)
    if (dragged.error || target.error) toast.error(refusalText(dragged.error ?? target.error, 'Failed to group cards'))

    if (sourceGroupId && !dragged.error) await checkAndDissolveGroup(sourceGroupId)
  }, [supabase, addGroup, updateCard, checkAndDissolveGroup, handleAddToGroup])

  const handleUngroup = async (cardId: string, targetColumn: string) => {
    const currentCards = useRetroStore.getState().cards
    const card = currentCards.find(c => c.id === cardId)
    if (!card) return
    if (card.column_name === targetColumn && !card.group_id) return
    const sourceGroupId = card.group_id
    updateCard({ ...card, group_id: null, column_name: targetColumn })
    const { error } = await supabase.from('retro_cards').update({ group_id: null, column_name: targetColumn }).eq('id', cardId)
    if (error) { toast.error(refusalText(error, 'Failed to ungroup card')); updateCard(card) }
    else if (sourceGroupId) await checkAndDissolveGroup(sourceGroupId)
  }

  // Cards that join a group move there (fusion.ts). Nothing waits for it.
  const [fusion, setFusion] = useState<ReturnType<typeof createFusion> | null>(null)
  useEffect(() => {
    const made = createFusion()
    setFusion(made) // eslint-disable-line react-hooks/set-state-in-effect
    return made.stop
  }, [])
  useLayoutEffect(() => { fusion?.settle() }, [fusion, cards, groups])

  const columnData = useMemo(() => {
    return columns.reduce((acc, column) => {
      const columnCards = cards.filter(c => c.column_name === column && (!c.group_id || !groups.some(g => g.id === c.group_id)))
      const columnGroups = groups.filter(g => {
        const gc = cards.filter(c => c.group_id === g.id)
        return gc.length > 0 && gc[0].column_name === column
      })
      acc[column] = { columnCards, columnGroups }
      return acc
    }, {} as Record<string, { columnCards: CardRow[]; columnGroups: GroupRow[] }>)
  }, [cards, groups, columns])

  if (!retro) return null

  return (
    <DndProvider backend={MultiBackend} options={HTML5toTouch}>
      <StillWhileDragging />
      <div className="flex h-full flex-col p-4 sm:p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h2 className="whitespace-nowrap text-xl font-bold sm:text-2xl">Grouping Phase</h2>
          <div className="flex items-center gap-2">
            <div className="text-sm text-muted-foreground hidden sm:block">Drag cards to group · double-click to rename</div>
            {retro && <PhaseControls retro={retro} isModerator={!!isOwner} nextVariant="outline" />}
          </div>
        </div>

        <div className="grid h-full grid-cols-1 gap-6 md:grid-cols-3">
          {columns.map((column) => {
            const { columnCards, columnGroups } = columnData[column]
            return (
              <ColumnDropZone key={column} column={column} onUngroup={handleUngroup}>
                {columnGroups.map(group => (
                  <GroupContainer
                    key={group.id}
                    group={group}
                    cards={cards.filter(c => c.group_id === group.id)}
                    onDropOnGroup={handleAddToGroup}
                    onDropOnCard={handleMergeCards}
                  />
                ))}
                {columnCards.map(card => (
                  <DraggableCard key={card.id} card={card} onDropOnCard={handleMergeCards} />
                ))}
              </ColumnDropZone>
            )
          })}
        </div>
      </div>
    </DndProvider>
  )
}
