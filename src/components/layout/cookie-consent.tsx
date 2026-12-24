'use client'

import Link from 'next/link'
import { Cookie } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { setCookieChoice, useCookieChoice } from '@/lib/cookie-choice'

/** On every page until it is answered. Statistics wait for it (visit-statistics.tsx), and so does the small question about notifications. The news do not: they open above it. */
export function CookieConsentBanner() {
  if (useCookieChoice() !== null) return null

  return (
    <section
      aria-label="Cookies"
      className="fixed inset-x-4 bottom-4 z-50 mx-auto max-w-3xl rounded-xl border bg-card p-4 text-card-foreground shadow-lg duration-300 animate-in fade-in slide-in-from-bottom-4 motion-reduce:animate-none sm:flex sm:items-center sm:gap-6"
    >
      <div className="flex flex-1 gap-3">
        <Cookie className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <p className="text-sm leading-relaxed text-muted-foreground">
          We need a few cookies to keep you signed in. May we also collect visit statistics, to see what to improve?{' '}
          <Link href="/cookie-policy" className="whitespace-nowrap text-foreground underline underline-offset-4 hover:text-primary">
            Cookie Policy
          </Link>
        </p>
      </div>
      {/* Two equal buttons: refusing is as easy as accepting. */}
      <div className="mt-3 grid shrink-0 grid-cols-2 gap-2 sm:mt-0">
        <Button variant="outline" size="sm" onClick={() => setCookieChoice('essential')}>
          Essentials Only
        </Button>
        <Button variant="outline" size="sm" onClick={() => setCookieChoice('all')}>
          Accept All
        </Button>
      </div>
    </section>
  )
}

/** For the cookie policy: takes the answer back, and the banner asks again. */
export function ChangeCookieChoice() {
  return (
    <Button variant="outline" size="sm" onClick={() => setCookieChoice(null)}>
      Change your choice
    </Button>
  )
}
