'use client'

import { useCallback, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { BarChart3, Heart, SlidersHorizontal, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Switch } from '@/components/ui/switch'
import { useRetroStore } from '@/lib/store/retro-store'
import { setPlayfulPref, usePlayfulPrefs } from '@/lib/engagement/prefs'
import { useEngagementStore } from '@/lib/engagement/store'
import { liveReactionsOn } from '@/lib/engagement/flags'
import { DockButton } from './dock-button'
import { LivePicker } from './live-reactions'
import { MoodGlance, MoodResults } from './mood-results'
import { PollDialog } from './poll-dialog'
import { PollPanel } from './poll-panel'

function useWidth(min: number, unknown: boolean) {
  const query = `(min-width: ${min}px)`
  const subscribe = useCallback((listener: () => void) => {
    const list = window.matchMedia?.(query)
    list?.addEventListener('change', listener)
    return () => list?.removeEventListener('change', listener)
  }, [query])
  return useSyncExternalStore(subscribe, () => window.matchMedia?.(query).matches ?? unknown, () => unknown)
}
/** Below this width (lg) the sidebar is a drawer: next to it, three columns of cards would break the words. */
export const useIsWide = () => useWidth(1024, true)

/** A column between the sidebar and the board, empty most of the time. The board makes room for it: nothing is covered. */
export const BesideSidebar = () => <div id="beside-sidebar" className="contents" />

/**
 * The playful controls of a running retro, in one place: in the sidebar, or in a
 * bar under the board where the sidebar is a drawer. Never on top of the board.
 */
export function EngagementDock({ place, lead }: {
  place: 'sidebar' | 'bar'
  /** First in the bar, which is there in every phase because of it. */
  lead?: ReactNode
}) {
  const wide = useIsWide()
  const phase = useRetroStore((s) => s.retro?.phase)
  const archived = useRetroStore((s) => !!s.retro?.archived_at)
  if (wide !== (place === 'sidebar') || !phase) return null
  if (phase === 'lobby' || phase === 'summary' || archived) return lead ? <div className="flex shrink-0 justify-center border-t bg-background p-1">{lead}</div> : null
  return <Dock place={place} lead={lead} />
}

function Dock({ place, lead }: { place: 'sidebar' | 'bar'; lead?: ReactNode }) {
  const retroId = useRetroStore((s) => s.retro!.id)
  const isModerator = useRetroStore((s) => !!s.userId && (s.retro!.moderator_id ?? s.retro!.created_by) === s.userId)
  const polls = useEngagementStore((s) => s.polls)
  const mood = useEngagementStore((s) => s.mood)
  const [creating, setCreating] = useState(false)

  // The panel shows the last poll: by itself while it is open and when it closes,
  // otherwise when asked. What was put away stays away until something new happens.
  const poll = polls?.at(-1)
  const state = poll ? `${poll.id}:${poll.open ? 'open' : 'closed'}` : null
  const [away, setAway] = useState<string | null | undefined>(undefined)
  if (away === undefined && polls) setAway(poll && !poll.open ? state : null)
  const showPoll = !!poll && away !== undefined && away !== state

  const newPoll = () => setCreating(true)
  const inBar = place === 'bar'
  // Three columns of cards still fit next to it from this width on.
  const roomBeside = useWidth(1360, false)
  const beside = !inBar && roomBeside && showPoll ? document.getElementById('beside-sidebar') : null
  const panel = showPoll && (
    <PollPanel
      poll={poll}
      isModerator={isModerator}
      onDismiss={() => setAway(state)}
      onNew={newPoll}
      className={beside
        ? 'max-h-full overflow-y-auto rounded-xl border shadow-sm'
        : inBar
          ? 'absolute inset-x-2 bottom-full z-30 mb-2 max-h-[60dvh] overflow-y-auto rounded-xl border shadow-lg'
          : 'max-h-[55vh] overflow-y-auto border-b'}
    />
  )

  const moodNews = useEngagementStore((s) => s.moodNews)
  const isWriting = useRetroStore((s) => s.retro!.phase === 'write')
  const showMood = moodNews && isWriting && !!mood?.counts && !(inBar && showPoll)

  return (
    <div className={cn('relative shrink-0 border-t bg-background', !inBar && 'bg-transparent')} data-testid="engagement-dock">
      <span className="sr-only" aria-live="polite">{showPoll && poll.open ? `New poll: ${poll.question}` : ''}</span>
      {beside
        ? createPortal(<aside data-poll-beside className="w-[352px] shrink-0 border-r bg-muted/20 p-3">{panel}</aside>, beside)
        : panel}
      {showMood && (
        <section aria-label="Team Mood" data-testid="mood-news" className="border-b bg-card px-3 pb-3 pt-1.5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold">Team Mood</h3>
            <Button variant="ghost" size="icon" className="-mr-2 size-8 text-muted-foreground" aria-label="Hide Team Mood" onClick={() => useEngagementStore.setState({ moodNews: false })}><X /></Button>
          </div>
          <MoodGlance mood={mood} />
        </section>
      )}
      <div className={cn('flex items-center gap-0.5 p-1', inBar && 'justify-around')} role="group" aria-label="Reactions and polls">
        {lead}
        {liveReactionsOn() && <LivePicker />}
        {polls && (poll || isModerator) && (
          <DockButton
            label="Poll"
            icon={<BarChart3 className="size-4" />}
            badge={!!poll?.open && !poll.mine && !showPoll}
            aria-expanded={showPoll || creating}
            onClick={() => (poll ? setAway(showPoll ? state : null) : newPoll())}
          />
        )}
        {!!mood && !mood.open && mood.answered > 0 && (
          <Popover>
            <PopoverTrigger asChild><DockButton label="Mood" icon={<Heart className="size-4" />} /></PopoverTrigger>
            <PopoverContent side="top" align="start" collisionPadding={8} className="w-64 p-3">
              <h3 className="mb-3 text-sm font-semibold">Team Mood</h3>
              <MoodResults mood={mood} />
            </PopoverContent>
          </Popover>
        )}
        <DisplaySettings />
      </div>
      {isModerator && <PollDialog retroId={retroId} open={creating} onOpenChange={setCreating} />}
    </div>
  )
}

function DisplaySettings() {
  const { plainCards, liveReactions, still } = usePlayfulPrefs()
  return (
    <Popover>
      <PopoverTrigger asChild><DockButton label="Display" icon={<SlidersHorizontal className="size-4" />} /></PopoverTrigger>
      <PopoverContent side="top" align="end" collisionPadding={8} className="w-64 space-y-3 p-3">
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor="show-designs">Card moods</Label>
          <Switch id="show-designs" checked={!plainCards} onCheckedChange={(on) => setPlayfulPref({ plainCards: !on })} />
        </div>
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor="show-motion">Moving text</Label>
          <Switch id="show-motion" checked={!still} onCheckedChange={(on) => setPlayfulPref({ still: !on })} />
        </div>
        {liveReactionsOn() && (
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor="show-live">Live reactions of others</Label>
            <Switch id="show-live" checked={liveReactions} onCheckedChange={(on) => setPlayfulPref({ liveReactions: on })} />
          </div>
        )}
        <p className="text-xs text-muted-foreground">Only for you, in this browser.</p>
      </PopoverContent>
    </Popover>
  )
}
