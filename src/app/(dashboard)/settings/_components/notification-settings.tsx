'use client'

import { useEffect, useState, type ReactNode } from 'react'
import { Loader2, Send } from 'lucide-react'
import { toast } from 'sonner'
import { sendTestNotification } from '@/app/actions/notifications'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { NOTIFICATIONS_ON } from '@/components/notifications/notification-listener'
import { createClient } from '@/lib/supabase/client'
import { deviceEndpoint, disableDevice, enableDevice, isIos, onPermissionChange, syncDevice, type DeviceStatus } from '@/lib/push/browser'

interface Team {
  id: string
  name: string
  muted: boolean
}

interface NotificationSettingsProps {
  userId: string
  publicKey: string
  initialEnabled: boolean
  initialTeams: Team[]
}

const PERMISSION = { granted: 'Allowed', denied: 'Blocked', default: 'Not decided yet' }

const SUBSCRIPTION: Record<DeviceStatus, string> = {
  on: 'Subscribed',
  off: 'Not subscribed',
  blocked: 'Not subscribed',
  unanswered: 'Not subscribed',
  unconfirmed: 'Not confirmed',
  'not-removed': 'Still subscribed',
  unsupported: 'Not supported',
  'needs-install': 'Not available yet',
}

function Hint({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div role="status" className="rounded-lg border bg-muted/50 p-3 text-sm">
      <p className="font-medium">{title}</p>
      <div className="mt-1 text-muted-foreground">{children}</div>
    </div>
  )
}

function DeviceHint({ status }: { status: DeviceStatus }) {
  if (status === 'blocked')
    return (
      <Hint title="Notifications are blocked for RetroNot">
        {isIos() ? (
          <p>Open the Settings app of your device, choose Notifications, then RetroNot, and allow notifications.</p>
        ) : (
          <ol className="list-decimal space-y-1 pl-4">
            <li>Click the icon next to the address of this page. In Safari, open Settings, Websites, Notifications.</li>
            <li>Set Notifications for this site to Allow.</li>
            <li>Reload this page and turn the switch on.</li>
          </ol>
        )}
      </Hint>
    )
  if (status === 'unanswered')
    return (
      <Hint title="Your browser has not allowed notifications yet">
        <p>If there is a bell next to the address of this page, click it and choose Allow. Otherwise, turn the switch on again and answer the question of your browser.</p>
      </Hint>
    )
  if (status === 'needs-install')
    return (
      <Hint title="Add RetroNot to your Home Screen first">
        <p>On iPhone and iPad, notifications work once RetroNot is installed (iOS 16.4 or later):</p>
        <ol className="mt-1 list-decimal space-y-1 pl-4">
          <li>Tap Share, then Add to Home Screen.</li>
          <li>Open RetroNot from the Home Screen and sign in.</li>
          <li>Come back to Settings and turn notifications on.</li>
        </ol>
      </Hint>
    )
  if (status === 'unsupported')
    return (
      <Hint title="This browser cannot show notifications">
        <p>Try a current version of Chrome, Edge, Firefox or Safari, outside of a private window.</p>
      </Hint>
    )
  if (status === 'not-removed')
    return (
      <Hint title="Notifications could not be turned off in this browser">
        <p>You may still get them here. Check your connection and turn the switch off again. RetroNot also tries again on every page you open.</p>
      </Hint>
    )
  if (status === 'unconfirmed')
    return (
      <Hint title="The subscription could not be confirmed">
        <p>Check your connection, then turn the switch off and on again. Some browsers have push messages switched off in their own settings.</p>
      </Hint>
    )
  return null
}

export function NotificationSettings({ userId, publicKey, initialEnabled, initialTeams }: NotificationSettingsProps) {
  const [status, setStatus] = useState<DeviceStatus | null>(null)
  const [enabled, setEnabled] = useState(initialEnabled)
  const [teams, setTeams] = useState(initialTeams)
  const [busy, setBusy] = useState<'device' | 'test' | 'account' | null>(null)

  useEffect(() => {
    let left = false
    const look = () =>
      syncDevice(userId, publicKey).then((next) => {
        if (!left) setStatus(next)
      })
    void look()
    const stop = onPermissionChange(look)
    return () => {
      left = true
      stop()
    }
  }, [userId, publicKey])

  const toggleDevice = async (on: boolean) => {
    setBusy('device')
    try {
      if (on) {
        const next = await enableDevice(userId, publicKey)
        setStatus(next)
        if (next === 'on') toast.success(NOTIFICATIONS_ON, { id: NOTIFICATIONS_ON })
      } else {
        const next = await disableDevice(userId)
        setStatus(next)
        if (next === 'not-removed') toast.error('Notifications could not be turned off. Please try again.')
      }
    } catch {
      toast.error('Notifications could not be changed. Please try again.')
    } finally {
      setBusy(null)
    }
  }

  const sendTest = async () => {
    setBusy('test')
    try {
      const endpoint = await deviceEndpoint()
      const { error } = endpoint
        ? await sendTestNotification(endpoint)
        : { error: 'This browser is not subscribed any more. Turn notifications off and on again.' }
      if (error) toast.error(error)
      else
        toast.success('Test notification sent', {
          description: 'Nothing to see? Check Do Not Disturb and the notification settings of your device.',
        })
    } catch {
      toast.error('The test notification could not be sent. Please try again later.')
    } finally {
      setBusy(null)
    }
  }

  const toggleAccount = async (on: boolean) => {
    setBusy('account')
    setEnabled(on)
    const { error } = await createClient().from('notification_settings').upsert({ user_id: userId, enabled: on })
    if (error) {
      setEnabled(!on)
      toast.error('The setting was not saved. Please try again.')
    }
    setBusy(null)
  }

  const toggleTeam = async (team: Team, on: boolean) => {
    const show = (muted: boolean) =>
      setTeams((all) => all.map((other) => (other.id === team.id ? { ...other, muted } : other)))
    show(!on)
    const table = createClient().from('team_notification_mutes')
    const { error } = on
      ? await table.delete().eq('user_id', userId).eq('team_id', team.id)
      : await table.insert({ user_id: userId, team_id: team.id })
    // 23505: another tab has done it already.
    if (error && error.code !== '23505') {
      show(on)
      toast.error('The setting was not saved. Please try again.')
    }
  }

  const possible = status !== null && status !== 'unsupported' && status !== 'needs-install'

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-4">
          <div className="space-y-1">
            <Label htmlFor="notify-device">This browser</Label>
            <p className="text-sm text-muted-foreground">Turn it on in every browser you want to be notified in.</p>
          </div>
          <div className="flex items-center gap-2">
            {busy === 'device' && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-hidden="true" />}
            <Switch
              id="notify-device"
              checked={status === 'on' || status === 'unconfirmed' || status === 'not-removed'}
              disabled={!possible || status === 'blocked' || busy === 'device'}
              onCheckedChange={toggleDevice}
            />
          </div>
        </div>

        {status && (
          <dl className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
            {possible && (
              <div className="flex items-center gap-2">
                <dt className="text-muted-foreground">Browser permission</dt>
                <dd><Badge variant={status === 'blocked' ? 'destructive' : 'secondary'}>{PERMISSION[Notification.permission]}</Badge></dd>
              </div>
            )}
            <div className="flex items-center gap-2">
              <dt className="text-muted-foreground">Status</dt>
              <dd><Badge variant={status === 'on' ? 'default' : 'secondary'}>{SUBSCRIPTION[status]}</Badge></dd>
            </div>
          </dl>
        )}

        {status && <DeviceHint status={status} />}

        {status === 'on' && (
          <Button variant="outline" size="sm" onClick={sendTest} disabled={busy === 'test'}>
            {busy === 'test' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Send className="mr-2 h-4 w-4" />}
            Send a test notification
          </Button>
        )}
      </div>

      <div className="space-y-4 border-t pt-6">
        <div className="flex items-center justify-between gap-4">
          <div className="space-y-1">
            <Label htmlFor="notify-account">New retrospectives</Label>
            <p className="text-sm text-muted-foreground">For your account, on all your devices.</p>
          </div>
          <Switch id="notify-account" checked={enabled} disabled={busy === 'account'} onCheckedChange={toggleAccount} />
        </div>

        {teams.length === 0 ? (
          <p className="text-sm text-muted-foreground">You can choose teams here once you are in one.</p>
        ) : (
          <ul className="thin-scrollbar max-h-64 space-y-3 overflow-y-auto pr-1" aria-label="Teams">
            {teams.map((team) => (
              <li key={team.id} className="flex items-center justify-between gap-4">
                <Label htmlFor={`notify-${team.id}`} className="min-w-0 truncate font-normal">
                  {team.name}
                </Label>
                <Switch
                  id={`notify-${team.id}`}
                  checked={enabled && !team.muted}
                  disabled={!enabled}
                  onCheckedChange={(on) => toggleTeam(team, on)}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
