import { useState } from 'react'
import { toast } from 'sonner'
import { NOTIFICATIONS_ON } from '@/components/notifications/notification-listener'
import { enableDevice, getChoice, setChoice, syncDevice } from '@/lib/push/browser'
import { createClient } from '@/lib/supabase/client'

/** Nobody is asked who said "Maybe later" on any device, or has no team that could start a retro. */
async function mayAsk(userId: string) {
  const supabase = createClient()
  const [settings, teams] = await Promise.all([
    supabase.from('notification_settings').select('enabled, prompt_dismissed_at').eq('user_id', userId).maybeSingle(),
    supabase.from('team_members').select('team_id').eq('user_id', userId).limit(1),
  ])
  if (settings.error || teams.error) return false
  return settings.data?.enabled !== false && !settings.data?.prompt_dismissed_at && teams.data.length > 0
}

/** Whether this person can be asked, in this browser, if they want notifications. */
export async function shouldAsk(userId: string, publicKey: string): Promise<boolean> {
  if (getChoice(userId) !== null) return false
  if ((await syncDevice(userId, publicKey)) !== 'off') return false
  return (await mayAsk(userId)) && getChoice(userId) === null
}

/** The two answers. Both places that ask use them, so an answer in one counts in the other. */
export function useNotificationQuestion(userId: string) {
  const [enabling, setEnabling] = useState(false)

  const later = () => {
    setChoice(userId, 'off')
    // For the other devices of this person. Here it is remembered either way.
    void createClient()
      .from('notification_settings')
      .upsert({ user_id: userId, prompt_dismissed_at: new Date().toISOString() })
      .then(() => {})
  }

  /** Call it directly from a click. `onAnswered`: the browser has its answer, the rest can take a while. */
  const enable = async (publicKey: string, onAnswered?: () => void) => {
    setEnabling(true)
    try {
      const status = await enableDevice(userId, publicKey, onAnswered)
      if (status === 'on') {
        toast.success(NOTIFICATIONS_ON, { id: NOTIFICATIONS_ON })
      } else if (status === 'blocked') {
        toast.error('Your browser blocks notifications for RetroNot', { description: 'You can change this under Settings.' })
      } else if (status === 'unanswered') {
        toast.warning('Your browser has not allowed notifications yet', {
          description: 'If there is a bell next to the address of this page, click it and choose Allow. You can also try again under Settings.',
          duration: 30_000,
          closeButton: true,
        })
      } else {
        // The choice is saved, so every page tries again.
        toast.warning('Notifications are not ready yet', {
          description: 'Your browser did not confirm them. RetroNot tries again on the next page.',
        })
      }
    } catch {
      toast.error('Notifications could not be turned on', { description: 'You can try again under Settings.' })
    } finally {
      setEnabling(false)
    }
  }

  return { enabling, enable, later }
}
