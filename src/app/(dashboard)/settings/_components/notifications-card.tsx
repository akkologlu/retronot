import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { createClient } from '@/lib/supabase/server'
import { pushConfig } from '@/lib/push/config'
import { NotificationSettings } from './notification-settings'

/** Nothing where notifications are not set up, or the database does not know them yet. */
export async function NotificationsCard({ userId }: { userId: string }) {
  const publicKey = pushConfig()?.publicKey
  if (!publicKey) return null

  const supabase = await createClient()
  const [settings, mutes, memberships] = await Promise.all([
    supabase.from('notification_settings').select('enabled').eq('user_id', userId).maybeSingle(),
    supabase.from('team_notification_mutes').select('team_id').eq('user_id', userId),
    supabase.from('team_members').select('team_id, teams(name)').eq('user_id', userId),
  ])
  if (settings.error || mutes.error || memberships.error) return null

  const muted = new Set(mutes.data.map((row) => row.team_id))
  const teams = memberships.data
    .map((row) => ({
      id: row.team_id,
      name: (row.teams as unknown as { name: string } | null)?.name ?? 'Team',
      muted: muted.has(row.team_id),
    }))
    .sort((a, b) => a.name.localeCompare(b.name))

  return (
    <Card>
      <CardHeader>
        <CardTitle>Notifications</CardTitle>
        <CardDescription>Hear about new retrospectives, even when RetroNot is closed.</CardDescription>
      </CardHeader>
      <CardContent>
        <NotificationSettings
          userId={userId}
          publicKey={publicKey}
          initialEnabled={settings.data?.enabled ?? true}
          initialTeams={teams}
        />
      </CardContent>
    </Card>
  )
}
