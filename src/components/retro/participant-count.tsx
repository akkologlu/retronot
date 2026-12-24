'use client'

import { shownParticipants } from '@/lib/participants'
import { usePresenceStore } from '@/lib/store/presence-store'
import { useRetroStore } from '@/lib/store/retro-store'

/** "Participants (1/3 online)", or how many joined while nobody can tell who is online. */
export function ParticipantCount() {
  const total = useRetroStore((s) => shownParticipants(s.retro, s.participants).length)
  const online = useRetroStore((s) => shownParticipants(s.retro, s.participants).filter((p) => p.online).length)
  const presence = usePresenceStore((s) => s.presence)
  if (presence === 'synced') return <>{`Participants (${online}/${total} online)`}</>
  return (
    <>
      {`Participants (${total}) `}
      <span role="status" className="whitespace-nowrap text-xs font-normal text-muted-foreground">
        {presence === 'connecting' ? 'Connecting…' : 'Reconnecting…'}
      </span>
    </>
  )
}
