'use client'

import { useRef, useState } from 'react'
import { Loader2, Plus, X } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { createClient } from '@/lib/supabase/client'
import { startPoll } from '@/lib/engagement/actions'
import { ANSWERS_NOTE, POLL_OPTION_MAX, POLL_OPTIONS_MAX, POLL_OPTIONS_MIN, POLL_PRESETS, POLL_QUESTION_MAX } from '@/lib/engagement/catalog'

const CUSTOM = POLL_PRESETS[POLL_PRESETS.length - 1]

/** What was typed stays when the dialog is closed, until the poll has started. */
export function PollDialog({ retroId, open, onOpenChange }: { retroId: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const [preset, setPreset] = useState<string>(CUSTOM.name)
  const [question, setQuestion] = useState('')
  const [options, setOptions] = useState<string[]>([...CUSTOM.options])
  const [starting, setStarting] = useState(false)
  // The same poll until it is known to have started: trying again never starts two.
  const id = useRef<string>(undefined)

  const filled = options.map((o) => o.trim()).filter(Boolean)
  const repeated = new Set(filled.map((o) => o.toLowerCase())).size !== filled.length
  const problem = repeated ? 'Two options are the same.' : null
  const ready = !!question.trim() && filled.length >= POLL_OPTIONS_MIN && !repeated

  const reset = () => {
    id.current = undefined
    setPreset(CUSTOM.name)
    setQuestion('')
    setOptions([...CUSTOM.options])
  }

  const start = async () => {
    if (!ready || starting) return
    setStarting(true)
    id.current ??= crypto.randomUUID()
    const result = await startPoll(createClient(), retroId, id.current, question.trim(), filled)
    setStarting(false)
    if ('problem' in result) return void toast.error(result.problem)
    reset()
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
        <form onSubmit={(e) => { e.preventDefault(); void start() }} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Quick poll</DialogTitle>
            <DialogDescription>Everyone can answer once. {ANSWERS_NOTE}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Start from">
            {POLL_PRESETS.map((p) => (
              <button
                key={p.name}
                type="button"
                aria-pressed={preset === p.name}
                onClick={() => {
                  // A question of one's own is kept; one that came with a preset is not.
                  const own = question.trim() && !POLL_PRESETS.some((x) => x.question === question)
                  setPreset(p.name)
                  if (!own) setQuestion(p.question)
                  setOptions([...p.options])
                }}
                className={cn(
                  'min-h-8 rounded-full border px-3 text-xs font-medium outline-none transition-colors hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50',
                  preset === p.name && 'border-primary bg-primary/10 text-primary hover:bg-primary/15 dark:text-foreground',
                )}
              >
                {p.name}
              </button>
            ))}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="poll-question">Question</Label>
            <Input id="poll-question" value={question} maxLength={POLL_QUESTION_MAX} placeholder="What do you want to know?" autoComplete="off" aria-describedby="poll-care" onChange={(e) => setQuestion(e.target.value)} />
            <p id="poll-care" className="text-xs text-muted-foreground">Avoid including personal or sensitive information in poll questions and answers.</p>
          </div>
          <fieldset className="space-y-1.5">
            <legend className="mb-1.5 text-sm font-medium leading-none">Options</legend>
            {options.map((option, i) => (
              <div key={i} className="flex gap-1.5">
                <Input
                  aria-label={`Option ${i + 1}`}
                  value={option}
                  maxLength={POLL_OPTION_MAX}
                  placeholder={`Option ${i + 1}`}
                  autoComplete="off"
                  onChange={(e) => setOptions(options.map((o, k) => (k === i ? e.target.value : o)))}
                />
                {options.length > POLL_OPTIONS_MIN && (
                  <Button type="button" variant="ghost" size="icon" aria-label={`Remove option ${i + 1}`} onClick={() => setOptions(options.filter((_, k) => k !== i))}>
                    <X />
                  </Button>
                )}
              </div>
            ))}
            <div className="flex min-h-8 items-center justify-between gap-2">
              {options.length < POLL_OPTIONS_MAX
                ? <Button type="button" variant="ghost" size="sm" onClick={() => setOptions([...options, ''])}><Plus /> Add option</Button>
                : <span className="text-xs text-muted-foreground">Up to {POLL_OPTIONS_MAX} options</span>}
              <span role="alert" className="text-xs text-destructive dark:text-red-400">{problem}</span>
            </div>
          </fieldset>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={!ready || starting}>{starting && <Loader2 className="animate-spin" />}Start poll</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
