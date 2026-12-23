import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/types/supabase'
import { pushConfig } from '@/lib/push/config'
import { sendPush, type PushDevice, type PushMessage } from '@/lib/push/send'

type Client = SupabaseClient<Database, 'public'>
type Announcement = { retro: string; team: string; creator: string | null; devices: PushDevice[] }

const LONGEST_NAME = 80

/** One line, without characters that move or hide the text around them. */
function plain(name: string) {
  const text = [...name.replace(/[\p{Cc}\p{Zl}\p{Zp}\u202A-\u202E\u2066-\u2069]/gu, ' ').replace(/\s+/g, ' ').trim()]
  return text.length > LONGEST_NAME ? `${text.slice(0, LONGEST_NAME - 1).join('')}…` : text.join('')
}

export function retroStartedMessage(retroId: string, names: Omit<Announcement, 'devices'>): PushMessage {
  // Not everybody has a name; an email address is nothing for a lock screen.
  const creator = plain(names.creator ?? '') || 'A teammate'
  return {
    title: 'A new retrospective has started!',
    body: `${creator} started ${plain(names.retro)} in ${plain(names.team)}.`,
    url: `/retro/${retroId}`,
    tag: `retro-${retroId}`,
  }
}

/**
 * Tells the team about a retro that was just created. The database decides whether
 * there is anything to announce, to whom, and with which names, and does so only
 * once for each retro. Never throws: the retro exists, whatever happens here.
 */
export async function announceRetro(supabase: Client, retroId: string): Promise<void> {
  const config = pushConfig()
  if (!config) return
  try {
    const { data, error } = await supabase.rpc('claim_retro_notification', {
      p_secret: config.senderSecret,
      p_retro_id: retroId,
    })
    if (error) {
      console.warn('[push] announcement_failed', { code: error.code })
      return
    }
    const announcement = data as unknown as Announcement | null
    if (!announcement || announcement.devices.length === 0) return

    const outcome = await sendPush(config, announcement.devices, retroStartedMessage(retroId, announcement))
    if (Object.keys(outcome.failed).length > 0)
      console.warn('[push] delivery_incomplete', { sent: outcome.sent, gone: outcome.gone.length, failed: outcome.failed })
    if (outcome.gone.length > 0)
      await supabase.rpc('drop_push_subscriptions', { p_secret: config.senderSecret, p_ids: outcome.gone })
  } catch {
    // Without the error: it may hold the address of somebody's browser.
    console.warn('[push] announcement_failed')
  }
}
