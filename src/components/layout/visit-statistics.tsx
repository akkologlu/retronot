'use client'

import { Analytics } from '@vercel/analytics/next'
import { SpeedInsights } from '@vercel/speed-insights/next'
import { getCookieChoice, useCookieChoice } from '@/lib/cookie-choice'

// Once loaded, the scripts stay until the page is left, so every event asks again.
const ifAccepted = <T,>(event: T) => (getCookieChoice() === 'all' ? event : null)

/** Nothing is loaded or sent before "Accept All" in the cookie banner. */
export function VisitStatistics() {
  if (useCookieChoice() !== 'all') return null
  return (
    <>
      <Analytics beforeSend={ifAccepted} />
      <SpeedInsights beforeSend={ifAccepted} />
    </>
  )
}
