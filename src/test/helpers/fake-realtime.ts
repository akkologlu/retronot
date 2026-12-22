/** Plays the Realtime server for the installed supabase-js / realtime-js: presence, broadcast and row changes. */
type Frame = { ref: string | null; topic: string; event: string; payload: Record<string, unknown> }

export class FakeRealtimeSocket {
  static sockets: FakeRealtimeSocket[] = []
  static last = () => FakeRealtimeSocket.sockets.at(-1)!
  readyState = 0
  binaryType = 'arraybuffer'
  frames: Frame[] = []
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onclose: ((event: { code: number; reason: string; wasClean: boolean }) => void) | null = null
  onerror: ((event: unknown) => void) | null = null

  constructor(public url: string) {
    FakeRealtimeSocket.sockets.push(this)
    setTimeout(() => {
      this.readyState = 1
      this.onopen?.()
    })
  }
  send(data: unknown) {
    if (typeof data !== 'string') return
    const [joinRef, ref, topic, event, payload] = JSON.parse(data)
    this.frames.push({ ref, topic, event, payload })
    if (!ref) return
    const filters = event === 'phx_join' ? ((payload.config?.postgres_changes ?? []) as object[]) : null
    const response = filters ? { postgres_changes: filters.map((f, i) => ({ ...f, id: 100 + i })) } : {}
    setTimeout(() => this.onmessage?.({ data: JSON.stringify([joinRef, ref, topic, 'phx_reply', { status: 'ok', response }]) }))
  }
  close() { this.drop(1000) }
  /** Ends the connection the way a network failure does. */
  drop(code = 1006) {
    if (this.readyState === 3) return
    this.readyState = 3
    this.onclose?.({ code, reason: '', wasClean: code === 1000 })
  }
  push(retroId: string, event: string, payload: unknown) {
    this.onmessage?.({ data: JSON.stringify([null, null, `realtime:retro:${retroId}`, event, payload]) })
  }
  tracked(retroId: string) {
    return this.frames.filter((f) => f.topic === `realtime:retro:${retroId}` && f.event === 'presence').length
  }
}

/** The entries of presence messages: tab name -> user. Each browser tab has a key of its own. */
export const tabs = (entries: Record<string, string>) =>
  Object.fromEntries(Object.entries(entries).map(([tab, user_id]) => [tab, { metas: [{ phx_ref: tab, user_id, draft: null }] }]))

/** In the order the hook registers its tables. */
const BINDING = { retro_participants: 101, retros: 104 }
export const change = (table: keyof typeof BINDING, type: 'INSERT' | 'UPDATE', record: Record<string, unknown>) => ({
  ids: [BINDING[table]],
  data: {
    type, schema: 'public', table, commit_timestamp: '2026-01-01T00:00:00Z', record, old_record: {},
    // json columns arrive as they are; the rest of the types does not matter here
    columns: Object.keys(record).map((name) => ({ name, type: 'json' })),
  },
})
