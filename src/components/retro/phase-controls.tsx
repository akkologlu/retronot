'use client'

import { useState, type ComponentProps, type ReactNode } from 'react'
import { ArrowLeft, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { usePhaseMove, type Direction } from '@/hooks/use-phase-move'
import { reloadKeepingText } from '@/lib/kept-text'
import { sameVisit, type Visit } from '@/lib/phase-visit'
import { getPreviousPhase, NEXT_PHASE, PHASE_LABELS } from '@/lib/phases'

interface PhaseControlsProps {
  retro: Visit & { config: unknown }
  isModerator: boolean
  showBack?: boolean
  showNext?: boolean
  nextLabel?: ReactNode
  nextDisabled?: boolean
  nextVariant?: ComponentProps<typeof Button>['variant']
  nextClassName?: string
  size?: ComponentProps<typeof Button>['size']
  confirmTitle?: string
  confirmDescription?: string
}

// Moderator-only phase navigation. Every move goes through a confirmation
// dialog, and the request carries the visit the moderator was looking at so a
// repeated click can never skip a phase.
export function PhaseControls({
  retro,
  isModerator,
  showBack = true,
  showNext = true,
  nextLabel = 'Next Phase',
  nextDisabled = false,
  nextVariant,
  nextClassName,
  size,
  confirmTitle,
  confirmDescription,
}: PhaseControlsProps) {
  // The dialog belongs to the visit it was opened in: it stays open while the
  // move is in flight and closes by itself once the retro has left that visit,
  // even if it came back to the same phase.
  const [confirm, setConfirm] = useState<{ direction: Direction; from: Visit } | null>(null)
  // Locked until it is known what became of the move.
  const { isPending, overdue, submitted, move } = usePhaseMove(retro)

  // Another visit: drop the finished dialog so it never comes back if this
  // component outlives the move.
  if (confirm && !sameVisit(confirm.from, retro)) setConfirm(null)

  if (!isModerator) return null

  const direction = confirm?.direction ?? null
  const previousPhase = showBack ? getPreviousPhase(retro) : null
  const nextPhase = NEXT_PHASE[retro.phase]

  const openConfirm = (direction: Direction) => setConfirm({ direction, from: retro })
  const closeConfirm = () => { if (!isPending) setConfirm(null) }

  // The dialog stays open if the retro did not move, to try again or cancel.
  const handleConfirm = () => { if (direction && !isPending) void move(direction) }

  const handleReload = () => {
    if (!reloadKeepingText()) toast.error('Your unsent text could not be kept. Copy it before you reload the page.')
  }

  const dialogTitle = direction === 'back'
    ? `Go back to ${previousPhase ? PHASE_LABELS[previousPhase] : 'the previous phase'}?`
    : confirmTitle ?? `Move to ${nextPhase ? PHASE_LABELS[nextPhase] : 'the next phase'}?`
  const dialogDescription = direction === 'back'
    ? 'Everyone will be moved back to the previous phase. Cards, groups and votes are kept.'
    : confirmDescription ?? 'Everyone will be moved to the next phase.'

  return (
    <>
      {previousPhase && (
        <Button
          variant="ghost"
          size={size}
          onClick={() => openConfirm('back')}
          disabled={isPending}
          className="text-muted-foreground"
        >
          <ArrowLeft className="mr-2 h-4 w-4" />
          Back
        </Button>
      )}
      {showNext && nextPhase && (
        <Button
          variant={nextVariant}
          size={size}
          onClick={() => openConfirm('next')}
          disabled={nextDisabled || isPending}
          className={nextClassName}
        >
          {nextLabel}
        </Button>
      )}

      <Dialog open={confirm !== null} onOpenChange={(open) => { if (!open) closeConfirm() }}>
        <DialogContent showCloseButton={false} className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{dialogTitle}</DialogTitle>
            <DialogDescription>{dialogDescription}</DialogDescription>
          </DialogHeader>
          {submitted && !isPending && (
            <div role="alert" className="space-y-2 rounded-md border border-destructive/50 p-3 text-sm">
              <p>
                {overdue
                  ? 'The server has not answered the last phase change yet.'
                  : 'It is not certain what became of the last phase change.'}{' '}
                Closing this dialog does not cancel it: it may still take effect.
              </p>
              {overdue && (
                <>
                  <p>
                    Nothing new can be sent before the answer. Reloading the page ends the wait and shows
                    the current phase. If that is still this one, text you have not sent comes back.
                  </p>
                  <Button variant="outline" size="sm" onClick={handleReload}>Reload page</Button>
                </>
              )}
            </div>
          )}
          <DialogFooter className="flex-row gap-2 sm:justify-end">
            <Button variant="outline" onClick={closeConfirm} disabled={isPending} className="flex-1 sm:flex-none">
              {/* Only what was not sent can be cancelled. */}
              {submitted ? 'Close' : 'Cancel'}
            </Button>
            <Button onClick={handleConfirm} disabled={isPending} className="flex-1 sm:flex-none">
              {isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {direction === 'back' ? 'Go back' : 'Continue'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
