/**
 * The card synchronisation rules on their own (card-sync.ts), without React:
 * revisions of rapid edits, snapshot ordering and completeness, placeholders,
 * deletions and the bounds on the metadata. All data is synthetic.
 */
import { describe, expect, it } from 'vitest'
import * as sync from '@/lib/store/card-sync'
import type { CardState } from '@/lib/store/card-sync'
import type { Database } from '@/types/supabase'

type Card = Database['public']['Tables']['retro_cards']['Row']

const RETRO = '00000000-0000-4000-8000-0000000000aa'
const OTHER_RETRO = '00000000-0000-4000-8000-0000000000bb'
const card = (id: string, over: Partial<Card> = {}): Card => ({
  id, retro_id: RETRO, author_id: 'me', participant_id: null, content: `Content ${id}`,
  column_name: 'Start', group_id: null, author_revealed: false, created_at: '2026-01-01T00:00:00Z', ...over,
})
const start = (cards: Card[] = []): CardState => ({ cards, cardSync: sync.emptyCardSync(RETRO, 1) })
const ids = (s: CardState) => s.cards.map((c) => c.id).sort()
const content = (s: CardState, id: string) => s.cards.find((c) => c.id === id)?.content

function snapshot(s: CardState, at = 0) {
  const { state, handle } = sync.beginSnapshot(s, at)
  return { state, apply: (st: CardState, rows: Card[], complete = true) => sync.applySnapshot(st, rows, { ...handle, complete }) }
}

describe('multiple rapid edits and stale rollback', () => {
  const twoEdits = () => {
    let s = start([card('c1', { content: 'v0' })])
    const e1 = sync.beginEdit(s, 'c1', 'v1')!
    s = e1.state
    const e2 = sync.beginEdit(s, 'c1', 'v2')!
    return { s: e2.state, t1: e1.token, t2: e2.token }
  }

  it('an older edit failing does not undo the newer edit on screen', () => {
    const { s, t1, t2 } = twoEdits()
    let next = sync.settleEdit(s, t1, 'failed').state
    expect(content(next, 'c1')).toBe('v2')
    next = sync.settleEdit(next, t2, 'ok').state
    expect(content(next, 'c1')).toBe('v2')
    expect(next.cardSync.pending.c1).toBeUndefined()
  })

  it('the newer edit failing rolls back to the last accepted text, not the original', () => {
    const { s, t1, t2 } = twoEdits()
    let next = sync.settleEdit(s, t1, 'ok').state
    next = sync.settleEdit(next, t2, 'failed').state
    expect(content(next, 'c1')).toBe('v1')
  })

  it('a rollback is replaced by an older edit that is accepted afterwards', () => {
    const { s, t1, t2 } = twoEdits()
    let next = sync.settleEdit(s, t2, 'failed').state
    expect(content(next, 'c1')).toBe('v0')
    next = sync.settleEdit(next, t1, 'ok').state
    expect(content(next, 'c1')).toBe('v1')
  })

  it('an older save answering last does not overwrite the newer accepted text', () => {
    const { s, t1, t2 } = twoEdits()
    let next = sync.settleEdit(s, t2, 'ok').state
    next = sync.settleEdit(next, t1, 'ok').state
    expect(content(next, 'c1')).toBe('v2')
  })

  it('both failing ends on the original text and clears the pending state', () => {
    const { s, t1, t2 } = twoEdits()
    let next = sync.settleEdit(s, t2, 'ambiguous').state
    next = sync.settleEdit(next, t1, 'failed').state
    expect(content(next, 'c1')).toBe('v0')
    expect(next.cardSync.pending).toEqual({})
  })

  it('a rollback keeps fields changed meanwhile by others', () => {
    let s = start([card('c1', { content: 'v0' })])
    const e1 = sync.beginEdit(s, 'c1', 'v1')!
    s = sync.applyServerRow(e1.state, card('c1', { content: 'v0', group_id: 'g1' }))
    s = sync.settleEdit(s, e1.token, 'failed').state
    expect(s.cards[0]).toMatchObject({ content: 'v0', group_id: 'g1' })
  })

  it('an echo of an earlier save does not replace text still being saved', () => {
    const { s } = twoEdits()
    const next = sync.applyServerRow(s, card('c1', { content: 'v1' }))
    expect(content(next, 'c1')).toBe('v2')
  })

  it('answers from another epoch are ignored', () => {
    const s = start([card('c1', { content: 'v0' })])
    const e1 = sync.beginEdit(s, 'c1', 'v1')!
    const remounted: CardState = { cards: e1.state.cards, cardSync: sync.emptyCardSync(RETRO, 2) }
    const { state, live } = sync.settleEdit(remounted, e1.token, 'failed')
    expect(live).toBe(false)
    expect(state).toBe(remounted)
  })
})

describe('snapshots', () => {
  it('an older snapshot answering after a newer one is ignored', () => {
    let s = start([card('c1', { group_id: null })])
    const older = snapshot(s)
    s = older.state
    const newer = snapshot(s)
    s = newer.apply(newer.state, [card('c1', { group_id: 'g1' })])
    const after = older.apply(s, [card('c1', { group_id: null })])
    expect(after).toBe(s)
    expect(after.cards[0].group_id).toBe('g1')
  })

  it('does not undo changes made after it was requested', () => {
    let s = start([card('c1', { content: 'old' })])
    const snap = snapshot(s)
    s = sync.applyServerRow(snap.state, card('c1', { content: 'new' }))
    s = snap.apply(s, [card('c1', { content: 'old' })])
    expect(content(s, 'c1')).toBe('new')
  })

  it('an incomplete snapshot updates rows but removes nothing', () => {
    let s = start([card('c1', { content: 'old' }), card('c2')])
    const snap = snapshot(s)
    s = snap.apply(snap.state, [card('c1', { content: 'new' })], false)
    expect(ids(s)).toEqual(['c1', 'c2'])
    expect(content(s, 'c1')).toBe('new')
  })

  it('an empty complete snapshot empties the board', () => {
    const s = start([card('c1')])
    const snap = snapshot(s)
    expect(snap.apply(snap.state, []).cards).toEqual([])
  })

  it('never removes a pending card', () => {
    const created = sync.beginCreate(start(), card('c1'))
    const snap = snapshot(created.state)
    expect(ids(snap.apply(snap.state, []))).toEqual(['c1'])
  })

  it('ignores rows of another retro', () => {
    const s = start()
    const snap = snapshot(s)
    expect(snap.apply(snap.state, [card('x', { retro_id: OTHER_RETRO })]).cards).toEqual([])
  })

  it('keeps the card list and its objects when nothing changed', () => {
    const s = start([card('c1'), card('c2')])
    const snap = snapshot(s)
    const after = snap.apply(snap.state, [card('c1'), card('c2')])
    expect(after.cards).toBe(s.cards)
    const edited = snap.apply(snap.state, [card('c1', { content: 'new' }), card('c2')])
    expect(edited.cards[1]).toBe(s.cards[1])
  })

  it('drops touch marks it has made obsolete', () => {
    let s = sync.applyServerRow(start(), card('c1'))
    expect(Object.keys(s.cardSync.touched)).toEqual(['c1'])
    const snap = snapshot(s)
    s = snap.apply(snap.state, [card('c1')])
    expect(s.cardSync.touched).toEqual({})
  })
})

describe('deletions', () => {
  it('stay in force until a complete snapshot requested later confirms them', () => {
    let s = sync.applyServerDelete(start([card('c1')]), 'c1')
    const partial = snapshot(s)
    s = partial.apply(partial.state, [], false)
    expect(s.cardSync.deleted.c1.confirmed).toBe(false)
    const full = snapshot(s)
    s = full.apply(full.state, [])
    expect(s.cardSync.deleted.c1.confirmed).toBe(true)
  })

  it('block late events and broadcasts even after confirmation', () => {
    let s = sync.applyServerDelete(start([card('c1')]), 'c1')
    const full = snapshot(s)
    s = full.apply(full.state, [])
    s = sync.applyServerRow(s, card('c1'))
    s = sync.applyBroadcastCard(s, card('c1', { content: '' }), 0)
    s = sync.applyBroadcastReplace(s, 'tmp', card('c1', { content: '' }), 0)
    expect(s.cards).toEqual([])
  })

  it('give way to a later snapshot that still has the card', () => {
    let s = sync.applyBroadcastDelete(start([card('c1')]), 'c1')
    expect(s.cards).toEqual([])
    const snap = snapshot(s)
    s = snap.apply(snap.state, [card('c1')])
    expect(ids(s)).toEqual(['c1'])
    expect(s.cardSync.deleted.c1).toBeUndefined()
  })

  it('keep a bounded number of confirmed deletions, newest first', () => {
    let s = start()
    const total = sync.MAX_CONFIRMED_DELETIONS + 100
    for (let i = 0; i < total; i++) s = sync.applyServerDelete(s, `d${i}`)
    const snap = snapshot(s)
    s = snap.apply(snap.state, [])
    const kept = Object.keys(s.cardSync.deleted)
    expect(kept).toHaveLength(sync.MAX_CONFIRMED_DELETIONS)
    expect(kept).toContain(`d${total - 1}`)
    expect(kept).not.toContain('d0')
  })

  it('never drop an unconfirmed deletion to stay in bounds', () => {
    let s = start()
    const total = sync.MAX_CONFIRMED_DELETIONS + 100
    for (let i = 0; i < total; i++) s = sync.applyServerDelete(s, `d${i}`)
    const snap = snapshot(s)
    s = snap.apply(snap.state, [], false)
    expect(Object.keys(s.cardSync.deleted)).toHaveLength(total)
  })
})

describe('broadcast placeholders', () => {
  it('never carry or overwrite content', () => {
    let s = start([card('c1', { content: 'known' })])
    s = sync.applyBroadcastCard(s, card('c1', { content: '' }), 0)
    s = sync.applyBroadcastCard(s, card('c2', { content: 'leaked?' }), 0)
    expect(content(s, 'c1')).toBe('known')
    expect(content(s, 'c2')).toBe('')
  })

  it('are hydrated by a full row', () => {
    let s = sync.applyBroadcastCard(start(), card('c1', { content: '' }), 0)
    s = sync.applyServerRow(s, card('c1', { content: 'full' }))
    expect(content(s, 'c1')).toBe('full')
    expect(s.cardSync.placeholders).toEqual({})
  })

  it('survive snapshots requested within the grace period, then go', () => {
    let s = sync.applyBroadcastCard(start(), card('c1', { content: '' }), 1_000)
    const early = snapshot(s, 1_000 + sync.BROADCAST_GRACE_MS - 1)
    s = early.apply(early.state, [])
    expect(ids(s)).toEqual(['c1'])
    const late = snapshot(s, 1_000 + sync.BROADCAST_GRACE_MS)
    s = late.apply(late.state, [])
    expect(s.cards).toEqual([])
    expect(s.cardSync.placeholders).toEqual({})
  })

  it('legacy replace swaps only a placeholder, never a known card', () => {
    let s = start([card('known')])
    s = sync.applyBroadcastReplace(s, 'known', card('c2', { content: '' }), 0)
    expect(ids(s)).toEqual(['c2', 'known'])
  })

  it('a broadcast delete does not touch a card this client is still saving', () => {
    const created = sync.beginCreate(start(), card('c1'))
    expect(ids(sync.applyBroadcastDelete(created.state, 'c1'))).toEqual(['c1'])
  })
})

describe('creations and deletions settled ambiguously', () => {
  it('a creation that may have failed is rolled back and restored by the committed row', () => {
    const created = sync.beginCreate(start(), card('c1'))
    let s = sync.settleCreate(created.state, created.token, 'ambiguous').state
    expect(s.cards).toEqual([])
    s = sync.applyServerRow(s, card('c1'))
    expect(ids(s)).toEqual(['c1'])
  })

  it('a deletion that may have failed keeps the card for a later snapshot to decide', () => {
    const del = sync.beginDelete(start([card('c1')]), 'c1')!
    let s = sync.settleDelete(del.state, del.token, 'ambiguous').state
    expect(ids(s)).toEqual(['c1'])
    const snap = snapshot(s)
    s = snap.apply(snap.state, [])
    expect(s.cards).toEqual([])
  })

  it('a stale snapshot does not remove a card saved after it was requested', () => {
    const created = sync.beginCreate(start(), card('c1'))
    const snap = snapshot(created.state) // read before the insert committed
    const s = sync.settleCreate(snap.state, created.token, 'ok', card('c1')).state
    expect(ids(snap.apply(s, []))).toEqual(['c1'])
  })
})

describe('review fixes', () => {
  it('a superseded edit changes nothing on screen and settles its share of the pending state', () => {
    let s = start([card('c1', { content: 'v0' })])
    const e1 = sync.beginEdit(s, 'c1', 'v1')!
    const e2 = sync.beginEdit(e1.state, 'c1', 'v2')!
    const e3 = sync.beginEdit(e2.state, 'c1', 'v3')!
    s = sync.settleEdit(e3.state, e2.token, 'superseded').state
    expect(content(s, 'c1')).toBe('v3')
    s = sync.settleEdit(s, e1.token, 'ok').state
    const last = sync.settleEdit(s, e3.token, 'failed')
    expect(last.rolledBack).toBe(true)
    expect(content(last.state, 'c1')).toBe('v1')
    expect(last.state.cardSync.pending).toEqual({})
  })

  it('reports a rollback only when the failed edit was on screen', () => {
    const s = start([card('c1', { content: 'v0' })])
    const e1 = sync.beginEdit(s, 'c1', 'v1')!
    const e2 = sync.beginEdit(e1.state, 'c1', 'v2')!
    expect(sync.settleEdit(e2.state, e1.token, 'failed').rolledBack).toBe(false)
    expect(sync.settleEdit(e2.state, e2.token, 'failed').rolledBack).toBe(true)
    expect(sync.settleEdit(e2.state, e2.token, 'ok').rolledBack).toBe(false)
  })

  it('an unknown creation keeps the card as an unconfirmed placeholder with its text', () => {
    const created = sync.beginCreate(start(), card('c1', { content: 'mine' }))
    let s = sync.settleCreate(created.state, created.token, 'unknown', undefined, 1_000).state
    expect(content(s, 'c1')).toBe('mine')
    expect(s.cardSync.pending).toEqual({})
    expect(s.cardSync.placeholders.c1.at).toBe(1_000)

    const early = snapshot(s, 1_000 + sync.BROADCAST_GRACE_MS - 1)
    s = early.apply(early.state, [])
    expect(ids(s)).toEqual(['c1'])
    const late = snapshot(s, 1_000 + sync.BROADCAST_GRACE_MS)
    expect(late.apply(late.state, []).cards).toEqual([])
  })

  it('an unknown creation confirmed by a snapshot row becomes a normal card', () => {
    const created = sync.beginCreate(start(), card('c1', { content: 'mine' }))
    let s = sync.settleCreate(created.state, created.token, 'unknown', undefined, 0).state
    const snap = snapshot(s, 0)
    s = snap.apply(snap.state, [card('c1', { content: 'mine' })])
    expect(s.cardSync.placeholders).toEqual({})
    expect(content(s, 'c1')).toBe('mine')
  })

  it('bounds every kind of tracking entry while snapshots keep failing', () => {
    let s = start()
    const n = sync.MAX_TRACKED_ENTRIES + 500
    for (let i = 0; i < n; i++) {
      s = sync.applyServerDelete(s, `d${i}`)
      s = sync.applyBroadcastCard(s, card(`p${i}`, { content: '' }), i)
      s = sync.applyServerRow(s, card(`r${i}`))
    }
    const { deleted, placeholders, touched } = s.cardSync
    for (const record of [deleted, placeholders, touched]) {
      const size = Object.keys(record).length
      expect(size).toBeLessThanOrEqual(sync.MAX_TRACKED_ENTRIES)
      expect(size).toBeGreaterThanOrEqual(sync.MAX_TRACKED_ENTRIES * 0.9)
    }
    expect(deleted[`d${n - 1}`]).toBeDefined() // the newest are kept
    expect(deleted.d0).toBeUndefined()
  }, 30_000)
})

describe('review round 3', () => {
  it('CR-05: a removal by snapshot is remembered as a confirmed deletion', () => {
    let s = start([card('c1')])
    const snap = snapshot(s)
    s = snap.apply(snap.state, [])
    expect(s.cardSync.deleted.c1).toMatchObject({ confirmed: true })

    s = sync.applyServerRow(s, card('c1'))
    s = sync.applyBroadcastCard(s, card('c1', { content: '' }), 0)
    expect(s.cards).toEqual([])

    const later = snapshot(s)
    s = later.apply(later.state, [card('c1', { content: 'back' })])
    expect(content(s, 'c1')).toBe('back')
    expect(s.cardSync.deleted.c1).toBeUndefined()
  })

  it('CR-05: cards kept by a snapshot are not marked deleted', () => {
    let s = sync.beginCreate(start(), card('pending')).state
    s = sync.applyBroadcastCard(s, card('ph', { content: '' }), 0)
    const snap = snapshot(s, 1) // within the placeholder grace
    s = snap.apply(snap.state, [], true)
    expect(ids(s)).toEqual(['pending', 'ph'])
    expect(s.cardSync.deleted).toEqual({})
  })

  it('CR-05: an incomplete snapshot records no deletion', () => {
    const s = start([card('c1')])
    const snap = snapshot(s)
    expect(snap.apply(snap.state, [], false).cardSync.deleted).toEqual({})
  })

  it('CR-05: deletions recorded by snapshots stay within the confirmed bound', () => {
    const n = sync.MAX_CONFIRMED_DELETIONS + 100
    const s = start(Array.from({ length: n }, (_, i) => card(`c${i}`)))
    const snap = snapshot(s)
    const after = snap.apply(snap.state, [])
    expect(after.cards).toEqual([])
    expect(Object.keys(after.cardSync.deleted).length).toBeLessThanOrEqual(sync.MAX_CONFIRMED_DELETIONS)
  })

  it('CR-07: a row seen while a creation is pending makes any outcome a save', () => {
    for (const outcome of ['failed', 'ambiguous', 'unknown'] as const) {
      const created = sync.beginCreate(start(), card('c1', { content: 'mine' }))
      let s = sync.applyServerRow(created.state, card('c1', { content: 'mine' }))
      expect(s.cardSync.pending.c1).toMatchObject({ creating: true, rowSeen: true })
      const settled = sync.settleCreate(s, created.token, outcome, undefined, 0)
      s = settled.state
      expect(settled.saved).toBe(true)
      expect(ids(s)).toEqual(['c1'])
      expect(s.cardSync.pending).toEqual({})
      expect(s.cardSync.placeholders).toEqual({})
    }
  })

  it('CR-07: a snapshot row also marks a pending creation as seen', () => {
    const created = sync.beginCreate(start(), card('c1'))
    const snap = snapshot(created.state)
    const s = snap.apply(snap.state, [card('c1')])
    expect(s.cardSync.pending.c1).toMatchObject({ creating: true, rowSeen: true })
  })
})

describe('review round 4', () => {
  it('CR-08: no creation outcome restores a card whose deletion was observed', () => {
    for (const outcome of ['ok', 'failed', 'ambiguous', 'unknown'] as const) {
      const created = sync.beginCreate(start(), card('c1'))
      let s = sync.applyServerDelete(created.state, 'c1')
      const settled = sync.settleCreate(s, created.token, outcome, card('c1'), 0)
      s = settled.state
      expect(s.cards).toEqual([])
      expect(s.cardSync.placeholders).toEqual({})
      expect(s.cardSync.pending).toEqual({})
      s = sync.applyServerRow(s, card('c1'))
      expect(s.cards).toEqual([])
    }
  })
})
