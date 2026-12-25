import { Suspense } from 'react'
import { createClient } from '@/lib/supabase/server'
import { loadRetro } from '@/lib/load-retro'
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import RetroInitializer from '@/components/retro/retro-initializer'
import { ParticipantsButton, ParticipantsSidebar } from '@/components/retro/participants-sidebar'
import { BesideSidebar, EngagementDock } from '@/components/retro/engagement/engagement-dock'
import { LiveLayer } from '@/components/retro/engagement/live-reactions'
import '@/components/retro/engagement/engagement.css'
import { RetroSkeleton } from '@/components/retro/retro-skeleton'
import { Logo } from '@/components/layout/logo'
import { NotificationListener } from '@/components/notifications/notification-listener'
import { pushConfig } from '@/lib/push/config'
import { JoinRetroCard } from '@/components/retro/join-retro-card'
import Link from 'next/link'
import { Button } from '@/components/ui/button'

export default async function RetroLayout({
  children,
  params,
}: {
  children: React.ReactNode
  params: Promise<{ id: string }>
}) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()

  const { id: retroId } = await params

  if (!user) {
    redirect(`/login?next=/retro/${retroId}`)
  }

  const publicKey = pushConfig()?.publicKey

  // loading.tsx only covers what is inside this layout. Without this boundary the
  // page before stays on screen until everything below has been read.
  return (
    <>
      <Suspense fallback={<RetroSkeleton />}>
        <Retro retroId={retroId} userId={user.id} userEmail={user.email || ''}>
          {children}
        </Retro>
      </Suspense>
      {publicKey && <NotificationListener userId={user.id} publicKey={publicKey} />}
    </>
  )
}

async function Retro({
  children,
  retroId,
  userId,
  userEmail,
}: {
  children: React.ReactNode
  retroId: string
  userId: string
  userEmail: string
}) {
  const result = await loadRetro(await createClient(), retroId, userId)

  if (result.status === 'not-found') {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-8 bg-background p-8 text-center">
        <Logo size="md" />
        <div className="space-y-2">
          <p className="text-8xl font-bold tracking-tighter text-primary/20">404</p>
          <h1 className="text-2xl font-semibold tracking-tight">Retro not found</h1>
          <p className="text-muted-foreground text-sm max-w-xs mx-auto">
            This retro may be finished or deleted, or you don&apos;t have access. Ask a member of the team for an invite link.
          </p>
        </div>
        <Button asChild>
          <Link href="/dashboard">Back to dashboard</Link>
        </Button>
      </div>
    )
  }

  // If user is not a team member, show the join page
  if (result.status === 'not-a-member') {
    async function joinRetro() {
      'use server'
      const supabase = await createClient()
      await supabase.rpc('join_team_via_retro', { p_retro_id: retroId })
      // The browser keeps this layout, and with it the join card, across a redirect
      // below the same address unless it is told that the layout is out of date.
      revalidatePath(`/retro/${retroId}`, 'layout')
      redirect(`/retro/${retroId}`)
    }

    return (
      <div className="flex min-h-screen items-center justify-center bg-muted/20 p-4">
        <form action={joinRetro}>
          <JoinRetroCard teamName={result.teamName} userEmail={userEmail} />
        </form>
      </div>
    )
  }

  return (
    <div className="flex h-dvh flex-col bg-background">
      <RetroInitializer
        retro={result.retro}
        participants={result.participants}
        cards={result.cards}
        groups={result.groups}
        votes={result.votes}
        actionItems={result.actionItems}
        userId={userId}
      />
      <div className="group/retro flex flex-1 overflow-hidden">
        <ParticipantsSidebar />
        <BesideSidebar />
        <main id="main-content" className="flex-1 overflow-auto">
          {children}
        </main>
      </div>
      <EngagementDock place="bar" lead={<ParticipantsButton />} />
      <LiveLayer />
    </div>
  )
}
