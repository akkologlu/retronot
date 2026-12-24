/**
 * A small PostgREST-like query builder for tests that run the real server
 * actions and pages. It records each request as a plain `Query` and hands it
 * to an executor, so the same scenarios can run on the in-memory tables of
 * review-db.ts or on a real PostgreSQL (kept outside the repository).
 *
 * Every request passes the test's hooks first: that is how a test places a
 * change, a failure or a second request exactly between two requests.
 */
export type Row = Record<string, unknown>
export type Filter =
  | { op: 'eq' | 'neq' | 'is' | 'in'; column: string; value: unknown }
  | { op: 'or'; any: Filter[] }
export type Query = {
  table: string
  op: 'select' | 'insert' | 'update' | 'delete' | 'rpc'
  columns: string
  filters: Filter[]
  order: { column: string; ascending: boolean }[]
  limit?: number
  payload?: Row
  returning: boolean
  count: boolean
  head: boolean
  expect?: 'single' | 'maybeSingle'
  user: string
}
export type Result = { data: unknown; error: { message: string; code?: string; hint?: string | null } | null; count?: number | null }
export type Match = { op: Query['op'] | 'write'; table?: string }

export interface ReviewDb {
  /** The signed-in user, read when an action creates its client. */
  user: string
  client(): unknown
  /** Direct access, past the hooks and past row level security. */
  seed(table: string, rows: Row[]): Promise<void>
  rows(table: string): Promise<Row[]>
  patch(table: string, id: string, values: Row): Promise<void>
  remove(table: string, id: string): Promise<void>
  clear(): Promise<void>
  /** Holds the answers of matching requests until `count` of them ran (or 1 s passed). */
  gate(match: Match, count: number): void
  /** Runs once, right before the next matching request executes. */
  before(match: Match, fn: () => Promise<void>): void
  /** The next matching request fails without changing anything. */
  failNext(match: Match, message: string): void
}

const matches = (m: Match, q: Query) =>
  (m.op === 'write' ? q.op !== 'select' : m.op === q.op) && (m.table === undefined || m.table === q.table)

/** PostgREST `or` syntax, as far as the application uses it: "a.is.null,b.eq.x". */
const parseOr = (text: string): Filter[] =>
  text.split(',').map((part) => {
    const [column, op, value] = part.split('.')
    if (op !== 'is' && op !== 'eq') throw new Error(`or(${op}) is not supported by the test database`)
    return { op, column, value: value === 'null' ? null : value }
  })

export abstract class ReviewDbBase implements ReviewDb {
  user = ''
  /** Like max-rows of the API: longer lists are cut off without an error. */
  maxRows = Infinity
  private gates: { match: Match; count: number; waiting: (() => void)[]; open: boolean }[] = []
  private befores: { match: Match; fn: () => Promise<void> }[] = []
  private failures: { match: Match; message: string }[] = []

  protected abstract execute(query: Query): Promise<Result>
  protected abstract wipe(): Promise<void>
  abstract seed(table: string, rows: Row[]): Promise<void>
  abstract rows(table: string): Promise<Row[]>
  abstract patch(table: string, id: string, values: Row): Promise<void>
  abstract remove(table: string, id: string): Promise<void>

  async clear() {
    this.gates = []
    this.befores = []
    this.failures = []
    this.maxRows = Infinity
    await this.wipe()
  }
  gate(match: Match, count: number) {
    this.gates.push({ match, count, waiting: [], open: false })
  }
  before(match: Match, fn: () => Promise<void>) {
    this.befores.push({ match, fn })
  }
  failNext(match: Match, message: string) {
    this.failures.push({ match, message })
  }

  private async run(query: Query): Promise<Result> {
    const before = this.befores.findIndex((b) => matches(b.match, query))
    if (before !== -1) await this.befores.splice(before, 1)[0].fn()
    const failure = this.failures.findIndex((f) => matches(f.match, query))
    if (failure !== -1) return { data: null, error: { message: this.failures.splice(failure, 1)[0].message } }

    const result = await this.execute(query)
    if (query.op === 'select' && Array.isArray(result.data)) result.data = result.data.slice(0, this.maxRows)
    const gate = this.gates.find((g) => !g.open && matches(g.match, query))
    if (gate) {
      await new Promise<void>((resolve) => {
        const release = () => {
          gate.open = true
          gate.waiting.splice(0).forEach((r) => r())
        }
        gate.waiting.push(resolve)
        if (gate.waiting.length >= gate.count) release()
        else setTimeout(release, 1000)
      })
    }
    if (result.error || !query.expect) return result
    const rows = result.data as Row[]
    if (rows.length === 1) return { ...result, data: rows[0] }
    if (rows.length === 0 && query.expect === 'maybeSingle') return { ...result, data: null }
    return { data: null, error: { message: 'Cannot coerce the result to a single JSON object', code: 'PGRST116' } }
  }

  client() {
    const user = this.user
    const start = (table: string, op: Query['op'], payload?: Row) => {
      const query: Query = {
        table, op, payload, columns: '*', filters: [], order: [], returning: false, count: false, head: false, user,
      }
      const filter = (op: 'eq' | 'neq' | 'is' | 'in', column: string, value: unknown) => {
        query.filters.push({ op, column, value })
        return chain
      }
      const chain = {
        select(columns = '*', options: { count?: string; head?: boolean } = {}) {
          query.columns = columns
          query.count = !!options.count
          query.head = !!options.head
          if (query.op !== 'select') query.returning = true
          return chain
        },
        eq: (column: string, value: unknown) => filter('eq', column, value),
        neq: (column: string, value: unknown) => filter('neq', column, value),
        is: (column: string, value: unknown) => filter('is', column, value),
        in: (column: string, value: unknown[]) => filter('in', column, value),
        or(text: string) {
          query.filters.push({ op: 'or', any: parseOr(text) })
          return chain
        },
        order(column: string, { ascending = true }: { ascending?: boolean } = {}) {
          query.order.push({ column, ascending })
          return chain
        },
        limit(n: number) {
          query.limit = n
          return chain
        },
        single: () => ((query.expect = 'single'), chain),
        maybeSingle: () => ((query.expect = 'maybeSingle'), chain),
        then: <A, B>(ok?: (value: Result) => A, fail?: (reason: unknown) => B) => this.run(query).then(ok, fail),
      }
      return chain
    }
    return {
      auth: { getUser: async () => ({ data: { user: user ? { id: user } : null } }) },
      from: (table: string) => ({
        select: (columns?: string, options?: { count?: string; head?: boolean }) =>
          start(table, 'select').select(columns, options),
        insert: (payload: Row) => start(table, 'insert', payload),
        update: (payload: Row) => start(table, 'update', payload),
        delete: () => start(table, 'delete'),
      }),
      rpc: (name: string, args: Row = {}) => start(name, 'rpc', args),
    }
  }
}

/** The relations the action item code embeds, as [embedded table, foreign key]. */
export const EMBEDS: Record<string, [string, string][]> = {
  action_items: [['users', 'assigned_to_user_id'], ['retro_cards', 'card_id']],
  team_members: [['users', 'user_id']],
}
export const embedded = (query: Query) =>
  (EMBEDS[query.table] ?? []).filter(([table]) => new RegExp(`\\b${table}(![a-z_]+)?\\(`).test(query.columns))
