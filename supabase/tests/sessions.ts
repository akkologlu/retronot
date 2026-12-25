/** Real transactions that stay open, for tests of what happens when two requests meet. */
import type { PgReviewDb } from './review-db'

export type Outcome = { rows: Record<string, unknown>[]; error?: { code: string; message: string; hint?: string } }
type Client = Awaited<ReturnType<PgReviewDb['pool']['connect']>>

/** One connection with one open transaction, as a signed-in person or as the owner of the database. */
export class Session {
  private constructor(private db: PgReviewDb, private c: Client, readonly pid: number) {}
  static async start(db: PgReviewDb, user?: string) {
    const c = await db.pool.connect()
    const s = new Session(db, c, (await c.query('SELECT pg_backend_pid() AS pid')).rows[0].pid as number)
    await c.query(user ? 'BEGIN; SET LOCAL ROLE authenticated' : 'BEGIN')
    if (user) await c.query(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: user })])
    return s
  }
  run = (sql: string): Promise<Outcome> =>
    this.c.query(sql).then(({ rows }) => ({ rows }), (e) => ({ rows: [], error: { code: e.code, message: e.message, hint: e.hint } }))
  async end(how: 'COMMIT' | 'ROLLBACK' = 'ROLLBACK') {
    await this.run(how)
    this.c.release()
  }
  /** Until the server says that this session waits for a lock. Nothing here depends on how fast the machine is. */
  async waits() {
    for (let i = 0; i < 200; i++) {
      if ((await this.db.sql(`SELECT 1 AS x FROM pg_stat_activity WHERE pid = ${this.pid} AND wait_event_type = 'Lock'`)).length) return
      await new Promise((r) => setTimeout(r, 20))
    }
    throw new Error('it does not wait')
  }
}
/** The first request holds its transaction open until the second one waits for it. Returns what became of both. */
export async function meet(db: PgReviewDb, first: [user: string | undefined, sql: string], second: [user: string | undefined, sql: string]) {
  const a = await Session.start(db, first[0])
  const one = await a.run(first[1])
  const b = await Session.start(db, second[0])
  const running = b.run(second[1])
  await b.waits().finally(() => a.end(one.error ? 'ROLLBACK' : 'COMMIT'))
  const two = await running
  await b.end(two.error ? 'ROLLBACK' : 'COMMIT')
  return [one, two]
}
