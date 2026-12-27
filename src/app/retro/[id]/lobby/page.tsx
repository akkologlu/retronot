'use client'

import { useRetroStore } from '@/lib/store/retro-store'
import { usePresenceStore } from '@/lib/store/presence-store'
import { useEngagementStore } from '@/lib/engagement/store'
import { cn } from '@/lib/utils'
import { shownParticipants } from '@/lib/participants'
import { Button } from '@/components/ui/button'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { motion } from 'framer-motion'
import { createClient } from '@/lib/supabase/client'
import { toast } from 'sonner'
import { use, useState, useEffect } from 'react'
import { createInviteLink } from '@/app/actions/team'
import { LastTime } from '@/components/retro/engagement/last-time'
import { MoodCheckIn } from '@/components/retro/engagement/mood-check-in'
import { OneWord } from '@/components/retro/engagement/one-word'
import { ParticipantCount } from '@/components/retro/participant-count'
import { PhaseControls } from '@/components/retro/phase-controls'
import { Loader2, Play, UserPlus, QrCode, Copy } from 'lucide-react'
import type { User } from '@supabase/supabase-js'
import QRCode from 'react-qr-code'

type ParticipantWithUser = {
  id: string
  online: boolean
  guest_name: string | null
  users?: { full_name: string | null; email: string | null } | null
}

export default function LobbyPage({ params }: { params: Promise<{ id: string }> }) {
  void use(params)
  const { retro, participants } = useRetroStore()
  const [isInviting, setIsInviting] = useState(false)
  const [inviteUrl, setInviteUrl] = useState<string | null>(null)
  const [user, setUser] = useState<User | null>(null)

  useEffect(() => {
    createClient().auth.getUser().then(({ data: { user } }) => setUser(user))
  }, [])

  const known = usePresenceStore((s) => s.presence) === 'synced'
  const twoQuestions = useEngagementStore((s) => !!s.mood?.open && !!s.words?.open)
  const isOwner = user && retro && (retro.moderator_id ?? retro.created_by) === user.id


  const handleInvite = async () => {
    if (!retro?.team_id) return
    setIsInviting(true)
    try {
      const result = await createInviteLink(retro.team_id)
      if (result.error) {
        toast.error(result.error)
      } else if (result.url) {
        const urlWithRetro = `${result.url}?retroId=${retro.id}`
        setInviteUrl(urlWithRetro)
        await navigator.clipboard.writeText(urlWithRetro)
        toast.success('Invite link copied to clipboard!')
      }
    } catch {
      toast.error('Failed to create invite link')
    } finally {
      setIsInviting(false)
    }
  }

  // Past the lobby: on the way to the board (RetroInitializer).
  if (!retro || retro.phase !== 'lobby') return <div className="flex h-screen items-center justify-center"><Loader2 className="animate-spin" /></div>

  return (
    <div className="flex h-full flex-col items-center justify-center-safe gap-6 p-4 sm:gap-8 sm:p-8">
      <motion.div
        initial={{ opacity: 0, y: -20 }}
        animate={{ opacity: 1, y: 0 }}
        className="text-center"
      >
        <h1 className="text-4xl font-bold tracking-tight">{retro.name}</h1>
        <p className="text-muted-foreground mt-2">Waiting for everyone to join...</p>
      </motion.div>

      <LastTime />
      <div className={cn('grid w-full shrink-0 items-start gap-4 empty:hidden', twoQuestions ? 'lobby-pair max-w-3xl lg:max-w-5xl lg:grid-cols-2' : 'max-w-3xl')}>
        <MoodCheckIn />
        <OneWord />
      </div>

      {/* min-h-0 lets the card shrink to the screen, so a long participant list scrolls inside it. */}
      <Card className="w-full max-w-2xl min-h-56">
        <CardHeader className="flex flex-row items-center justify-between">
          <div>
            <CardTitle><ParticipantCount /></CardTitle>
            <CardDescription>{known ? 'People currently in the lobby' : 'People who have joined'}</CardDescription>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={handleInvite} disabled={isInviting}>
              {isInviting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <UserPlus className="mr-2 h-4 w-4" />}
              Invite
            </Button>
            {inviteUrl && (
              <Dialog>
                <DialogTrigger asChild>
                  <Button variant="outline" size="sm">
                    <QrCode className="h-4 w-4" />
                  </Button>
                </DialogTrigger>
                <DialogContent className="sm:max-w-xs">
                  <DialogHeader>
                    <DialogTitle>Scan to join</DialogTitle>
                  </DialogHeader>
                  <div className="flex flex-col items-center gap-4 py-4">
                    <div className="rounded-lg border p-4 bg-white">
                      <QRCode value={inviteUrl} size={200} />
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      className="w-full"
                      onClick={() => { navigator.clipboard.writeText(inviteUrl); toast.success('Copied!') }}
                    >
                      <Copy className="mr-2 h-3.5 w-3.5" />
                      Copy invite link
                    </Button>
                  </div>
                </DialogContent>
              </Dialog>
            )}
          </div>
        </CardHeader>
        <CardContent className="min-h-0 overflow-y-auto thin-scrollbar">
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4">
            {shownParticipants(retro, participants).filter(p => p.online || !known).map((p) => (
              <motion.div
                key={p.id}
                initial={{ scale: 0.8, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                className="flex flex-col items-center space-y-2 rounded-lg border p-4"
              >
                <Avatar className="h-12 w-12">
                  <AvatarFallback>{(p as ParticipantWithUser).users?.full_name?.[0] || p.guest_name?.[0] || 'U'}</AvatarFallback>
                </Avatar>
                <span className="text-sm font-medium text-center w-full">{(p as ParticipantWithUser).users?.full_name || (p as ParticipantWithUser).users?.email || p.guest_name || 'User'}</span>
                {known && p.online && <span className="h-2 w-2 rounded-full bg-green-500" />}
              </motion.div>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* Always within reach, however much there is to read above it. */}
      <div className="sticky bottom-0 z-10 -mb-4 flex w-full shrink-0 justify-center bg-background py-3 shadow-[0_-10px_10px_-2px_var(--background),0_4px_0_var(--background)] sm:-mb-8 sm:py-4">
      {isOwner ? (
        <PhaseControls
          retro={retro}
          isModerator
          size="lg"
          nextLabel={<><Play className="mr-2 h-4 w-4" />Start Retro</>}
          confirmTitle="Start the retro?"
          confirmDescription="Everyone in the lobby will be moved into the retro."
        />
      ) : (
        <div className="text-muted-foreground text-sm">
          Waiting for host to start the retro...
        </div>
      )}
      </div>
    </div>
  )
}
