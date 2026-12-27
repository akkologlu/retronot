/* eslint-disable no-console */
// node supabase/tests/setup.mjs — rebuilds the test databases on a LOCAL,
// throwaway PostgreSQL. See docs/database-readiness.md, section 11.
//   PG_DIR   a folder outside the repository with the "pg" package installed
//   PG_PORT  the server's port on 127.0.0.1 (default 55432)
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'

const pg = createRequire(path.join(process.env.PG_DIR, 'package.json'))('pg')
const here = import.meta.dirname
const migrations = path.join(here, '../migrations')
const files = fs.readdirSync(migrations).filter((f) => f.endsWith('.sql')).sort()
const until = (last, list = files) => list.filter((f) => f.slice(0, 3) <= last)

const connect = async (database) => {
  const client = new pg.Client({ host: '127.0.0.1', port: Number(process.env.PG_PORT ?? 55432), user: 'postgres', database })
  await client.connect()
  return client
}
const run = async (database, list) => {
  const client = await connect(database)
  for (const file of list)
    await client.query(fs.readFileSync(file, 'utf8')).catch((e) => { throw new Error(`${database}: ${path.basename(file)}: ${e.message}`) })
  await client.end()
}

// The two ways to build the schema (docs/database-readiness.md, section 3),
// each at the stages of the 059-062 rollout. The last stage has all later ones as well.
const legacy = files.filter((f) => !f.startsWith('029'))
const canonical = files.filter((f) => f >= '029')
const databases = [
  ['review_058', null, until('058', legacy)],
  ['review_060', 'review_058', until('060').filter((f) => f >= '059')],
  ['review_069', 'review_060', files.filter((f) => f >= '061' && f < '070')], // before the cards were closed for reading
  ['review_073', 'review_069', files.filter((f) => f >= '070' && f < '074')], // before membership decided who takes part
  ['review_074', 'review_073', files.filter((f) => f >= '074' && f < '075')], // before closed retros were closed for changes
  ['review_075', 'review_074', files.filter((f) => f >= '075' && f < '076')], // before the check-in, card designs, reactions and polls
  ['review_080', 'review_075', files.filter((f) => f >= '076' && f < '081')], // before a team with retros could not be deleted any more
  ['review_083', 'review_080', files.filter((f) => f >= '081' && f < '086')], // before card looks, "Same here", secret votes and volunteers
  ['review_088', 'review_083', files.filter((f) => f >= '086' && f < '089')], // before the rocket, the words and "last time"
  ['review_062', 'review_088', files.filter((f) => f >= '089')],
  ['review_ops', 'review_069', []], // for tests that pause reviews, also with the application from before 059, which 070 shuts out
  ['review_ops_058', 'review_058', []],
  ['baseline_058', null, until('058', canonical)],
  // 064 needs rules that the 029 baseline lacks (RN-031), and 070, 073 to 080, 083 and 086 to 090 need 064: there they stop and change nothing.
  ['baseline_062', 'baseline_058', files.filter((f) => f >= '059' && (f < '073' || f >= '081') && !/^0(64|70|83|86|87|88|89|90)/.test(f))],
]

const admin = await connect('postgres')
for (const role of ['anon', 'authenticated', 'service_role'])
  await admin.query(`DO $$ BEGIN CREATE ROLE ${role}; EXCEPTION WHEN duplicate_object THEN NULL; END $$`)
for (const [name] of databases) await admin.query(`DROP DATABASE IF EXISTS ${name}`)
for (const [name, template, list] of databases) {
  await admin.query(`CREATE DATABASE ${name}${template ? ` TEMPLATE ${template}` : ''}`)
  await admin.query(`ALTER DATABASE ${name} SET timezone TO 'UTC'`) // as Supabase does; several columns are only right in UTC
  await run(name, [...(template ? [] : [path.join(here, 'bootstrap.sql')]), ...list.map((f) => path.join(migrations, f))])
  console.log(`${name}: ${list.length} migrations${list.length ? ` (${list[0].slice(0, 3)}-${list.at(-1).slice(0, 3)})` : ''}`)
}
console.log('PostgreSQL', (await admin.query('SHOW server_version')).rows[0].server_version)
await admin.end()
