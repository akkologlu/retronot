/**
 * The page a retro is on in this phase. Linking to it directly saves the detour
 * over /retro/[id], which only looks up the phase and sends the browser on. If the
 * phase has moved on since, the retro itself still leads to the right page.
 */
export function retroPath(id: string, phase: string): string {
  const page = phase === 'lobby' || phase === 'summary' ? phase : 'board'
  return `/retro/${id}/${page}`
}
