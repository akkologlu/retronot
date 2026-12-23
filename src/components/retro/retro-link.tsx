'use client'

import { useEffect, useState, type ComponentProps, type ReactNode } from 'react'
import Link, { useLinkStatus } from 'next/link'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { retroPath } from '@/lib/retro-path'
import { cn } from '@/lib/utils'

/** How long a link says "Opening..." before it can be used again. */
export const OPENING_TIMEOUT_MS = 15_000

// The retro being opened, so that a second click, also on another link to the same
// retro, does not start over.
let opening: string | null = null

interface RetroLinkProps extends Omit<ComponentProps<typeof Link>, 'href' | 'prefetch' | 'onNavigate'> {
  retroId: string
  phase: string
  /** Where "Opening..." shows: instead of what the link says, or after it. */
  feedback?: 'replace' | 'append'
}

/**
 * A link that opens a retro and says so at once.
 *
 * Never prefetched: opening a retro makes a member of the team a participant.
 */
export function RetroLink({ retroId, phase, feedback = 'replace', children, ...props }: RetroLinkProps) {
  const href = retroPath(retroId, phase)
  const [stalled, setStalled] = useState(false)

  return (
    <Link
      {...props}
      href={href}
      prefetch={false}
      onNavigate={(event) => {
        if (opening === retroId) {
          event.preventDefault()
        } else if (!navigator.onLine) {
          // The router would leave this page for the browser's error page.
          event.preventDefault()
          toast.error('You appear to be offline. Check your connection and try again.')
        } else if (stalled) {
          // The router is still waiting for the first attempt: let the browser load the page.
          event.preventDefault()
          setStalled(false)
          window.location.assign(href)
        }
      }}
    >
      <Feedback retroId={retroId} mode={feedback} stalled={stalled} onStall={setStalled}>
        {children}
      </Feedback>
    </Link>
  )
}

function Feedback({ retroId, mode, stalled, onStall, children }: {
  retroId: string
  mode: 'replace' | 'append'
  stalled: boolean
  onStall: (stalled: boolean) => void
  children: ReactNode
}) {
  // Only the link clicked last is pending, and only until the next page shows.
  const { pending } = useLinkStatus()
  const busy = pending && !stalled

  useEffect(() => {
    if (!busy) return
    opening = retroId
    const timer = setTimeout(() => {
      onStall(true)
      toast.error('The retro could not be opened. Please try again.')
    }, OPENING_TIMEOUT_MS)
    return () => {
      clearTimeout(timer)
      if (opening === retroId) opening = null
    }
  }, [busy, retroId, onStall])

  // Arrived elsewhere or cancelled: the next click is a first attempt again.
  useEffect(() => {
    if (!pending) onStall(false)
  }, [pending, onStall])

  return (
    <>
      {!(busy && mode === 'replace') && children}
      {busy && (
        <span
          role="status"
          data-opening=""
          className={cn('inline-flex shrink-0 items-center gap-1', mode === 'append' && 'text-xs font-normal text-muted-foreground')}
        >
          <Loader2 className="h-3 w-3 animate-spin" />
          Opening...
        </span>
      )}
    </>
  )
}
