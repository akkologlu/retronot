'use server'

import { createClient } from '@/lib/supabase/server'
import { pushConfig } from '@/lib/push/config'
import { isPushEndpoint } from '@/lib/push/endpoint'
import { sendPush, type PushDevice } from '@/lib/push/send'

const NOT_SUBSCRIBED = 'This browser is not subscribed any more. Turn notifications off and on again.'
const NOT_SENT = 'The test notification could not be sent. Please try again later.'

/** Sends a test to the browser the caller is using. The database makes sure that it is theirs, and not too often. */
export async function sendTestNotification(endpoint: string): Promise<{ error?: string }> {
  const config = pushConfig()
  if (!config) return { error: 'Notifications are not available right now.' }
  if (!isPushEndpoint(endpoint)) return { error: NOT_SUBSCRIBED }

  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Not authenticated' }

  try {
    const { data, error } = await supabase.rpc('claim_test_notification', {
      p_secret: config.senderSecret,
      p_endpoint: endpoint,
    })
    if (error) {
      console.warn('[push] test_failed', { code: error.code })
      return { error: NOT_SENT }
    }
    const claim = data as unknown as { status: 'ready' | 'wait' | 'missing'; device?: PushDevice }
    if (claim.status === 'wait') return { error: 'Please wait a few seconds before the next test.' }
    if (!claim.device) return { error: NOT_SUBSCRIBED }

    const outcome = await sendPush(config, [claim.device], {
      title: 'Notifications are working',
      body: 'This is how you will hear about new retrospectives.',
      url: '/settings',
      tag: 'test',
      test: true,
    })
    if (outcome.gone.length > 0) {
      await supabase.rpc('drop_push_subscriptions', { p_secret: config.senderSecret, p_ids: outcome.gone })
      return { error: NOT_SUBSCRIBED }
    }
    if (outcome.sent === 0) {
      console.warn('[push] test_failed', { failed: outcome.failed })
      return { error: NOT_SENT }
    }
    return {}
  } catch {
    console.warn('[push] test_failed')
    return { error: NOT_SENT }
  }
}
