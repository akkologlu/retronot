'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useRetroStore } from '@/lib/store/retro-store'
import ReviewPhase from '@/components/retro/phases/review-phase'
import WritePhase from '@/components/retro/phases/write-phase'
import GroupPhase from '@/components/retro/phases/group-phase'
import VotePhase from '@/components/retro/phases/vote-phase'
import DiscussPhase from '@/components/retro/phases/discuss-phase'
import { PhaseTransitionOverlay } from '@/components/retro/phase-transition-overlay'
import { Loader2 } from 'lucide-react'
import { revealBoard } from '@/lib/engagement/reveal'
import { sawVotingEnd } from '@/lib/engagement/vote-reveal'
import { PHASE_ORDER, type Phase as RetroPhase } from '@/lib/phases'
import { AnimatePresence, motion } from 'framer-motion'

type Phase = 'review' | 'write' | 'group' | 'vote' | 'discuss' | 'summary'

function PhaseComponent({ phase, onRevealed }: { phase: string; onRevealed?: () => void }) {
  switch (phase) {
    case 'review': return <ReviewPhase />
    case 'write': return <WritePhase />
    case 'group': return <GroupPhase />
    case 'vote': return <VotePhase onRevealed={onRevealed} />
    case 'discuss': return <DiscussPhase />
    // On the way to the page of this phase (RetroInitializer).
    case 'lobby':
    case 'summary': return <div className="flex h-full items-center justify-center"><Loader2 className="animate-spin" /></div>
    default: return <div>Unknown phase: {phase}</div>
  }
}

export default function RetroBoardPage() {
  const { retro } = useRetroStore()
  const prevPhaseRef = useRef<string | null>(null)
  const [overlay, setOverlay] = useState<{ phase: Phase; direction: 'forward' | 'back' } | null>(null)
  // Voting has just ended, while this page was open: the board stays for a moment and shows
  // the totals. The retro is in the discussion already. Once per end of voting, and only
  // for who saw it; decided in the same render, so that no other screen comes in between.
  const [visit, setVisit] = useState({ phase: retro?.phase, start: retro?.phase_started_at })
  const [revealing, setRevealing] = useState(false)
  if (visit.phase !== retro?.phase || visit.start !== retro?.phase_started_at) {
    setVisit({ phase: retro?.phase, start: retro?.phase_started_at })
    setRevealing(visit.phase === 'vote' && retro?.phase === 'discuss' && sawVotingEnd(retro.phase_started_at))
  }
  // Writing has just ended, while this page was open: the designs of the cards come up
  // once, when they can be seen.
  const toReveal = useRef(false)

  useEffect(() => {
    const current = retro?.phase
    if (!current) return

    if (prevPhaseRef.current === null) {
      // First load: show overlay when arriving from the lobby (lobby → review or write)
      if (current === 'review' || current === 'write') {
        setOverlay({ phase: current as Phase, direction: 'forward' }) // eslint-disable-line react-hooks/set-state-in-effect
      }
    } else if (prevPhaseRef.current === 'vote' && current === 'discuss') {
      setOverlay(null) // the results are the way from one to the other
    } else if (prevPhaseRef.current !== current) {
      const movedBack =
        PHASE_ORDER.indexOf(current) < PHASE_ORDER.indexOf(prevPhaseRef.current as RetroPhase)
      setOverlay({ phase: current as Phase, direction: movedBack ? 'back' : 'forward' })
    }
    toReveal.current = prevPhaseRef.current === 'write' && current === 'group'
    prevPhaseRef.current = current
  }, [retro?.phase])

  const endOverlay = () => {
    setOverlay(null)
    if (toReveal.current) revealBoard()
    toReveal.current = false
  }

  const endReveal = useCallback(() => setRevealing(false), [])

  if (!retro) return <div className="flex h-full items-center justify-center"><Loader2 className="animate-spin" /></div>

  const shown = revealing ? 'vote' : retro.phase

  return (
    <>
      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={shown}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.25, ease: 'easeInOut' }}
          className="h-full"
          layoutRoot
        >
          <PhaseComponent phase={shown} onRevealed={revealing ? endReveal : undefined} />
        </motion.div>
      </AnimatePresence>

      <AnimatePresence>
        {overlay && (
          <PhaseTransitionOverlay
            phase={overlay.phase}
            direction={overlay.direction}
            onDone={endOverlay}
          />
        )}
      </AnimatePresence>
    </>
  )
}
