'use client'

import { useRetroStore } from '@/lib/store/retro-store'
import { usePresenceStore } from '@/lib/store/presence-store'
import { Avatar, AvatarFallback, RemoteAvatarImage } from '@/components/ui/avatar'
import { ScrollArea } from '@/components/ui/scroll-area'
import { DockButton } from '@/components/retro/engagement/dock-button'
import { EngagementDock } from '@/components/retro/engagement/engagement-dock'
import { ParticipantCount } from '@/components/retro/participant-count'
import { isFormerMember, shownParticipants } from '@/lib/participants'
import { cn } from '@/lib/utils'
import { withTimeout } from '@/lib/with-timeout'
import { motion } from 'framer-motion'
import { parseRetroConfig } from '@/lib/schemas'
import { transferModerator } from '@/app/actions/retro'
import { createClient } from '@/lib/supabase/client'
import { showParticipants, useParticipantsDrawer } from '@/lib/store/participants-drawer'
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { Loader2, LogOut, Shield, Sun, Moon, Users, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useTheme } from 'next-themes'

type ParticipantWithUser = {
  id: string
  online: boolean
  guest_name: string | null
  users?: { full_name: string | null; avatar_url: string | null } | null
}

/** For the bar under the board, where the sidebar is a drawer. */
export function ParticipantsButton() {
  const { participants, retro } = useRetroStore()
  const presence = usePresenceStore((s) => s.presence)
  if (!retro) return null
  const shown = shownParticipants(retro, participants)
  return (
    <DockButton
      label="Participants"
      aria-label="Show participants"
      icon={<span className="flex items-center gap-1"><span className="text-xs font-bold leading-none text-foreground">{presence === 'synced' ? shown.filter(p => p.online).length : shown.length}</span><Users className="size-4" /></span>}
      onClick={() => showParticipants(true)}
    />
  )
}

export function ParticipantsSidebar() {
  const { participants, retro, votes } = useRetroStore()
  const { presence, presentUserIds } = usePresenceStore()
  const [currentUserId, setCurrentUserId] = useState<string | null>(null)
  const mobileOpen = useParticipantsDrawer((s) => s.open)
  // Another retro does not begin with the drawer of the last one.
  useEffect(() => () => showParticipants(false), [])
  const [leaveOpen, setLeaveOpen] = useState(false)
  const [isLeaving, setIsLeaving] = useState(false)
  const router = useRouter()
  const mounted = useSyncExternalStore(() => () => {}, () => true, () => false)
  const { theme, setTheme } = useTheme()

  useEffect(() => {
    let active = true
    createClient().auth.getUser().then(({ data }) => {
      if (active) setCurrentUserId(data.user?.id ?? null)
    })
    return () => {
      active = false
    }
  }, [])

  // Prevent hydration mismatch: store is empty on server but may have data on client
  if (!mounted || !retro) return null

  const isModerator = currentUserId && (retro.moderator_id ?? retro.created_by) === currentUserId
  // The moderator of a finished or archived retro does not change (migration 068).
  const isOver = retro.phase === 'summary' || !!retro.archived_at
  const shown = shownParticipants(retro, participants)
  const sortedParticipants = [...shown].sort(
    (a, b) => new Date(a.joined_at).getTime() - new Date(b.joined_at).getTime() || a.id.localeCompare(b.id)
  )

  // While disconnected nobody can tell who is online.
  const known = presence === 'synced'
  // The role only goes to somebody who is there right now.
  const isPresent = (userId: string | null): userId is string => !!userId && presentUserIds.includes(userId)

  const transfer = (newUserId: string) =>
    withTimeout(transferModerator(retro.id, newUserId), 30_000)
      .catch(() => ({ error: 'Could not hand over the moderator role. Check your connection.' }))

  const handleTransferModerator = async (newUserId: string) => {
    const result = await transfer(newUserId)
    if (result?.error) toast.error(result.error)
    else toast.success('Moderator transferred')
  }

  // Hand over explicitly so the session is never left without a moderator.
  const successor = isModerator && !isOver
    ? sortedParticipants.find(p => isPresent(p.user_id) && p.user_id !== currentUserId)
    : undefined
  const successorName = successor
    ? (successor as ParticipantWithUser).users?.full_name || successor.guest_name || 'another participant'
    : null

  const handleLeave = async () => {
    setIsLeaving(true)
    if (successor?.user_id) {
      const result = await transfer(successor.user_id)
      if (result?.error) {
        toast.error(result.error)
        setIsLeaving(false)
        return
      }
    }
    router.push('/dashboard')
  }

  const sidebarContent = (dock?: ReactNode) => (
    <>
      <div className="flex h-14 items-center justify-between border-b px-4">
        <span className="font-semibold leading-tight"><ParticipantCount /></span>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          >
            {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-9 w-9 lg:hidden"
            onClick={() => showParticipants(false)}
            aria-label="Close participants"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>
      </div>
      {/* The list is as wide as the panel: a long name is shortened, and the button after it stays in sight. */}
      <ScrollArea className="min-h-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:block!">
        <div className="space-y-2 p-4">
          {sortedParticipants.map((participant) => {
            const user = (participant as ParticipantWithUser).users
            const name = user?.full_name || participant.guest_name || (isFormerMember(retro, participant) ? 'Former member' : 'Anonymous')
            const avatarUrl = user?.avatar_url
            const initials = name.slice(0, 2).toUpperCase()

            const isCurrentMod = participant.user_id && (retro.moderator_id ?? retro.created_by) === participant.user_id
            const canTransfer = isModerator && !isOver && isPresent(participant.user_id) && participant.user_id !== currentUserId

            return (
              <motion.div
                key={participant.id}
                initial={{ opacity: 0, x: -20 }}
                animate={{ opacity: 1, x: 0 }}
                className={cn(
                  "group flex items-center gap-3 rounded-lg border p-2 text-sm transition-colors",
                  !known || participant.online ? 'bg-background shadow-sm' : 'opacity-50'
                )}
              >
                <div className="relative">
                  <Avatar className="h-8 w-8">
                    <RemoteAvatarImage src={avatarUrl || undefined} />
                    <AvatarFallback>{initials}</AvatarFallback>
                  </Avatar>
                  {known && participant.online && (
                    <span className="absolute bottom-0 right-0 h-2.5 w-2.5 rounded-full border-2 border-background bg-green-500" />
                  )}
                </div>
                <div className="flex flex-1 flex-col overflow-hidden">
                  <div className="flex items-center gap-1">
                    <span className="truncate font-medium leading-none">{name}</span>
                    {isCurrentMod && <span title="Moderator"><Shield className="h-3 w-3 shrink-0 text-primary" /></span>}
                  </div>
                  <span className="truncate text-xs text-muted-foreground">
                    {!known ? 'Status unknown' : participant.online ? 'Online' : 'Offline'}
                  </span>
                  {/* Only one's own: how many votes the others have left is not told while voting is secret. */}
                  {retro.phase === 'vote' && participant.user_id === currentUserId && (
                    <div className="mt-1 flex gap-0.5">
                      {Array.from({ length: parseRetroConfig(retro.config).voteLimit }).map((_, i) => {
                        const votesUsed = votes.filter(v => v.participant_id === participant.id).length
                        const votesRemaining = parseRetroConfig(retro.config).voteLimit - votesUsed
                        const isRemaining = i < votesRemaining
                        return (
                          <div
                            key={i}
                            className={cn(
                              'h-1.5 w-1.5 rounded-full',
                              isRemaining ? 'bg-primary' : 'bg-muted-foreground/30'
                            )}
                          />
                        )
                      })}
                    </div>
                  )}
                </div>
                {canTransfer && (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-6 w-6 shrink-0 text-muted-foreground opacity-0 group-hover:opacity-100 hover:text-primary"
                    aria-label={`Make ${name} moderator`}
                    onClick={() => handleTransferModerator(participant.user_id!)}
                  >
                    <Shield className="h-3 w-3" />
                  </Button>
                )}
              </motion.div>
            )
          })}
        </div>
      </ScrollArea>
      {dock}
      {retro.phase !== 'summary' && (
        <div className="border-t p-2">
          <Button
            variant="ghost"
            className="w-full justify-start gap-2 text-muted-foreground hover:text-destructive"
            onClick={() => setLeaveOpen(true)}
          >
            <LogOut className="h-4 w-4" />
            Leave session
          </Button>
        </div>
      )}
    </>
  )

  return (
    <>
      <Dialog open={leaveOpen} onOpenChange={setLeaveOpen}>
        <DialogContent showCloseButton={false} className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Leave session?</DialogTitle>
            <DialogDescription>
              {isModerator && successorName && `The moderator role will pass to ${successorName}. `}
              {isModerator && !isOver && !successorName && (known
                ? 'No one else is online, so you will remain the moderator. '
                : 'It is not known who else is online right now, so you will remain the moderator. ')}
              You can rejoin from the dashboard while the retro is active.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="flex-row gap-2 sm:justify-end">
            <Button variant="outline" onClick={() => setLeaveOpen(false)} disabled={isLeaving} className="flex-1 sm:flex-none">
              Cancel
            </Button>
            <Button variant="destructive" onClick={handleLeave} disabled={isLeaving} className="flex-1 sm:flex-none">
              {isLeaving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Leave
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Mobile overlay */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/50 lg:hidden"
          onClick={() => showParticipants(false)}
        />
      )}

      {/* Mobile drawer */}
      <div className={cn(
        "fixed inset-y-0 left-0 z-50 w-72 min-h-0 flex-col overflow-hidden border-r bg-background transition-transform duration-200 lg:hidden",
        mobileOpen ? 'flex translate-x-0' : 'hidden -translate-x-full'
      )}>
        {sidebarContent()}
      </div>

      {/* Desktop sidebar: only where three columns of cards still fit beside it (useIsWide) */}
      <div className="hidden min-h-0 w-64 shrink-0 flex-col overflow-hidden border-r bg-muted/30 lg:flex">
        {sidebarContent(<EngagementDock place="sidebar" />)}
      </div>
    </>
  )
}
