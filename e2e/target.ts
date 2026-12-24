import { createHash } from 'node:crypto'
import type { FullConfig } from '@playwright/test'
import { setNewsSeen } from './news'

// The browser tests create teams, retros and cards, so they must never reach the
// production database. Both checks run before any test: the address the specs are
// given, and the address the application under test really talks to.

/** SHA-256 of the production project's reference, so that the reference itself is not in the repository. */
const PRODUCTION_REF_SHA256 = '5867c6eea6484c26e42decae381e57585b89d9aa7d3fe58d636e04299903df56'

const refOf = (url: string) => /^https:\/\/([a-z0-9]{20})\.supabase\.co\/?$/.exec(url)?.[1]
const isLocal = (url: string) => /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/.test(url)
const isProduction = (ref: string) => createHash('sha256').update(ref).digest('hex') === PRODUCTION_REF_SHA256

export class WrongTarget extends Error {}

/** Returns the test database's address, or refuses. */
export function testDatabase(env: Record<string, string | undefined>): string {
  const url = env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? ''
  if (!url || !env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
    throw new WrongTarget('Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY of the test project in .env.e2e.local. The tests do not read .env.local.')
  if (isLocal(url)) return url.replace(/\/$/, '')
  const ref = refOf(url)
  if (!ref) throw new WrongTarget('NEXT_PUBLIC_SUPABASE_URL is neither a Supabase project nor a local one, so it cannot be told apart from production.')
  if (isProduction(ref)) throw new WrongTarget('NEXT_PUBLIC_SUPABASE_URL is the PRODUCTION database. The browser tests write data and only run against the test project.')
  return url.replace(/\/$/, '')
}

/** The application names its database in the connect-src of its Content-Security-Policy (next.config.ts). */
export function checkServedApp(csp: string | null, database: string) {
  const sources = /connect-src ([^;]*)/.exec(csp ?? '')?.[1].split(/\s+/) ?? []
  if (sources.some((s) => isProduction(refOf(s) ?? '')))
    throw new WrongTarget('The application under test is connected to the PRODUCTION database.')
  if (!sources.includes(database))
    throw new WrongTarget('The application under test is not connected to the database in .env.e2e.local. Stop it, or let Playwright start its own.')
}

export default async function globalSetup(config: FullConfig) {
  const database = testDatabase(process.env)
  const baseURL = config.projects[0].use.baseURL!
  const response = await fetch(new URL('/login', baseURL))
  checkServedApp(response.headers.get('content-security-policy'), database)
  await setNewsSeen(true)
}
