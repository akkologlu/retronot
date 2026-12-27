import { Vote } from 'lucide-react'

const Shell = ({ children, ...props }: React.ComponentProps<'span'>) => (
  <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md bg-primary/10 px-2 py-1 text-xs font-semibold tabular-nums text-primary dark:text-foreground" {...props}>
    <Vote className="h-4 w-4" aria-hidden="true" />
    {children}
  </span>
)
const word = (count: number) => (count === 1 ? 'vote' : 'votes')

/**
 * Votes decide what is discussed. They look different from reactions, which decide nothing.
 * `count`: what everybody knows. `counting`: on the voting board, where the total is a secret
 * until voting ends and is then written into its place by the reveal, from zero.
 */
export function VoteTotal(props: { count: number } | { counting: number | undefined }) {
  if ('count' in props) return <Shell>{props.count} {word(props.count)}</Shell>
  const { counting: total } = props
  if (total === undefined) return (
    <Shell title="Totals are shown when voting ends">
      <span aria-hidden="true">?</span>
      <span className="sr-only">Total hidden until voting ends</span>
    </Shell>
  )
  return (
    // Without the word: the number takes the place of the question mark, and no card grows.
    <Shell>
      {/* Its text belongs to the reveal: React has set it once and does not touch it again. */}
      <span data-count className="inline-block text-center" style={{ minWidth: `${String(total).length}ch` }} aria-hidden="true">0</span>
    </Shell>
  )
}
