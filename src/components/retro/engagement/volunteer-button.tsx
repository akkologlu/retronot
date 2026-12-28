'use client'

import { useState } from 'react'
import { Hand, Loader2, User } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'
import { volunteer } from '@/lib/engagement/actions'
import { useOffered } from '@/lib/engagement/store'
import { useRetroStore } from '@/lib/store/retro-store'
import type { Database } from '@/types/supabase'

type ActionItem = Database['public']['Tables']['action_items']['Row']

/** For an action that nobody has. Of two people at the same moment one gets it. */
export function VolunteerButton({ item, className }: { item: ActionItem; className?: string }) {
  const [busy, setBusy] = useState(false)
  const offered = useOffered('volunteer')
  const archived = useRetroStore((s) => !!s.retro?.archived_at)
  if (!offered || archived || item.assigned_to_user_id || item.completed || item.resolution) return null

  const take = async () => {
    if (busy) return
    setBusy(true)
    const result = await volunteer(createClient(), item.id)
    setBusy(false)
    if (result.status === 'yours') toast.success("It's yours. Thank you!")
    else if (result.status === 'taken') toast.info(result.name ? `Already taken by ${result.name}` : 'Already taken')
    else if (result.status === 'closed') toast.info('This action is closed already')
    else toast.error(result.problem)
  }

  return (
    <Button type="button" variant="outline" size="sm" className={cn('h-7 gap-1.5 px-2 text-xs pointer-coarse:h-10 pointer-coarse:px-3', className)} onClick={take} aria-disabled={busy}>
      {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Hand className="size-3.5" />}
      I&apos;ll take this
    </Button>
  )
}

/** Who does it, or the offer to do it. */
export function ActionOwner({ item }: { item: ActionItem }) {
  const id = item.assigned_to_user_id
  const name = useRetroStore((s) => {
    if (!id) return null
    const joined = s.participants.find((p) => p.user_id === id) as { users?: { full_name: string | null } | null } | undefined
    return s.participantUsers[id]?.fullName ?? joined?.users?.full_name ?? 'Assigned'
  })
  if (id) return <span className="mt-1.5 flex items-center gap-1 opacity-80"><User className="size-3" aria-hidden="true" />{name}</span>
  return <VolunteerButton item={item} className="mt-1.5" />
}
