import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { checkServedApp, testDatabase } from '../../e2e/target'

const h = vi.hoisted(() => ({ production: 'p'.repeat(20) }))
// Stands in for the production project: its hash is what the guard compares with.
vi.mock('node:crypto', async (original) => {
  const real = await original<typeof import('node:crypto')>()
  const { readFileSync } = await import('node:fs')
  const hash = /PRODUCTION_REF_SHA256 = '([0-9a-f]{64})'/.exec(readFileSync('e2e/target.ts', 'utf8'))![1]
  const createHash = () => ({ update: (ref: string) => ({ digest: () => (ref === h.production ? hash : real.createHash('sha256').update(ref).digest('hex')) }) })
  return { ...real, default: { ...real, createHash }, createHash }
})

const url = (ref: string) => `https://${ref}.supabase.co`
const [PRODUCTION, TEST] = [url(h.production), url('t'.repeat(20))]
const env = (address?: string) => ({ NEXT_PUBLIC_SUPABASE_URL: address, NEXT_PUBLIC_SUPABASE_ANON_KEY: 'key' })
const csp = (...hosts: string[]) => `default-src 'self'; connect-src 'self' ${hosts.join(' ')} wss://*.supabase.co; font-src 'self'`

describe('the browser tests refuse production', () => {
  it('the stand-in is recognised', () => expect(createHash('sha256').update(h.production).digest('hex')).toMatch(/^[0-9a-f]{64}$/))

  it.each([PRODUCTION, `${PRODUCTION}/`, ` ${PRODUCTION} `])('as their own database (%s)', (address) => {
    expect(() => testDatabase(env(address))).toThrow(/PRODUCTION/)
  })
  it('as the database of the application under test', () => {
    expect(() => checkServedApp(csp(PRODUCTION), TEST)).toThrow(/PRODUCTION/)
    expect(() => checkServedApp(csp(TEST, PRODUCTION), TEST)).toThrow(/PRODUCTION/)
  })
  it.each([undefined, '', 'https://db.example.com', 'http://localhost.example.com'])('and anything they cannot recognise (%s)', (address) => {
    expect(() => testDatabase(env(address))).toThrow()
  })
  it('and an application whose database is unknown or another one', () => {
    for (const policy of [null, '', csp(), csp(url('x'.repeat(20)))]) expect(() => checkServedApp(policy, TEST)).toThrow(/not connected/)
  })
  it('but accept the test project and a local one', () => {
    expect(testDatabase(env(`${TEST}/`))).toBe(TEST)
    expect(testDatabase(env('http://127.0.0.1:54321'))).toBe('http://127.0.0.1:54321')
    expect(() => checkServedApp(csp(TEST), TEST)).not.toThrow()
  })
})
