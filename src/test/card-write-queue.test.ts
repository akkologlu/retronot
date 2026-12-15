/**
 * The per-card write queue (card-write-queue.ts) on its own: order within a
 * card, independence between cards, edits collapsing, and cleanup.
 */
import { describe, expect, it } from 'vitest'
import { createCardWriteQueue, type CardWriteKind } from '@/lib/store/card-write-queue'

function deferred() {
  let resolve!: () => void
  let reject!: (e: unknown) => void
  const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }

function recorder() {
  const log: string[] = []
  const gates = new Map<string, ReturnType<typeof deferred>>()
  const job = (name: string, kind: CardWriteKind = 'edit') => ({
    kind,
    run: () => {
      log.push(`start ${name}`)
      const gate = deferred()
      gates.set(name, gate)
      return gate.promise.then(() => { log.push(`end ${name}`) })
    },
    supersede: () => log.push(`superseded ${name}`),
  })
  return { log, gates, job }
}

describe('card write queue', () => {
  it('runs one write per card at a time, in order', async () => {
    const q = createCardWriteQueue()
    const { log, gates, job } = recorder()
    q.enqueue('c1', job('e1'))
    q.enqueue('c1', job('d1', 'delete'))
    expect(log).toEqual(['start e1'])

    gates.get('e1')!.resolve()
    await flush()
    expect(log).toEqual(['start e1', 'end e1', 'start d1'])
  })

  it('keeps cards independent', () => {
    const q = createCardWriteQueue()
    const { log, job } = recorder()
    q.enqueue('c1', job('a'))
    q.enqueue('c2', job('b'))
    expect(log).toEqual(['start a', 'start b'])
  })

  it('collapses waiting edits into the newest one', async () => {
    const q = createCardWriteQueue()
    const { log, gates, job } = recorder()
    q.enqueue('c1', job('e1'))
    q.enqueue('c1', job('e2'))
    q.enqueue('c1', job('e3'))
    expect(log).toEqual(['start e1', 'superseded e2'])

    gates.get('e1')!.resolve()
    await flush()
    expect(log).toEqual(['start e1', 'superseded e2', 'end e1', 'start e3'])
  })

  it('never collapses an edit made before a waiting delete', async () => {
    const q = createCardWriteQueue()
    const { log, job } = recorder()
    q.enqueue('c1', job('e1'))
    q.enqueue('c1', job('e2'))
    q.enqueue('c1', job('d', 'delete'))
    q.enqueue('c1', job('e3'))
    expect(log).toEqual(['start e1'])
  })

  it('carries on after a job that throws, and removes empty lanes', async () => {
    const q = createCardWriteQueue()
    const { log, gates, job } = recorder()
    q.enqueue('c1', { kind: 'edit', run: () => Promise.reject(new Error('bug')) })
    q.enqueue('c1', job('e2'))
    await flush()
    expect(log).toEqual(['start e2'])
    expect(q.size()).toBe(1)

    gates.get('e2')!.resolve()
    await flush()
    expect(q.size()).toBe(0)
  })
})
