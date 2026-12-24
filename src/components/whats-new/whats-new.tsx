'use client'

import { useEffect, useState } from 'react'
import dynamic from 'next/dynamic'
import { usePathname } from 'next/navigation'
import { hasCookieChoice } from '@/components/layout/cookie-consent'
import { shouldAsk, useNotificationQuestion } from '@/hooks/use-notification-question'
import { createClient } from '@/lib/supabase/client'
import { NEWS, SEEN_KEY } from '@/lib/whats-new'
import { withTimeout } from '@/lib/with-timeout'

// Most visits have no news, and need none of this.
const WhatsNewDialog = dynamic(() => import('./whats-new-dialog').then((m) => m.WhatsNewDialog), { ssr: false })

/** Without an answer by then the news come without the question; the small one asks on a later visit. */
const ASK_MS = 4_000

interface WhatsNewProps {
  userId: string
  /** Null where notifications are not set up. */
  publicKey: string | null
}

/** Rendered only for accounts that have not seen the news yet: see hasNews(). */
export function WhatsNew({ userId, publicKey }: WhatsNewProps) {
  const pathname = usePathname()
  const [state, setState] = useState<'waiting' | 'news' | 'question' | 'done'>('waiting')
  const { enabling, enable, later } = useNotificationQuestion(userId)

  useEffect(() => {
    // One thing at a time: the cookie banner first, the news on the next page.
    if (state !== 'waiting' || !hasCookieChoice()) return
    let left = false
    // Settings has its own switch.
    const question = publicKey && pathname !== '/settings' ? withTimeout(shouldAsk(userId, publicKey), ASK_MS) : Promise.resolve(false)
    question
      .catch(() => false)
      .then((ask) => {
        if (!left) setState(ask ? 'question' : 'news')
      })
    return () => {
      left = true
    }
  }, [state, pathname, userId, publicKey])

  const finish = () => {
    setState('done')
    // When this fails, the news come once more on the next visit.
    void createClient()
      .auth.updateUser({ data: { [SEEN_KEY]: NEWS.id } })
      .catch(() => {})
  }

  if (state !== 'news' && state !== 'question') return null

  return (
    <WhatsNewDialog
      features={NEWS.features.filter((feature) => publicKey || feature.scene !== 'notify')}
      asks={state === 'question'}
      enabling={enabling}
      onEnable={() => void enable(publicKey!, finish)}
      onClose={() => {
        if (state === 'question') later()
        finish()
      }}
    />
  )
}
