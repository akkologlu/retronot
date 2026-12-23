import { cn } from '@/lib/utils'

const Bar = ({ className }: { className: string }) => <div className={cn('rounded-md bg-muted', className)} />

/** The part next to the participants, while the page of a phase loads. */
export function RetroContentSkeleton() {
  return (
    <div role="status" data-slot="retro-content-skeleton" className="flex h-full flex-col gap-6 p-6">
      <span className="sr-only">Loading retro...</span>
      <div className="flex animate-pulse items-center justify-between motion-reduce:animate-none">
        <div className="space-y-2">
          <Bar className="h-7 w-48" />
          <Bar className="h-4 w-64 max-w-full" />
        </div>
        <Bar className="h-9 w-28" />
      </div>
      <div className="grid flex-1 animate-pulse gap-6 motion-reduce:animate-none md:grid-cols-3">
        {[0, 1, 2].map((column) => (
          <div key={column} className={cn('space-y-4 rounded-lg border bg-muted/30 p-4', column > 0 && 'hidden md:block')}>
            <Bar className="h-5 w-24" />
            <Bar className="h-20 w-full" />
            <Bar className="h-20 w-full" />
          </div>
        ))}
      </div>
    </div>
  )
}

/** The whole screen, while the retro itself is being read. */
export function RetroSkeleton() {
  return (
    <div data-slot="retro-skeleton" className="flex h-screen bg-background">
      <div className="hidden w-64 flex-col border-r bg-card md:flex">
        <div className="flex h-14 items-center border-b px-4">
          <Bar className="h-5 w-28 animate-pulse motion-reduce:animate-none" />
        </div>
        <div className="animate-pulse space-y-4 p-4 motion-reduce:animate-none">
          {[0, 1, 2].map((person) => (
            <div key={person} className="flex items-center gap-3">
              <div className="h-8 w-8 rounded-full bg-muted" />
              <Bar className="h-4 w-28" />
            </div>
          ))}
        </div>
      </div>
      <main id="main-content" className="flex-1 overflow-hidden">
        <RetroContentSkeleton />
      </main>
    </div>
  )
}
