'use client'

import { useEffect, useRef, useState } from 'react'
import { EyeOff, Loader2, User } from 'lucide-react'
import { Avatar, AvatarFallback, RemoteAvatarImage } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'

/** Who wrote it. `appears`: the name has just been made known, and comes out of a silhouette. */
export function AuthorName({ name, avatarUrl, appears }: { name: string; avatarUrl?: string | null; appears?: boolean }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5" data-testid="card-author" data-appears={appears || undefined}>
      <span className="relative size-4 shrink-0">
        {appears && <User className="author-shape absolute inset-0 size-4 text-amber-700" aria-hidden="true" />}
        <Avatar className="author-face size-4">
          <RemoteAvatarImage src={avatarUrl ?? undefined} />
          <AvatarFallback className="text-[10px]">{name[0]?.toUpperCase() ?? '?'}</AvatarFallback>
        </Avatar>
      </span>
      <span className="author-name truncate text-xs font-medium text-amber-700">{name}</span>
    </span>
  )
}

/** Tells apart a name that was here when the card came up from one that is made known now. */
export function useAppears(shown: boolean) {
  const [first] = useState(shown)
  return shown && !first
}

/**
 * For the author only, on a card that is being discussed. Nothing is sent before the
 * second step, which says who will see the name and for how long.
 */
export function RevealMyself({ name, onReveal, onKeep }: {
  name: string | null
  /** For this discussion. Resolves to what went wrong. Without it (a database that cannot do that) only for good. */
  onReveal?: () => Promise<string | null>
  /** For good, also in the summary. */
  onKeep: () => Promise<string | null>
}) {
  const [open, setOpen] = useState(false)
  const [keep, setKeep] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const here = useRef(true)
  useEffect(() => { here.current = true; return () => { here.current = false } }, [])

  const change = (next: boolean) => {
    if (busy) return
    setOpen(next)
    if (next) { setKeep(false); setProblem(null) }
  }
  const confirm = async () => {
    setBusy(true)
    setProblem(null)
    const wrong = await (keep || !onReveal ? onKeep() : onReveal())
    if (!here.current) return
    setBusy(false)
    setProblem(wrong)
    if (!wrong) setOpen(false)
  }

  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm" className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground pointer-coarse:h-9">
          <EyeOff className="mr-1 size-3" />
          Reveal myself
        </Button>
      </DialogTrigger>
      <DialogContent showCloseButton={false} className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Show that you wrote this card?</DialogTitle>
          <DialogDescription>
            Everyone in this retro will see {name ? <>your name, <strong className="font-medium text-foreground">{name}</strong>,</> : 'your name'} on this card{onReveal ? ' until this discussion ends. People can remember it afterwards.' : ", also in the summary. This can't be undone."}
          </DialogDescription>
        </DialogHeader>
        {onReveal && <Label className="flex items-start gap-2 text-sm font-normal leading-snug">
          <Checkbox checked={keep} onCheckedChange={(on) => setKeep(on === true)} className="mt-0.5" />
          <span>Also keep my name on the card afterwards, in the summary. This can&apos;t be undone.</span>
        </Label>}
        {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
        <DialogFooter className="flex-row gap-2 sm:justify-end">
          <Button variant="outline" onClick={() => change(false)} disabled={busy} className="flex-1 sm:flex-none">Cancel</Button>
          <Button onClick={confirm} disabled={busy} className="flex-1 sm:flex-none">
            {busy && <Loader2 className="mr-2 size-4 animate-spin" />}
            Show my name
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
