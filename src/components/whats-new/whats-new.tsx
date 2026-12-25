'use client'

import { useEffect, useState } from 'react'
import dynamic from 'next/dynamic'
import { offeredParts } from '@/lib/engagement/offered'
import { createClient } from '@/lib/supabase/client'
import { NEWS, SEEN_KEY, type Feature } from '@/lib/whats-new'
import { withTimeout } from '@/lib/with-timeout'

// Most visits have no news, and need none of this.
const WhatsNewDialog = dynamic(() => import('./whats-new-dialog').then((m) => m.WhatsNewDialog), { ssr: false })

/** Without an answer by then the news wait for another visit. */
const ASK_MS = 4_000

/** Rendered only for accounts that have not seen the news yet: see hasNews(). */
export function WhatsNew() {
  const [features, setFeatures] = useState<readonly Feature[]>([])

  useEffect(() => {
    let left = false
    withTimeout(offeredParts(createClient()), ASK_MS)
      .then((parts) => {
        if (!left) setFeatures(NEWS.features.filter(({ scene }) => parts.has(scene)))
      })
      .catch(() => {})
    return () => {
      left = true
    }
  }, [])

  const finish = () => {
    setFeatures([])
    // When this fails, the news come once more on the next visit.
    void createClient()
      .auth.updateUser({ data: { [SEEN_KEY]: NEWS.id } })
      .catch(() => {})
  }

  return features.length ? <WhatsNewDialog features={features} onClose={finish} /> : null
}
