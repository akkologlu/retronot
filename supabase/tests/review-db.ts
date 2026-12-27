/**
 * review-db-core on a real PostgreSQL: every request is its own transaction, on
 * a pooled connection, as role `authenticated` with the user's claims, which is
 * what PostgREST does. See docs/database-readiness.md, section 11.
 */
import { createRequire } from 'node:module'
import { embedded, ReviewDbBase, type Filter, type Query, type Result, type Row } from '@/test/helpers/review-db-core'

const pg = createRequire(`${process.env.PG_DIR}/package.json`)('pg')
type Client = { query: (q: string, v?: unknown[]) => Promise<{ rows: Row[] }> }
type Pool = Client & { connect: () => Promise<Client & { release: () => void }>; end: () => Promise<void> }
const TABLES = 'action_items, invite_links, retro_presence, retro_votes, retro_cards, retro_groups, retro_participants, retros, team_members, teams, public.users, auth.users'
/** Functions that return rows. */
const ROWS = new Set(['board_cards', 'board_cards_themed', 'board_cards_styled', 'check_retro_access', 'card_reactions'])
const FKS: Record<string, string> = { users: 'assigned_to_user_id', retro_cards: 'card_id' }

export class PgReviewDb extends ReviewDbBase {
  constructor(readonly pool: Pool) { super() }
  sql = async (text: string, values?: unknown[]) => (await this.pool.query(text, values)).rows
  protected async wipe() { await this.sql(`BEGIN; SET LOCAL session_replication_role = replica; ${TABLES.split(', ').map((t) => `DELETE FROM ${t};`).join(' ')}
    DO $$ DECLARE t text; BEGIN
      FOREACH t IN ARRAY ARRAY['team_departures', 'retro_moods', 'retro_mood_results', 'retro_card_reactions', 'retro_card_same', 'retro_words', 'retro_builds', 'retro_poll_answers', 'retro_polls', 'team_notification_mutes'] LOOP
        IF to_regclass('public.' || t) IS NOT NULL THEN EXECUTE 'DELETE FROM public.' || t; END IF;
      END LOOP; END $$; COMMIT`) }
  async seed(table: string, rows: Row[]) {
    for (const row of rows) {
      if (table === 'users') {
        await this.sql('INSERT INTO auth.users VALUES ($1, $2, $3)', [row.id, row.email, { full_name: row.full_name }])
        continue
      }
      const keys = Object.keys(row)
      await this.sql(`INSERT INTO public.${table} (${keys}) VALUES (${keys.map((_, i) => `$${i + 1}`)})`, Object.values(row))
    }
  }
  async rows(table: string) { return (await this.sql(`SELECT to_jsonb(t) AS r FROM public.${table} t ORDER BY 1`)).map((x) => x.r as Row) }
  async patch(table: string, id: string, values: Row) {
    await this.sql(`UPDATE public.${table} SET ${Object.keys(values).map((k, i) => `${k} = $${i + 2}`)} WHERE id = $1`, [id, ...Object.values(values)])
  }
  async remove(table: string, id: string) { await this.sql(`DELETE FROM public.${table} WHERE id = $1`, [id]) }

  protected async execute(q: Query): Promise<Result> {
    const values: unknown[] = []
    const p = (v: unknown) => `$${values.push(v)}`
    const where = (f: Filter): string => {
      if (f.op === 'or') return `(${f.any.map(where).join(' OR ')})`
      const col = `t.${f.column}`
      switch (f.op) {
        case 'eq': return `${col} = ${p(f.value)}`
        case 'neq': return `${col} <> ${p(f.value)}`
        case 'is': return `${col} IS ${f.value === null ? 'NULL' : f.value ? 'TRUE' : 'FALSE'}`
        case 'in': return `${col} = ANY(${p(f.value)})`
      }
    }
    // Like the API: only the columns asked for, so only those have to be readable.
    const row = (alias: string, columns: string) => {
      const plain = columns.replace(/\w+(![\w]+)?\([^)]*\)/g, '').split(',').map((c) => c.trim()).filter(Boolean)
      return !plain.length || plain.includes('*') ? `to_jsonb(${alias})` : `jsonb_build_object(${plain.map((c) => `'${c}', ${alias}.${c}`)})`
    }
    const embed = (table: string) => new RegExp(`\\b${table}(?:![\\w]+)?\\(([^)]*)\\)`).exec(q.columns)?.[1] ?? '*'
    const returned = () => (q.returning ? ` RETURNING ${row('t', q.columns)} AS r` : '')
    const conditions = () => (q.filters.length ? ` WHERE ${q.filters.map(where).join(' AND ')}` : '')
    let text: string
    let countText = ''
    if (q.op === 'rpc' && ROWS.has(q.table)) {
      const from = `FROM public.${q.table}(${Object.entries(q.payload!).map(([k, v]) => `${k} => ${p(v)}`)}) t${conditions()}`
      text = `SELECT to_jsonb(t) AS r ${from}`
    } else if (q.op === 'rpc') text = `SELECT public.${q.table}(${Object.entries(q.payload!).map(([k, v]) => `${k} => ${p(v)}`)}) AS r`
    else if (q.op === 'insert') text = `INSERT INTO public.${q.table} AS t (${Object.keys(q.payload!)}) VALUES (${Object.values(q.payload!).map(p)})${returned()}`
    else if (q.op === 'update') text = `UPDATE public.${q.table} AS t SET ${Object.entries(q.payload!).map(([k, v]) => `${k} = ${p(v)}`)}${conditions()}${returned()}`
    else if (q.op === 'delete') text = `DELETE FROM public.${q.table} AS t${conditions()}${returned()}`
    else {
      const embeds = embedded(q).map(([table]) => {
        const key = q.table === 'action_items' ? FKS[table] : 'user_id'
        return ` || jsonb_build_object('${table}', (SELECT ${row('e', embed(table))} FROM public.${table} e WHERE e.id = t.${key}))`
      }).join('')
      const from = `FROM public.${q.table} t${conditions()}`
      countText = `SELECT count(*)::int AS n ${from}`
      const order = q.order.map((o) => `t.${o.column} ${o.ascending ? 'ASC' : 'DESC'}`).join(', ')
      text = `SELECT ${row('t', q.columns)}${embeds} AS r ${from}${order ? ` ORDER BY ${order}` : ''}${q.limit !== undefined ? ` LIMIT ${q.limit}` : ''}`
    }
    const c = await this.pool.connect()
    try {
      await c.query('BEGIN')
      await c.query('SET LOCAL ROLE authenticated')
      await c.query(`SELECT set_config('request.jwt.claims', $1, true)`, [q.user ? JSON.stringify({ sub: q.user }) : ''])
      const count = q.count ? ((await c.query(countText, values)).rows[0].n as number) : null
      const data = q.head ? null : (await c.query(text, values)).rows.map((x) => x.r)
      await c.query('COMMIT')
      return { data: q.op === 'rpc' && !ROWS.has(q.table) ? data![0] : q.op === 'select' || q.op === 'rpc' || q.returning ? data : null, error: null, count }
    } catch (e) {
      await c.query('ROLLBACK')
      return { data: null, error: { message: (e as Error).message, code: (e as { code: string }).code, hint: (e as { hint?: string }).hint ?? null } }
    } finally {
      c.release()
    }
  }
}
export const createReviewDb = async (database = process.env.PG_DATABASE ?? 'review_062') =>
  new PgReviewDb(new pg.Pool({ host: '127.0.0.1', port: Number(process.env.PG_PORT ?? 55432), user: 'postgres', database, max: 8 }))
