'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { BellRing, Loader2, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { createClient } from '@/lib/supabase/client'
import { NOTIFICATIONS_ON } from '@/components/notifications/notification-listener'
import { enableDevice, getChoice, setChoice, syncDevice } from '@/lib/push/browser'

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

export function NotificationPrompt({ userId, publicKey }: { userId: string; publicKey: string }) {
  // Settings has its own switch, and a choice made there counts here.
  const inSettings = usePathname() === '/settings'
  const [open, setOpen] = useState(false)
  const [enabling, setEnabling] = useState(false)

  useEffect(() => {
    if (inSettings || getChoice(userId) !== null) return
    let left = false
    const ask = async () => {
      const status = await syncDevice(userId, publicKey)
      if (status !== 'off' || left) return
      const eligible = await mayAsk(userId)
      if (eligible && !left && getChoice(userId) === null) setOpen(true)
    }
    void ask().catch(() => {})
    return () => {
      left = true
      setOpen(false)
    }
  }, [inSettings, userId, publicKey])

  const dismiss = () => {
    setOpen(false)
    setChoice(userId, 'off')
    // For the other devices of this person. Here it is remembered either way.
    void createClient()
      .from('notification_settings')
      .upsert({ user_id: userId, prompt_dismissed_at: new Date().toISOString() })
      .then(() => {})
  }

  const enable = async () => {
    setEnabling(true)
    try {
      const status = await enableDevice(userId, publicKey)
      if (status === 'on') {
        toast.success(NOTIFICATIONS_ON, { id: NOTIFICATIONS_ON })
        setOpen(false)
      } else {
        setOpen(false)
        if (status === 'blocked') {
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
      }
    } catch {
      setOpen(false)
      toast.error('Notifications could not be turned on', { description: 'You can try again under Settings.' })
    } finally {
      setEnabling(false)
    }
  }

  if (!open) return null

  return (
    <section
      aria-labelledby="notification-prompt-title"
      className="fixed inset-x-4 bottom-4 z-30 rounded-xl border bg-card p-5 text-card-foreground shadow-lg duration-300 animate-in fade-in slide-in-from-bottom-4 motion-reduce:animate-none sm:left-auto sm:right-6 sm:bottom-6 sm:w-96"
    >
      <div className="flex gap-4">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary/10">
          <BellRing className="h-5 w-5 text-primary" aria-hidden="true" />
        </div>
        <div className="min-w-0 space-y-1 pr-6">
          <h2 id="notification-prompt-title" className="font-semibold leading-tight">
            Never miss a retrospective
          </h2>
          <p className="text-sm text-muted-foreground">
            Get notified when someone starts a new retrospective in your team, even when RetroNot is closed.
          </p>
          {/* In a new tab: the question is still here afterwards. */}
          <Link
            href="/privacy#notifications"
            target="_blank"
            className="inline-block text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
          >
            Privacy policy
          </Link>
        </div>
      </div>
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={dismiss} disabled={enabling}>
          Maybe later
        </Button>
        <Button size="sm" onClick={enable} disabled={enabling}>
          {enabling && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          Enable notifications
        </Button>
      </div>
      <Button
        variant="ghost"
        size="icon"
        className="absolute right-2 top-2 h-7 w-7 text-muted-foreground"
        onClick={dismiss}
        disabled={enabling}
        aria-label="Close"
      >
        <X className="h-4 w-4" />
      </Button>
    </section>
  )
}
