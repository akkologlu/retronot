import { Vote } from 'lucide-react'

/** Votes decide what is discussed. They look different from reactions, which decide nothing. */
export const VoteTotal = ({ count }: { count: number }) => (
  <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md bg-primary/10 px-2 py-1 text-xs font-semibold tabular-nums text-primary dark:text-foreground">
    <Vote className="h-4 w-4" aria-hidden="true" />
    {count} {count === 1 ? 'vote' : 'votes'}
  </span>
)
