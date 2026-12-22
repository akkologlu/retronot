import type { RealtimeChannel } from '@supabase/supabase-js'

/**
 * "Someone is typing", at a cost that does not depend on typing speed.
 *
 * Every signal is delivered to everybody in the retro, so one per keystroke
 * grows with keys x writers x readers and exceeds the realtime limits with 15
 * to 20 writers. Instead the first key is announced at once and repeated at
 * most every TYPING_REFRESH_MS while keys keep coming. Receivers drop the
 * indicator when the writer stops, when the card arrives, or when no signal
 * came for TYPING_EXPIRES_MS (a pause, a lost signal, a closed page).
 */
export const TYPING_REFRESH_MS = 6_000
export const TYPING_EXPIRES_MS = 9_000

export type TypingDraft = { column: string; length: number }

export function createTypingSignal(getChannel: () => RealtimeChannel | null, now: () => number = Date.now) {
  // What the others currently see from this writer.
  let shown: { column: string; at: number } | null = null

  // Only the column and the length go out, never the text.
  const send = (userId: string, draft: TypingDraft | null) => {
    const channel = getChannel()
    // On a channel that is not joined, send() falls back to one HTTP request each.
    if (!channel || channel.state !== 'joined') return false
    void channel.send({ type: 'broadcast', event: 'typing', payload: { user_id: userId, draft } })
    return true
  }

  const stop = (userId: string) => {
    if (!shown) return
    shown = null
    send(userId, null)
  }

  return {
    /** The text box changed. */
    typed(userId: string, column: string, length: number) {
      if (length === 0) return stop(userId)
      if (shown?.column === column && now() - shown.at < TYPING_REFRESH_MS) return
      if (send(userId, { column, length })) shown = { column, at: now() }
    },
    /** The writer left the text box or cancelled. */
    stop,
    /** The card was announced, which already ends the indicator for everybody. */
    submitted() {
      shown = null
    },
  }
}
