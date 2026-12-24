/**
 * Who may do what, one request for each line, as different people and directly against the
 * database. Synthetic people and rows; every request is rolled back. 'yes' lines show that a
 * refusal in the others is not just a mistake in the request.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createReviewDb, type PgReviewDb } from './review-db'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const P = { owner: id(1), creator: id(2), moderator: id(3), participant: id(4), member: id(5), former: id(6), outsider: id(7), foreign: id(8), left: id(9) }
type Actor = keyof typeof P | 'anon' | 'guest' | 'postgres'
const [TEAM, OTHER] = [id(10), id(11)]
const PHASES = { lobby: 20, review: 19, write: 21, group: 22, vote: 23, discuss: 24, summary: 25, arch: 26, archSummary: 27, archReview: 28 }
type R = keyof typeof PHASES
const retro = (r: R) => id(PHASES[r])
/** Per retro: a card of the participant, one of the moderator, a group with both, an action, the rows of the participants. */
const card = (r: R, who: 'participant' | 'moderator' = 'participant') => id(PHASES[r] * 100 + (who === 'participant' ? 1 : 2))
const group = (r: R) => id(PHASES[r] * 100 + 3)
const action = (r: R) => id(PHASES[r] * 100 + 4)
const FOREIGN_RETRO = id(30), FOREIGN_CARD = id(3001)
const GUEST = id(90), NEW = id(99), TPL = id(95), TPL_MEMBER = id(96)
const FORMER_CARD = id(6001), FORMER_OLD_CARD = id(6002)

let db: PgReviewDb
let kept: { before: unknown; after: unknown }
type Client = Awaited<ReturnType<PgReviewDb['pool']['connect']>>
let c: Client

const one = async (sql: string) => (await c.query(sql)).rows
async function seed() {
  await one('SET LOCAL session_replication_role = replica')
  for (const t of ['action_items', 'retro_presence', 'retro_votes', 'retro_cards', 'retro_groups', 'retro_participants', 'retros', 'retro_templates', 'invite_links', 'team_departures', 'team_members', 'teams', 'users', 'auth.users']) await one(`DELETE FROM ${t}`)
  await one('SET LOCAL session_replication_role = origin')
  for (const [name, u] of Object.entries(P)) await one(`INSERT INTO auth.users VALUES ('${u}', '${name}@example.test', '{"full_name":"${name}"}')`)
  await one(`INSERT INTO teams (id, name, owner_id) VALUES ('${TEAM}', 'Team', '${P.owner}'), ('${OTHER}', 'Other', '${P.foreign}')`)
  for (const u of ['owner', 'creator', 'moderator', 'participant', 'member', 'former', 'left'] as const)
    await one(`INSERT INTO team_members VALUES ('${TEAM}', '${P[u]}', '${u === 'owner' ? 'owner' : 'member'}')`)
  await one(`INSERT INTO team_members VALUES ('${OTHER}', '${P.foreign}', 'owner')`)
  for (const r of Object.keys(PHASES) as R[]) {
    const phase = r === 'arch' ? 'group' : r === 'archSummary' ? 'summary' : r === 'archReview' ? 'review' : r
    const config = r === 'archReview'
      ? { voteLimit: 5, previousActionReview: { retroName: 'summary', items: [{ id: action('summary'), content: 'todo', assignedToName: null, cardContent: null, status: 'pending' }] } }
      : { voteLimit: 5 }
    await one(`INSERT INTO retros (id, team_id, name, template_type, phase, created_by, moderator_id, config, phase_started_at, archived_at)
      VALUES ('${retro(r)}', '${TEAM}', '${r}', 'x', '${phase}', '${P.creator}', '${P.moderator}', '${JSON.stringify(config)}', now() - interval '1 hour', ${r.startsWith('arch') ? 'now()' : 'NULL'})`)
    for (const u of ['creator', 'moderator', 'participant', 'former'] as const)
      await one(`INSERT INTO retro_participants (id, retro_id, user_id) VALUES ('${id(PHASES[r] * 100 + 10 + Object.keys(P).indexOf(u))}', '${retro(r)}', '${P[u]}')`)
    await one(`INSERT INTO retro_groups (id, retro_id, name) VALUES ('${group(r)}', '${retro(r)}', 'G')`)
    for (const u of ['participant', 'moderator'] as const)
      await one(`INSERT INTO retro_cards (id, retro_id, content, column_name, author_id, group_id) VALUES ('${card(r, u)}', '${retro(r)}', 'text of ${u}', 'a', '${P[u]}', '${group(r)}')`)
    await one(`INSERT INTO retro_votes (retro_id, card_id, participant_id) VALUES ('${retro(r)}', '${card(r)}', '${id(PHASES[r] * 100 + 10 + 3)}')`)
    await one(`INSERT INTO action_items (id, retro_id, content, created_by) VALUES ('${action(r)}', '${retro(r)}', 'todo', '${P.moderator}')`)
  }
  await one(`INSERT INTO retros (id, team_id, name, template_type, phase, created_by) VALUES ('${FOREIGN_RETRO}', '${OTHER}', 'Foreign', 'x', 'discuss', '${P.foreign}')`)
  await one(`INSERT INTO retro_cards (id, retro_id, content, column_name, author_id) VALUES ('${FOREIGN_CARD}', '${FOREIGN_RETRO}', 'foreign', 'a', '${P.foreign}')`)
  await one(`INSERT INTO retro_templates (id, team_id, name, columns, created_by) VALUES ('${TPL}', '${TEAM}', 'T', '[]', '${P.former}'), ('${TPL_MEMBER}', '${TEAM}', 'T', '[]', '${P.member}')`)
  await one(`INSERT INTO invite_links (team_id, token, created_by, expires_at) VALUES ('${TEAM}', 'valid-code', '${P.owner}', now() + interval '1 day'), ('${TEAM}', 'old-code', '${P.owner}', now() - interval '1 day')`)
  // The former member took part in the finished retro: a card, an older one that names the entry too, and two votes.
  const fp = id(PHASES.summary * 100 + 10 + 5)
  await one(`INSERT INTO retro_cards (id, retro_id, content, column_name, author_id, participant_id) VALUES
    ('${FORMER_CARD}', '${retro('summary')}', 'by former', 'a', '${P.former}', NULL), ('${FORMER_OLD_CARD}', '${retro('summary')}', 'by former, old', 'a', '${P.former}', '${fp}')`)
  await one(`INSERT INTO retro_votes (retro_id, card_id, participant_id) VALUES ('${retro('summary')}', '${card('summary')}', '${fp}'), ('${retro('summary')}', '${FORMER_CARD}', '${fp}')`)
  const rows = () => Promise.all(['retros', 'retro_cards', 'retro_votes', 'retro_groups', 'retro_participants', 'action_items'].map((t) => one(`SELECT * FROM ${t} ORDER BY id`)))
  const before = await rows()
  await become('owner')
  await one(`DELETE FROM team_members WHERE user_id = '${P.former}'`) // removed
  await become('left')
  await one(`DELETE FROM team_members WHERE user_id = '${P.left}'`) // left
  await one('RESET ROLE')
  kept = { before, after: await rows() }
}

async function become(actor: Actor) {
  await one('RESET ROLE')
  if (actor === 'postgres') return // looks at what a request left behind
  const user = actor === 'anon' || actor === 'guest' ? '' : JSON.stringify({ sub: P[actor as keyof typeof P] })
  await one(`SELECT set_config('request.jwt.claims', '${user}', true), set_config('request.headers', '${actor === 'guest' ? JSON.stringify({ 'x-guest-id': GUEST }) : '{}'}', true)`)
  await one(`SET LOCAL ROLE ${user ? 'authenticated' : 'anon'}`)
}
/** 'yes': the last request was accepted and touched or returned a row. Earlier ones are preparation and may be refused. */
async function attempt(steps: [Actor, string][]): Promise<{ now: 'yes' | 'no'; why: string }> {
  await one('SAVEPOINT s')
  let now: 'yes' | 'no' = 'no', why = ''
  for (const [actor, sql] of steps) {
    await become(actor)
    await one('SAVEPOINT t')
    try {
      const r = (await c.query(sql)) as unknown as { rowCount: number }
      now = r.rowCount > 0 ? 'yes' : 'no'
      why = now === 'yes' ? '' : 'no row'
    } catch (e) {
      await one('ROLLBACK TO SAVEPOINT t')
      now = 'no'
      why = (e as Error).message
    }
  }
  await one('ROLLBACK TO SAVEPOINT s')
  await one('RESET ROLE')
  return { now, why }
}

type Want = 'yes' | 'no'
type Line = [key: string, want: Want, text: string, steps: [Actor, string][]]
const as = (a: Actor, sql: string): [Actor, string][] => [[a, sql]]
const read = (t: string, where = 'true', cols = 'id') => `SELECT ${cols} FROM ${t} WHERE ${where}`
const joinTeam = (u: string, team = TEAM) => `INSERT INTO team_members (team_id, user_id, role) VALUES ('${team}', '${u}', 'member')`
const joinRetro = (r: R, u: string | null, guest = 'NULL') => `INSERT INTO retro_participants (retro_id, user_id, guest_id) VALUES ('${retro(r)}', ${u ? `'${u}'` : 'NULL'}, ${guest})`
const newRetro = (cols: Record<string, string>) => {
  const v: Record<string, string> = { id: `'${NEW}'`, team_id: `'${TEAM}'`, name: `'N'`, template_type: `'x'`, phase: `'lobby'`, ...cols }
  return `INSERT INTO retros (${Object.keys(v)}) VALUES (${Object.values(v)})`
}
const invite = (by: string, token = `'${'a'.repeat(64)}'`, expires = `now() + interval '24 hours'`) =>
  `INSERT INTO invite_links (team_id, token, created_by, expires_at) VALUES ('${TEAM}', ${token}, '${by}', ${expires})`
const newAction = (r: R, more: Record<string, string> = {}, by = P.moderator) => {
  const v: Record<string, string> = { retro_id: `'${retro(r)}'`, content: `'x'`, created_by: `'${by}'`, ...more }
  return `INSERT INTO action_items (${Object.keys(v)}) VALUES (${Object.values(v)})`
}
const setAction = (r: R, set: string) => `UPDATE action_items SET ${set} WHERE id = '${action(r)}'`
const entry = (r: R, who: keyof typeof P) => id(PHASES[r] * 100 + 10 + Object.keys(P).indexOf(who))
const isMember = (who: keyof typeof P): [Actor, string] => [who, `SELECT 1 FROM team_members WHERE team_id = '${TEAM}' AND user_id = '${P[who]}'`]

const LINES: Line[] = [
  // ---- A. outside the team
  ...(['anon', 'outsider', 'former', 'left'] as const).flatMap((a): Line[] => [
    ...['teams', 'retros', 'retro_groups', 'retro_votes', 'action_items', 'invite_links', 'retro_templates'].map((t): Line => [`A-read-${t}-${a}`, 'no', `${a} reads ${t} of the team`, as(a, read(t, t === 'teams' ? `id = '${TEAM}'` : t === 'retros' || t === 'invite_links' || t === 'retro_templates' ? `team_id = '${TEAM}'` : `retro_id = '${retro('summary')}'`))]),
    [`A-read-members-${a}`, 'no', `${a} reads the member list`, as(a, read('team_members', `team_id = '${TEAM}'`, 'user_id'))],
    [`A-read-participants-${a}`, 'no', `${a} reads who took part`, as(a, read('retro_participants', `retro_id = '${retro('summary')}'`))],
    [`A-read-cards-${a}`, 'no', `${a} reads cards through board_cards()`, as(a, `SELECT * FROM board_cards('${retro('summary')}')`)],
    [`A-read-users-${a}`, 'no', `${a} reads name and e-mail of a member`, as(a, read('users', `id = '${P.member}'`, 'email'))],
  ]),
  ['A-access-anon', 'no', 'a signed-out visitor learns team and retro name from a retro id', as('anon', `SELECT * FROM check_retro_access('${retro('summary')}')`)],
  ['A-access-outsider', 'yes', 'an outsider learns the team of a running retro (the join card shows it)', as('outsider', `SELECT * FROM check_retro_access('${retro('discuss')}')`)],
  ['A-invite-name-anon', 'yes', 'a signed-out visitor sees the team name behind a valid invitation', as('anon', `SELECT 1 WHERE invite_team_name('valid-code') IS NOT NULL`)],
  ['A-former-action', 'no', 'a former member completes an action', as('former', setAction('summary', 'completed = true'))],
  ['A-former-card', 'no', 'a former member deletes their card in a finished retro', as('former', `DELETE FROM retro_cards WHERE id = '${FORMER_CARD}'`)],
  ['A-former-delete-actions', 'no', 'a moderator who was removed deletes whatever actions they can reach', [['owner', `DELETE FROM team_members WHERE user_id = '${P.moderator}' AND team_id = '${TEAM}'`], ['moderator', 'DELETE FROM action_items']]],
  // Without a condition the rules for reading are not asked, only those for changing.
  ['A-former-cards-all', 'no', '... or all of their cards', as('former', 'DELETE FROM retro_cards')],
  ['A-former-text-all', 'no', '... or rewrites them', as('former', `UPDATE retro_cards SET content = 'other'`)],
  ['A-former-reveal-all', 'no', '... or puts their name on them', as('former', 'UPDATE retro_cards SET author_revealed = true')],
  ['A-former-vote', 'no', 'a former member votes with the entry that was kept', as('former', `INSERT INTO retro_votes (retro_id, card_id, participant_id) VALUES ('${retro('vote')}', '${card('vote')}', '${entry('vote', 'former')}')`)],
  ['A-participant-vote', 'yes', '(a participant can)', as('participant', `INSERT INTO retro_votes (retro_id, card_id, participant_id) VALUES ('${retro('vote')}', '${card('vote')}', '${entry('vote', 'participant')}')`)],
  ['A-former-votes-all', 'no', 'a former member takes back all their votes', as('former', 'DELETE FROM retro_votes')],
  ['A-former-write', 'no', 'a former member adds a card', as('former', `INSERT INTO retro_cards (retro_id, content, column_name, author_id) VALUES ('${retro('write')}', 'x', 'a', '${P.former}')`)],
  ['A-former-group', 'no', 'a former member adds a group', as('former', `INSERT INTO retro_groups (retro_id, name) VALUES ('${retro('group')}', 'x')`)],
  ['A-former-dissolve', 'no', 'a former member dissolves a group', as('former', `SELECT dissolve_group_if_empty('${group('group')}')`)],
  ['A-former-claim', 'no', 'a former member takes over as moderator', as('former', `SELECT claim_moderator('${retro('group')}')`)],
  ['A-former-handed', 'no', 'the moderator role is handed to a former member', as('moderator', `SELECT transfer_moderator('${retro('group')}', '${P.former}')`)],
  ['A-handed', 'yes', '(to a participant it is)', as('moderator', `SELECT transfer_moderator('${retro('group')}', '${P.participant}')`)],
  ['A-former-present', 'no', 'a former member counts as present', [['former', `SELECT touch_participant('${retro('group')}')`], ['postgres', `SELECT 1 FROM retro_presence WHERE user_id = '${P.former}'`]]],
  ['A-former-channel', 'no', 'a former member may join the live channel', as('former', 'SELECT * FROM my_retro_ids()')],
  ['A-former-access', 'no', 'a former member learns about a running retro from its link', as('former', `SELECT * FROM check_retro_access('${retro('discuss')}')`)],
  ['A-access-done', 'no', 'an outsider learns about a finished retro from its link', as('outsider', `SELECT * FROM check_retro_access('${retro('summary')}')`)],
  ['A-internal-1', 'no', 'anybody asks who takes part where', as('member', `SELECT takes_part_in_retro('${retro('group')}', '${P.member}')`)],
  ['A-internal-2', 'no', 'anybody asks whom a link admits', as('member', `SELECT retro_link_admits('${retro('group')}', '${P.former}')`)],
  ['A-internal-3', 'no', 'anybody asks whom an invitation admits', as('member', `SELECT invite_admits('valid-code', '${P.former}')`)],
  ['A-departures', 'no', 'the owner reads who left', as('owner', 'SELECT * FROM team_departures')],
  ['A-departures-anon', 'no', 'somebody who was removed deletes the record', as('former', 'DELETE FROM team_departures')],
  ['A-former-actions-all', 'no', 'a former member completes any action they can reach', as('former', 'UPDATE action_items SET completed = true')],
  ['A-former-groups-all', 'no', '... or renames groups', as('former', `UPDATE retro_groups SET name = 'x'`)],
  ['A-former-ungroup-all', 'no', '... or dissolves them', as('former', 'DELETE FROM retro_groups')],
  // The moderator is removed: their name stays on the retro, the role does not.
  ...([
    ['phase', 'moves the phase', `UPDATE retros SET phase = 'group' WHERE id = '${retro('write')}'`],
    ['all', 'changes any retro', `UPDATE retros SET name = 'x'`],
    ['add', 'adds an action', newAction('discuss')],
    ['delete', 'deletes an action', `DELETE FROM action_items WHERE id = '${action('discuss')}'`],
    ['handover', 'hands the role on', `SELECT transfer_moderator('${retro('group')}', '${P.participant}')`],
    ['claim', 'takes the role again', `SELECT claim_moderator('${retro('group')}')`],
    ['read', 'reads the board', `SELECT * FROM board_cards('${retro('discuss')}')`],
  ] as const).flatMap(([key, text, sql]): Line[] => [
    [`A-gone-moderator-${key}`, 'no', `a moderator who was removed ${text}`, [['owner', `DELETE FROM team_members WHERE user_id = '${P.moderator}' AND team_id = '${TEAM}'`], ['moderator', sql]]],
    ...(key === 'claim' || key === 'all' ? [] : [[`A-moderator-${key}`, 'yes', `(before that, the moderator ${text})`, as('moderator', sql)] as Line]),
  ]),
  ['A-former-template', 'no', 'a former member deletes their template', as('former', `DELETE FROM retro_templates WHERE id = '${TPL}'`)],
  ['A-former-template-change', 'no', '... or changes it', as('former', `UPDATE retro_templates SET name = 'x'`)],
  ['A-former-template-all', 'no', '... or deletes whatever they can reach', as('former', 'DELETE FROM retro_templates')],
  ['A-former-retro', 'no', 'a former member creates a retro in the team', as('former', newRetro({ created_by: `'${P.former}'` }))],

  // ---- B. team administration
  ['B-rename-owner', 'yes', 'the owner renames the team', as('owner', `UPDATE teams SET name = 'N' WHERE id = '${TEAM}'`)],
  ['B-rename-member', 'no', 'a member renames the team', as('member', `UPDATE teams SET name = 'N' WHERE id = '${TEAM}'`)],
  ['B-remove-owner', 'yes', 'the owner removes a member', as('owner', `DELETE FROM team_members WHERE team_id = '${TEAM}' AND user_id = '${P.member}'`)],
  ['B-remove-member', 'no', 'a member removes another member', as('member', `DELETE FROM team_members WHERE team_id = '${TEAM}' AND user_id = '${P.participant}'`)],
  ['B-leave-member', 'yes', 'a member leaves', as('member', `DELETE FROM team_members WHERE team_id = '${TEAM}' AND user_id = '${P.member}'`)],
  ['B-leave-owner', 'no', 'the owner leaves their own team', as('owner', `DELETE FROM team_members WHERE team_id = '${TEAM}' AND user_id = '${P.owner}'`)],
  ['B-role-member', 'no', 'a member changes their role', as('member', `UPDATE team_members SET role = 'owner' WHERE user_id = '${P.member}'`)],
  ['B-create-team', 'yes', 'anybody creates a team and becomes its first member', [['outsider', `INSERT INTO teams (id, name, owner_id) VALUES ('${NEW}', 'N', '${P.outsider}')`], ['outsider', joinTeam(P.outsider, NEW)]]],
  ['B-add-other', 'no', 'an owner adds somebody who has accepted no invitation', as('foreign', joinTeam(P.member, OTHER))],
  ['B-add-other-email', 'no', '... and then reads their e-mail address', [['foreign', joinTeam(P.member, OTHER)], ['foreign', read('users', `id = '${P.member}'`, 'email')]]],

  // ---- C. invitations and joining
  ['C-invite-owner', 'yes', 'the owner creates an invitation', as('owner', invite(P.owner))],
  ['C-invite-member', 'yes', 'a member creates an invitation', as('member', invite(P.member))],
  ['C-list-member', 'yes', 'a member lists the codes others created', as('member', read('invite_links', `team_id = '${TEAM}'`))],
  ['C-invite-outsider', 'no', 'an outsider creates an invitation', as('outsider', invite(P.outsider))],
  ['C-invite-forged', 'no', 'a member creates an invitation in the name of the owner', as('member', invite(P.owner))],
  ['C-invite-endless', 'no', 'an invitation without an end', as('owner', invite(P.owner, undefined, 'NULL'))],
  ['C-invite-years', 'no', 'an invitation for ten years', as('owner', invite(P.owner, undefined, `now() + interval '10 years'`))],
  ['C-invite-short', 'no', 'an invitation with a code that can be guessed', as('owner', invite(P.owner, `'1'`))],
  ['C-join-valid', 'yes', 'an outsider joins with a valid code', [['outsider', `SELECT join_team_via_invite('valid-code')`], isMember('outsider')]],
  ['C-join-old', 'no', 'an outsider joins with an expired code', [['outsider', `SELECT join_team_via_invite('old-code')`], isMember('outsider')]],
  ['C-join-retro-live', 'yes', 'an outsider joins the team with the link of a running retro', [['outsider', `SELECT join_team_via_retro('${retro('discuss')}')`], isMember('outsider')]],
  ['C-join-retro-done', 'no', 'the same with the link of a finished retro', [['outsider', `SELECT join_team_via_retro('${retro('summary')}')`], isMember('outsider')]],
  ['C-join-retro-arch', 'no', 'the same with the link of an archived retro', [['outsider', `SELECT join_team_via_retro('${retro('archSummary')}')`], isMember('outsider')]],
  ['C-back-retro', 'no', 'somebody who was removed comes back with the link of a finished retro', [['former', `SELECT join_team_via_retro('${retro('summary')}')`], isMember('former')]],
  ['C-back-email', 'no', '... and reads the e-mail addresses again', [['former', `SELECT join_team_via_retro('${retro('summary')}')`], ['former', read('users', `id = '${P.member}'`, 'email')]]],
  ['C-back-code', 'no', 'somebody who was removed comes back with a code from before the removal', [['former', `SELECT join_team_via_invite('valid-code')`], isMember('former')]],

  ['C-back-live', 'no', 'somebody who was removed comes back with the link of a running retro', [['former', `SELECT join_team_via_retro('${retro('discuss')}')`], isMember('former')]],
  ['C-left-live', 'yes', 'somebody who left comes back with the link of a running retro', [['left', `SELECT join_team_via_retro('${retro('discuss')}')`], isMember('left')]],
  ['C-left-done', 'no', '... but not of a finished one', [['left', `SELECT join_team_via_retro('${retro('summary')}')`], isMember('left')]],
  ['C-left-code', 'yes', 'somebody who left comes back with an invitation', [['left', `SELECT join_team_via_invite('valid-code')`], isMember('left')]],
  ['C-look', 'no', 'opening a link makes nobody a member', [['outsider', `SELECT * FROM check_retro_access('${retro('discuss')}')`], ['outsider', `SELECT invite_team_name('valid-code')`], isMember('outsider')]],

  // ---- D. retro access and participation
  ['D-join-self', 'yes', 'a member joins a retro of the team', as('member', joinRetro('discuss', P.member))],
  ['D-join-outsider-self', 'no', 'an outsider adds themselves to a retro', as('outsider', joinRetro('discuss', P.outsider))],
  ['D-add-member', 'no', 'a member adds another member to a retro', as('participant', joinRetro('discuss', P.member))],
  ['D-add-outsider', 'no', 'a member adds somebody from outside the team to a retro', as('participant', joinRetro('summary', P.outsider))],
  ['D-add-outsider-cards', 'no', '... who then reads the cards', [['participant', joinRetro('summary', P.outsider)], ['outsider', `SELECT * FROM board_cards('${retro('summary')}')`]]],
  ['D-add-former-actions', 'no', 'a removed member who is added this way reads the actions', [['participant', joinRetro('summary', P.former)], ['former', read('action_items', `retro_id = '${retro('summary')}'`)]]],
  ['D-add-guest', 'yes', 'a member adds a guest entry, as before', as('participant', joinRetro('group', null, `'${GUEST}'`))],
  ['D-guest-group', 'no', '... with which a signed-out visitor creates a group', [['participant', joinRetro('group', null, `'${GUEST}'`)], ['guest', `INSERT INTO retro_groups (retro_id, name) VALUES ('${retro('group')}', 'g')`]]],
  ['D-create-self', 'yes', 'a member creates a retro', as('member', newRetro({ created_by: `'${P.member}'` }))],
  ['D-create-forged', 'no', 'a member creates a retro in the name of somebody else', as('member', newRetro({ created_by: `'${P.owner}'` }))],
  ['D-create-moderator', 'no', 'a member makes somebody else the moderator at creation', as('member', newRetro({ created_by: `'${P.member}'`, moderator_id: `'${P.outsider}'` }))],
  ['D-create-moderator-self', 'yes', '(themselves they can)', as('member', newRetro({ created_by: `'${P.member}'`, moderator_id: `'${P.member}'` }))],
  ['D-create-archived', 'no', 'a member creates a retro that is archived already', as('member', newRetro({ created_by: `'${P.member}'`, archived_at: 'now()' }))],
  ['D-delete-retro', 'no', 'the creator deletes a retro', as('creator', `DELETE FROM retros WHERE id = '${retro('summary')}'`)],
  ['D-phase-participant', 'no', 'a participant moves the phase (068)', as('participant', `UPDATE retros SET phase = 'vote' WHERE id = '${retro('group')}'`)],
  ['D-phase-creator', 'no', 'the creator moves the phase while somebody else moderates (068)', as('creator', `UPDATE retros SET phase = 'vote' WHERE id = '${retro('group')}'`)],
  ['D-phase-moderator', 'yes', 'the moderator moves the phase (068)', as('moderator', `UPDATE retros SET phase = 'vote' WHERE id = '${retro('group')}'`)],
  ['D-archive-creator', 'yes', 'the creator archives (068)', as('creator', `UPDATE retros SET archived_at = now() WHERE id = '${retro('summary')}'`)],
  ['D-archive-owner', 'no', 'the team owner archives a retro of somebody else (068, decided)', as('owner', `UPDATE retros SET archived_at = now() WHERE id = '${retro('summary')}'`)],

  // ---- E. profiles
  ['E-email-teammate', 'yes', 'a teammate reads the e-mail address', as('member', read('users', `id = '${P.owner}'`, 'email'))],
  ['E-name-self', 'yes', 'people change their own name and picture', as('member', `UPDATE users SET full_name = 'N', avatar_url = 'https://example.test/a.png' WHERE id = '${P.member}'`)],
  ['E-name-other', 'no', 'a member changes the name of somebody else', as('member', `UPDATE users SET full_name = 'N' WHERE id = '${P.owner}'`)],
  ['E-email-self', 'no', 'people put the e-mail address of somebody else in their profile', as('member', `UPDATE users SET email = 'owner@example.test' WHERE id = '${P.member}'`)],

  // ---- F. action items
  ['F-add-moderator', 'yes', 'the moderator adds an action while discussing', as('moderator', newAction('discuss', { card_id: `'${card('discuss')}'`, assigned_to_user_id: `'${P.participant}'` }))],
  ['F-add-participant', 'no', 'a participant adds an action', as('participant', newAction('discuss', {}, P.participant))],
  ['F-done-member', 'yes', 'a member completes an action on the team page', as('member', setAction('summary', 'completed = true'))],
  ['F-date-moderator', 'yes', 'the moderator changes the due date', as('moderator', setAction('discuss', `due_date = '2027-01-01'`))],
  ['F-delete-moderator', 'yes', 'the moderator deletes an action while discussing', as('moderator', `DELETE FROM action_items WHERE id = '${action('discuss')}'`)],
  ['F-delete-participant', 'no', 'a participant deletes an action', as('participant', `DELETE FROM action_items WHERE id = '${action('discuss')}'`)],

  ['F-delete-review', 'yes', '... and one that was carried over, while reviewing', as('moderator', `DELETE FROM action_items WHERE id = '${action('review')}'`)],
  ['F-add-forged', 'no', 'the moderator adds one in the name of somebody else', as('moderator', newAction('discuss', {}, P.participant))],
  ['F-add-outsider', 'no', '... for somebody outside the team', as('moderator', newAction('discuss', { assigned_to_user_id: `'${P.outsider}'` }))],
  ['F-add-former', 'no', '... for somebody who left', as('moderator', newAction('discuss', { assigned_to_user_id: `'${P.former}'` }))],
  ['F-add-foreign-card', 'no', '... with a card of another team', as('moderator', newAction('discuss', { card_id: `'${FOREIGN_CARD}'` }))],
  ['F-add-other-card', 'no', '... with a card of another retro', as('moderator', newAction('discuss', { card_id: `'${card('summary')}'` }))],
  ...(['write', 'vote', 'summary', 'archSummary'] as const).map((r): Line => [`F-add-${r}`, 'no', `the moderator adds one in: ${r}`, as('moderator', newAction(r))]),
  ...(['write', 'vote', 'summary', 'archSummary', 'archReview'] as const).map((r): Line => [`F-delete-${r}`, 'no', `the moderator deletes one in: ${r}`, as('moderator', `DELETE FROM action_items WHERE id = '${action(r)}'`)]),
  ...(['member', 'participant', 'moderator', 'owner'] as const).flatMap((a): Line[] => ([
    ['text', `content = 'other'`], ['author', `created_by = '${P[a]}'`], ['assignee', `assigned_to_user_id = '${P.member}'`], ['card', `card_id = '${card('discuss')}'`], ['time', `created_at = '2020-01-01'`],
  ] as const).map(([what, set]): Line => [`F-${what}-${a}`, a === 'moderator' && what === 'author' ? 'yes' : 'no', `${a} changes the ${what} of an action${a === 'moderator' && what === 'author' ? ' to what it is already' : ''}`, as(a, setAction('discuss', set))])),
  ['F-text-with-done', 'no', 'a new text slips through together with completing', as('member', setAction('discuss', `completed = true, content = 'other'`))],
  ['F-date-participant', 'no', 'a participant changes the due date', as('participant', setAction('discuss', `due_date = '2027-01-01'`))],
  ['F-date-done', 'no', 'the moderator changes the due date in a finished retro', as('moderator', setAction('summary', `due_date = '2027-01-01'`))],
  ['F-done-arch', 'no', 'a member completes an action of an archived retro', as('member', setAction('archSummary', 'completed = true'))],
  ['F-review-arch', 'no', 'an archived retro decides about an action', as('moderator', `SELECT resolve_previous_action_item('${retro('archReview')}', '${action('summary')}', 'done')`)],

  // ---- G. finished and archived retros
  ['G-group-live', 'yes', 'a participant renames a group while grouping', as('participant', `UPDATE retro_groups SET name = 'N' WHERE id = '${group('group')}'`)],
  ['G-move-live', 'yes', 'a participant moves a card of somebody else while grouping', as('participant', `UPDATE retro_cards SET column_name = 'b' WHERE id = '${card('group', 'moderator')}'`)],
  ['G-reveal-discuss', 'yes', 'an author reveals themselves while discussing', as('participant', `UPDATE retro_cards SET author_revealed = true WHERE id = '${card('discuss')}'`)],
  ['G-read-arch', 'yes', 'a member reads an archived retro', as('member', `SELECT * FROM board_cards('${retro('archSummary')}')`)],
  ...(['write', 'vote', 'discuss', 'summary', 'arch', 'archSummary'] as const).flatMap((r): Line[] => [
    [`G-group-add-${r}`, 'no', `a participant adds a group in: ${r}`, as('participant', `INSERT INTO retro_groups (retro_id, name) VALUES ('${retro(r)}', 'x')`)],
    [`G-group-name-${r}`, 'no', `a participant renames a group in: ${r}`, as('participant', `UPDATE retro_groups SET name = 'x' WHERE id = '${group(r)}'`)],
    [`G-group-delete-${r}`, 'no', `a participant deletes a group in: ${r}`, as('participant', `DELETE FROM retro_groups WHERE id = '${group(r)}'`)],
    [`G-move-${r}`, 'no', `a participant moves a card in: ${r}`, as('participant', `UPDATE retro_cards SET column_name = 'b' WHERE id = '${card(r, 'moderator')}'`)],
    [`G-ungroup-${r}`, 'no', `a participant takes a card out of its group in: ${r}`, as('participant', `UPDATE retro_cards SET group_id = NULL WHERE id = '${card(r)}'`)],
  ]),
  ...(['write', 'group'] as const).flatMap((r): Line[] => [
    [`G-text-${r}`, 'yes', `an author changes their card in: ${r}`, as('participant', `UPDATE retro_cards SET content = 'x' WHERE id = '${card(r)}'`)],
    [`G-delete-${r}`, 'yes', `an author deletes their card in: ${r}`, as('participant', `DELETE FROM retro_cards WHERE id = '${card(r)}'`)],
  ]),
  ...(['vote', 'discuss', 'summary', 'arch', 'archSummary'] as const).flatMap((r): Line[] => [
    [`G-text-${r}`, 'no', `an author changes their card in: ${r}`, as('participant', `UPDATE retro_cards SET content = 'x' WHERE id = '${card(r)}'`)],
    [`G-delete-${r}`, 'no', `an author deletes their card in: ${r}`, as('participant', `DELETE FROM retro_cards WHERE id = '${card(r)}'`)],
  ]),
  ...(['summary', 'arch', 'archSummary'] as const).map((r): Line => [`G-reveal-${r}`, 'no', `an author reveals themselves in: ${r}`, as('participant', `UPDATE retro_cards SET author_revealed = true WHERE id = '${card(r)}'`)]),
  ['G-group-retro', 'no', 'a group moves to another retro', as('participant', `UPDATE retro_groups SET retro_id = '${retro('write')}' WHERE id = '${group('group')}'`)],
  ...([['name', `name = 'x'`], ['config', `config = '{}'`], ['start', 'phase_started_at = now()'], ['card', `current_discussion_card_id = '${card('summary')}'`]] as const).map(([what, set]): Line =>
    [`G-retro-${what}`, 'no', `the moderator changes a finished retro: ${what}`, as('moderator', `UPDATE retros SET ${set} WHERE id = '${retro('summary')}'`)]),
  ['G-retro-name-live', 'yes', '(while it runs they can)', as('moderator', `UPDATE retros SET name = 'x' WHERE id = '${retro('discuss')}'`)],
  ['G-bring-back', 'yes', 'the creator brings an archived retro back', as('creator', `UPDATE retros SET archived_at = NULL WHERE id = '${retro('archSummary')}'`)],

  // ---- H. templates
  ['H-template-own', 'yes', 'a member changes their template', as('member', `UPDATE retro_templates SET name = 'x' WHERE id = '${TPL_MEMBER}'`)],
  ['H-template-delete', 'yes', '... and deletes it', as('member', `DELETE FROM retro_templates WHERE id = '${TPL_MEMBER}'`)],
  ['H-template-other', 'no', 'a member changes the template of somebody else', as('participant', `UPDATE retro_templates SET name = 'x' WHERE id = '${TPL_MEMBER}'`)],
  ['H-template-away', 'no', 'a member gives their template to a team they are not in', as('member', `UPDATE retro_templates SET team_id = '${OTHER}' WHERE id = '${TPL_MEMBER}'`)],
  ['H-template-author', 'no', '... or to somebody else', as('member', `UPDATE retro_templates SET created_by = '${P.owner}' WHERE id = '${TPL_MEMBER}'`)],
]

describe('who may do what', () => {
  beforeAll(async () => {
    db = await createReviewDb('review_062')
    c = await db.pool.connect()
    await c.query('BEGIN')
    await seed()
  })
  afterAll(async () => {
    await c.query('ROLLBACK')
    c.release()
    await db.pool.end()
  })
  it.each(LINES)('%s [%s] %s', async (_key, want, _text, steps) => {
    const { now, why } = await attempt(steps)
    expect(now, why).toBe(want)
  })
  it('one member removed and another gone: every row of every retro is as it was', () => {
    expect(JSON.stringify(kept.before).length).toBeGreaterThan(10_000)
    expect(kept.after).toEqual(kept.before)
  })
})
