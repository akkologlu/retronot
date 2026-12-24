'use client'

import { useEffect, useState } from 'react'
import { ArrowRight } from 'lucide-react'
import { toast } from 'sonner'
import { PhaseControls } from '@/components/retro/phase-controls'
import PreviousActionItems from '@/components/retro/previous-action-items'
import { CarriedActionItems } from '@/components/retro/carried-action-items'
import { resolvePreviousActionItem } from '@/app/actions/retro'
import { mergeReviewDecisions, type Decision } from '@/lib/action-review'
import { parseRetroConfig } from '@/lib/schemas'
import { refusalText } from '@/lib/refusal'
import { saveDueDate } from '@/lib/store/due-date-writes'
import { useRetroStore } from '@/lib/store/retro-store'
import { createClient } from '@/lib/supabase/client'
import { Database } from '@/types/supabase'

type ParticipantWithUser = Database['public']['Tables']['retro_participants']['Row'] & {
  users?: { full_name: string | null; email: string | null } | null
}

/** The retro on screen, if it is still the one a request was sent for. */
const currentRetro = (retroId: string) => {
  const { retro } = useRetroStore.getState()
  return retro?.id === retroId ? retro : null
}

export default function ReviewPhase() {
  const { retro, setRetro, actionItems, participants, addActionItem, removeActionItem } = useRetroStore()
  const [userId, setUserId] = useState<string | null>(null)
  // The retro a decision is being saved for: another retro is not blocked by it.
  const [resolvingFor, setResolvingFor] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    createClient().auth.getUser().then(({ data }) => {
      if (!cancelled) setUserId(data.user?.id ?? null)
    })
    return () => { cancelled = true }
  }, [])

  if (!retro) return null

  const retroId = retro.id
  const isResolving = resolvingFor === retroId
  const review = parseRetroConfig(retro.config).previousActionReview
  const isModerator = !!userId && (retro.moderator_id ?? retro.created_by) === userId
  const total = review?.items.length ?? 0
  const pendingCount = review?.items.filter(i => i.status === 'pending').length ?? 0
  const carriedItems = actionItems.filter(item => item.carried_over_from)

  const handleResolve = async (itemId: string, decision: Decision) => {
    setResolvingFor(retroId)
    try {
      const result = await resolvePreviousActionItem(retroId, itemId, decision)
      const latest = currentRetro(retroId)
      if (!latest) return
      // A refused decision can bring news too: the outcome already on record.
      const config = mergeReviewDecisions(latest.config, result.config)
      if (config !== latest.config) setRetro({ ...latest, config })
      if (result.error) toast.error(result.error)
    } catch {
      // The answer was lost. Deciding again is safe.
      if (currentRetro(retroId)) toast.error('Failed to update action item')
    } finally {
      setResolvingFor(current => (current === retroId ? null : current))
    }
  }

  const handleDueDateChange = (id: string, dueDate: string | null) => {
    const item = actionItems.find(i => i.id === id)
    if (item) saveDueDate(item, dueDate)
  }

  const handleDeleteActionItem = async (id: string) => {
    const item = actionItems.find(i => i.id === id)
    if (!item) return
    removeActionItem(id)
    const { data, error } = await createClient().from('action_items').delete().eq('id', id).select('id')
    if ((error || !data?.length) && currentRetro(retroId)) {
      // If it is really gone, the next sync removes it again.
      addActionItem(item)
      toast.error(refusalText(error, 'Failed to delete action item'))
    }
  }

  const getParticipantName = (participantUserId: string | null) => {
    if (!participantUserId) return null
    const p = (participants as ParticipantWithUser[]).find(p => p.user_id === participantUserId)
    return p?.users?.full_name || p?.users?.email || null
  }

  return (
    <div className="flex min-h-full flex-col items-center p-6 max-w-3xl mx-auto w-full">
      <div className="w-full mb-6">
        <h2 className="text-3xl font-bold">Previous Action Items</h2>
        <p className="text-muted-foreground mt-1">
          Review what the team committed to last time before starting this retro.
        </p>
      </div>

      {review && (
        <div className="w-full">
          <PreviousActionItems
            review={review}
            isHost={isModerator}
            isBusy={isResolving}
            onResolve={handleResolve}
          />
        </div>
      )}

      {carriedItems.length > 0 && (
        <div className="w-full mt-4">
          <CarriedActionItems
            items={carriedItems}
            isModerator={isModerator}
            getAssigneeName={getParticipantName}
            onDueDateChange={handleDueDateChange}
            onDelete={handleDeleteActionItem}
          />
        </div>
      )}

      {isModerator ? (
        <div className="mt-6 flex flex-col items-center gap-2">
          <PhaseControls
            retro={retro}
            isModerator={isModerator}
            size="lg"
            nextLabel={<><ArrowRight className="mr-2 h-4 w-4" />Continue to Writing</>}
            nextDisabled={pendingCount > 0 || isResolving}
          />
          <p className="text-sm text-muted-foreground">
            {total - pendingCount} of {total} reviewed
          </p>
        </div>
      ) : (
        <p className="mt-6 text-sm text-muted-foreground animate-pulse">
          Waiting for moderator to review the action items...
        </p>
      )}
    </div>
  )
}
