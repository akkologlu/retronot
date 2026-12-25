/**
 * In-memory tables behind review-db-core. One request is atomic, like one
 * PostgREST request; a sequence of requests is not. It has no row level
 * security, constraints or triggers, and its functions are stand-ins for those
 * of migration 059: the same scenarios run against the real ones in
 * supabase/tests.
 */
import { embedded, ReviewDbBase, type Filter, type Query, type Result, type Row } from './review-db-core'

const DEFAULTS: Record<string, () => Row> = {
  action_items: () => ({
    completed: false, card_id: null, assigned_to_user_id: null, due_date: null, created_by: null, carried_over_from: null,
    resolution: null, resolved_at: null,
  }),
  retros: () => ({ config: {}, moderator_id: null, archived_at: null, phase_started_at: null }),
}

const passes = (row: Row, filter: Filter): boolean => {
  if (filter.op === 'or') return filter.any.some((f) => passes(row, f))
  const { op, column, value } = filter
  const actual = row[column] ?? null
  switch (op) {
    case 'eq': return actual === value
    case 'neq': return actual !== value
    case 'is': return actual === value
    case 'in': return (value as unknown[]).includes(actual)
  }
}

const compare = (a: unknown, b: unknown) => (a === b ? 0 : (a as string) < (b as string) ? -1 : 1)

type ResolveArgs = { p_retro_id: string; p_item_id: string; p_decision: string }

class MemoryReviewDb extends ReviewDbBase {
  private tables: Record<string, Row[]> = {}
  private clock = 0
  private table = (name: string) => (this.tables[name] ??= [])

  protected async wipe() {
    this.tables = {}
  }
  private add(table: string, row: Row) {
    // Later inserts get later timestamps, all after the seeded rows' ones.
    const created_at = new Date(Date.UTC(2026, 5, 1) + this.clock++ * 1000).toISOString()
    const saved = { id: crypto.randomUUID(), created_at, ...DEFAULTS[table]?.(), ...structuredClone(row) }
    this.table(table).push(saved)
    return saved
  }
  async seed(table: string, rows: Row[]) {
    rows.forEach((row) => this.add(table, row))
  }
  async rows(table: string) {
    return structuredClone(this.table(table))
  }
  async patch(table: string, id: string, values: Row) {
    this.table(table).filter((r) => r.id === id).forEach((r) => Object.assign(r, structuredClone(values)))
  }
  async remove(table: string, id: string) {
    this.tables[table] = this.table(table).filter((r) => r.id !== id)
  }

  protected async execute(q: Query): Promise<Result> {
    if (q.op === 'rpc') {
      if (q.table === 'reviewable_action_items') return { data: this.reviewable(q.payload!.p_retro_id), error: null }
      if (q.table.startsWith('board_cards'))
        return { data: this.table('retro_cards').filter((r) => r.retro_id === q.payload!.p_retro_id && q.filters.every((f) => passes(r, f))), error: null }
      if (q.table !== 'resolve_previous_action_item')
        return { data: null, error: { message: `Could not find the function public.${q.table}`, code: 'PGRST202' } }
      try {
        return { data: this.resolveAction(q.user, q.payload as ResolveArgs), error: null }
      } catch (e) {
        return { data: null, error: { message: (e as Error).message, code: 'P0001' } }
      }
    }
    if (q.op === 'insert') return this.answer(q, [this.add(q.table, q.payload!)])

    let rows = this.table(q.table).filter((r) => q.filters.every((f) => passes(r, f)))
    if (q.op === 'update') rows.forEach((r) => Object.assign(r, structuredClone(q.payload)))
    if (q.op === 'delete') this.tables[q.table] = this.table(q.table).filter((r) => !rows.includes(r))
    if (q.op !== 'select') return this.answer(q, rows)

    const count = q.count ? rows.length : null
    rows = [...rows].sort((a, b) => {
      for (const { column, ascending } of q.order) {
        const order = compare(a[column], b[column])
        if (order) return ascending ? order : -order
      }
      return 0
    })
    if (q.limit !== undefined) rows = rows.slice(0, q.limit)
    return { data: q.head ? null : this.embed(q, rows), error: null, count }
  }
  /** Migration 059: what the data proves about an action without a resolution. */
  private evidence(action: Row): string {
    const claims = this.table('retros').flatMap((r) =>
      ((r.config as { previousActionReview?: { items: Row[] } }).previousActionReview?.items ?? [])
        .filter((i) => i.id === action.id && i.status !== 'pending').map((i) => ({ reviewer: r.id, status: i.status })))
    const next = this.table('action_items').filter((a) => a.carried_over_from === action.id)
    const all = (status: string) => claims.every((c) => c.status === status)
    if (next.length === 0) {
      if (action.completed) return all('done') ? 'done' : 'ambiguous'
      return claims.length ? 'ambiguous' : 'open'
    }
    const confirmed = next.length === 1 && claims.some((c) => c.reviewer === next[0].retro_id)
    return !action.completed && confirmed && all('carried') ? 'carried' : 'ambiguous'
  }
  private reviewable(retroId: unknown) {
    const team = this.table('retros').find((r) => r.id === retroId)?.team_id
    const [previous] = this.table('retros')
      .filter((r) => r.team_id === team && r.id !== retroId && r.phase === 'summary' && !r.archived_at)
      .sort((a, b) => compare(b.created_at, a.created_at))
    return this.table('action_items')
      .filter((a) => a.retro_id === previous?.id && !a.completed && !a.resolution && this.evidence(a) === 'open').map((a) => a.id)
  }
  /** Migration 059, without locks: nothing else runs during one request here. */
  private resolveAction(user: string, { p_retro_id, p_item_id, p_decision }: ResolveArgs) {
    if (!['done', 'carried', 'dropped'].includes(p_decision)) throw new Error('Invalid decision')
    const find = (table: string, id: unknown) => this.table(table).find((r) => r.id === id)
    const retro = find('retros', p_retro_id)
    if (!retro || !this.table('team_members').some((m) => m.team_id === retro.team_id && m.user_id === user))
      throw new Error('Retro not found')
    if ((retro.moderator_id ?? retro.created_by) !== user) throw new Error('Not authorized')
    if (retro.phase !== 'review') throw new Error('Wrong phase')

    const items = (retro.config as { previousActionReview?: { items: Row[] } }).previousActionReview?.items ?? []
    const item = items.find((i) => i.id === p_item_id)
    if (!item) throw new Error('Action item not found')
    const row = find('action_items', p_item_id)
    const source = find('retros', row?.retro_id)
    const action = source && source !== retro && source.team_id === retro.team_id && source.phase === 'summary' ? row : undefined

    let status = action?.resolution as string | null | undefined
    let applied = false
    if (!status && !action && item.status !== 'pending') {
      status = item.status as string
    } else if (!status && !action) {
      if (p_decision !== 'dropped') throw new Error('This action item no longer exists. Drop it to continue.')
      status = 'dropped'
      applied = true
    } else if (!status) {
      status = this.evidence(action!)
      if (status === 'ambiguous') throw new Error('Earlier records of this action item disagree. An administrator has to decide it by hand.')
      applied = status === 'open'
      if (applied) status = p_decision
      Object.assign(action!, { completed: status === 'done', resolution: status, resolved_at: new Date().toISOString() })
      if (applied && status === 'carried')
        this.add('action_items', {
          retro_id: retro.id, content: action!.content, assigned_to_user_id: action!.assigned_to_user_id,
          due_date: action!.due_date, created_by: user, carried_over_from: p_item_id,
        })
    }
    item.status = status
    return structuredClone({ status, applied, conflict: status !== p_decision, config: retro.config })
  }
  private answer(q: Query, rows: Row[]): Result {
    return { data: q.returning ? this.embed(q, rows) : null, error: null }
  }
  private embed(q: Query, rows: Row[]) {
    return structuredClone(rows).map((row) => {
      for (const [table, key] of embedded(q)) row[table] = structuredClone(this.table(table).find((r) => r.id === row[key]) ?? null)
      return row
    })
  }
}

export const createReviewDb = async () => new MemoryReviewDb()
