/** Who can become a member of a team (065) and read its invite codes (067), on both histories of the schema.
 * 074 is in the first only; what it adds is in membership.test.ts. */
import fs from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { CUR, MEMBER, MOD, OTHER_TEAM, OUTSIDER, PREV, reset, TEAM } from './fixtures'
import { createReviewDb, type PgReviewDb } from './review-db'

const read = (file: string) => fs.readFileSync(`supabase/${file}`, 'utf8')
const M065 = read('migrations/065_no_joining_without_invitation.sql')
const UNDO = read('operations/rollback_065_team_join.sql') // the rule production had
const M067 = read('migrations/067_invite_codes_stay_private.sql')
const UNDO_067 = read('operations/rollback_067_invite_codes.sql')
const READINESS = read('checks/995_verify_production_readiness.sql')
const DENIED = 'new row violates row-level security policy for table "team_members"'
const NEW_TEAM = '00000000-0000-4000-8000-000000000099'

describe.each(['review_062', 'baseline_062'])('joining a team on %s', (name) => {
  const has074 = name === 'review_062'
  let db: PgReviewDb
  beforeAll(async () => { db = await createReviewDb(name) })
  afterAll(() => db.pool.end())
  beforeEach(async () => {
    await reset(db)
  })

  /** Runs in a transaction that is rolled back. `as` answers with the error message, or null. */
  async function scenario(fn: (t: { sql: (text: string) => Promise<Record<string, unknown>[]>; as: (user: string, text: string) => Promise<string | null>; members: (team: string) => Promise<unknown[]> }) => Promise<void>) {
    const c = await db.pool.connect()
    const sql = async (text: string) => (await c.query(text)).rows
    const as = async (user: string, text: string) => {
      await c.query('SAVEPOINT s')
      try {
        await c.query(`SELECT set_config('request.jwt.claims', '${JSON.stringify({ sub: user })}', true)`)
        await c.query('SET LOCAL ROLE authenticated')
        await c.query(text)
        await c.query('RESET ROLE')
        return null
      } catch (e) {
        await c.query('ROLLBACK TO SAVEPOINT s')
        return (e as Error).message
      }
    }
    const members = async (team: string) =>
      (await sql(`SELECT user_id FROM team_members WHERE team_id = '${team}' ORDER BY user_id`)).map((r) => r.user_id)
    try {
      await c.query('BEGIN')
      await fn({ sql, as, members })
    } finally {
      await c.query('ROLLBACK')
      c.release()
    }
  }
  const join = (user: string, team = TEAM, role = 'member') =>
    `INSERT INTO team_members (team_id, user_id, role) VALUES ('${team}', '${user}', '${role}')`
  const invite = (token: string, expires: string) =>
    `INSERT INTO invite_links (team_id, token, created_by, expires_at) VALUES ('${TEAM}', '${token}', '${MOD}', ${expires})`
  const joinCheck = async (sql: (text: string) => Promise<Record<string, unknown>[]>, check = 'POL-08') =>
    (await sql(READINESS)).find((r) => r.check_id === check)?.status

  it('065 closes the way in that production had, and only that', () => scenario(async ({ sql, as, members }) => {
    await sql(UNDO)
    const before = await members(TEAM)
    expect(before).not.toContain(OUTSIDER)
    expect(await joinCheck(sql)).toBe('FAIL')
    await sql('SAVEPOINT hole')
    expect(await as(OUTSIDER, join(OUTSIDER))).toBeNull() // the defect
    await sql('ROLLBACK TO SAVEPOINT hole')

    await sql(M065)
    await sql(M065) // safe to repeat
    expect(await as(OUTSIDER, join(OUTSIDER))).toBe(DENIED)
    expect(await as(OUTSIDER, join(OUTSIDER, TEAM, 'owner'))).toBe(DENIED)
    expect(await members(TEAM)).toEqual(before)
    expect(await joinCheck(sql)).toBe('PASS')
  }))

  it('995 notices such a rule under any name', () => scenario(async ({ sql }) => {
    expect(await joinCheck(sql)).toBe('PASS')
    await sql(`CREATE POLICY "anything" ON team_members FOR ALL USING (user_id = auth.uid())`)
    expect(await joinCheck(sql)).toBe('FAIL')
  }))

  it('creating a team makes the creator its first member', () => scenario(async ({ as, members }) => {
    expect(await as(OUTSIDER, `INSERT INTO teams (id, name, owner_id) VALUES ('${NEW_TEAM}', 'New', '${OUTSIDER}') RETURNING *`)).toBeNull()
    expect(await as(OUTSIDER, join(OUTSIDER, NEW_TEAM, 'owner'))).toBeNull()
    expect(await members(NEW_TEAM)).toEqual([OUTSIDER])
    expect(await as(MEMBER, join(MEMBER, NEW_TEAM))).toBe(DENIED)
  }))

  it('an invite link lets people in, an expired or unknown one does not', () => scenario(async ({ sql, as, members }) => {
    await sql(invite('good', "now() + interval '1 day'"))
    await sql(invite('old', "now() - interval '1 day'"))
    for (const token of ['old', 'unknown'])
      expect(await as(OUTSIDER, `SELECT join_team_via_invite('${token}')`)).toBe('Invalid or expired invite token')
    expect(await members(TEAM)).not.toContain(OUTSIDER)
    expect(await as(OUTSIDER, `SELECT join_team_via_invite('good')`)).toBeNull()
    expect(await as(OUTSIDER, `SELECT join_team_via_invite('good')`)).toBeNull() // opened twice
    expect(await members(TEAM)).toContain(OUTSIDER)
    expect(await members(OTHER_TEAM)).not.toContain(MEMBER)
  }))

  it('an invite code shows the team name, also before signing in; other codes show nothing', () => scenario(async ({ sql }) => {
    await sql(invite('good', "now() + interval '1 day'"))
    await sql(invite('endless', 'NULL'))
    await sql(invite('old', "now() - interval '1 day'"))
    const [{ name: team }] = await sql(`SELECT name FROM teams WHERE id = '${TEAM}'`)
    for (const role of ['anon', 'authenticated']) {
      await sql(`SET LOCAL ROLE ${role}`)
      const shown = await sql(`SELECT code, invite_team_name(code) AS team FROM unnest(ARRAY['good', 'endless', 'old', 'unknown', '', '%', NULL]) AS code`)
      expect(shown.map((r) => r.team)).toEqual([team, has074 ? null : team, null, null, null, null, null])
      await sql('RESET ROLE')
    }
  }))

  it('067: codes can be listed by members only, and the links keep working', () => scenario(async ({ sql, as, members }) => {
    await sql(invite('good', "now() + interval '1 day'"))
    const codes = async (user: string | null) => {
      await sql(`SELECT set_config('request.jwt.claims', '${user ? JSON.stringify({ sub: user }) : ''}', true)`)
      await sql(`SET LOCAL ROLE ${user ? 'authenticated' : 'anon'}`)
      const rows = await sql('SELECT token FROM invite_links')
      await sql('RESET ROLE')
      return rows.map((r) => r.token)
    }
    await sql(UNDO_067)
    expect(await joinCheck(sql, 'POL-09')).toBe('FAIL')
    expect([await codes(OUTSIDER), await codes(null)]).toEqual([['good'], ['good']]) // the defect

    await sql(M067)
    await sql(M067) // safe to repeat
    expect(await joinCheck(sql, 'POL-09')).toBe('PASS')
    expect([await codes(OUTSIDER), await codes(null), await codes(MEMBER)]).toEqual([[], [], ['good']])
    expect(await as(MEMBER, `${invite('b'.repeat(64), "now() + interval '1 day'").replace(MOD, MEMBER)} RETURNING *`)).toBeNull() // as createInviteLink
    expect(await as(OUTSIDER, `SELECT join_team_via_invite('good')`)).toBeNull()
    expect(await members(TEAM)).toContain(OUTSIDER)
  }))

  it('a retro link lets people in, and they can leave and come back', () => scenario(async ({ as, members }) => {
    if (has074) {
      expect(await as(OUTSIDER, `SELECT join_team_via_retro('${PREV}')`)).toMatch(/does not add you/) // finished
      expect(await members(TEAM)).not.toContain(OUTSIDER)
    }
    expect(await as(OUTSIDER, `SELECT join_team_via_retro('${CUR}')`)).toBeNull()
    expect(await members(TEAM)).toContain(OUTSIDER)
    expect(await as(OUTSIDER, `DELETE FROM team_members WHERE team_id = '${TEAM}' AND user_id = '${OUTSIDER}'`)).toBeNull()
    expect(await members(TEAM)).not.toContain(OUTSIDER)
    expect(await as(OUTSIDER, join(OUTSIDER))).toBe(DENIED)
    expect(await as(OUTSIDER, `SELECT join_team_via_retro('${CUR}')`)).toBeNull()
    expect(await members(TEAM)).toContain(OUTSIDER)
  }))
})
