'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { BellRing, Loader2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { shouldAsk, useNotificationQuestion } from '@/hooks/use-notification-question'
import { useCookieChoice } from '@/lib/cookie-choice'

export function NotificationPrompt({ userId, publicKey }: { userId: string; publicKey: string }) {
  // Settings has its own switch, and a choice made there counts here.
  const inSettings = usePathname() === '/settings'
  // One question at a time: the cookie banner first.
  const wait = !useCookieChoice() || inSettings
  const [open, setOpen] = useState(false)
  const { enabling, enable, later } = useNotificationQuestion(userId)

  useEffect(() => {
    if (wait) return
    let left = false
    shouldAsk(userId, publicKey)
      .then((ask) => {
        if (ask && !left) setOpen(true)
      })
      .catch(() => {})
    return () => {
      left = true
      setOpen(false)
    }
  }, [wait, userId, publicKey])

  const dismiss = () => {
    setOpen(false)
    later()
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
        <Button size="sm" onClick={() => void enable(publicKey).finally(() => setOpen(false))} disabled={enabling}>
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
