/**
 * What the "What's new" window tells, once per account. For the next announcement
 * change the id, the date, the words and the features; the scenes are in
 * src/components/whats-new/scenes.tsx.
 */
export const NEWS = {
  id: '2026-12-fun',
  label: 'December update',
  title: 'Make your retros more fun!',
  lead: 'Small, optional extras for your next retrospective.',
  /** When it goes live. Accounts made later know nothing else, so nothing is new to them. */
  since: '2026-12-31T00:00:00Z',
  features: [
    { scene: 'mood', title: 'Mood check-in', text: 'Answer “How did this sprint feel?” before you start. Results are shown only when at least three people respond.' },
    { scene: 'designs', title: 'Card moods', text: 'Pick one of eight looks for a card. Everyone sees it when writing ends.' },
    { scene: 'live', title: 'Live reactions', text: 'Send a little applause across everyone’s screen.' },
    { scene: 'reactions', title: 'Card reactions', text: 'Ten emoji and twelve tiny animations. Everyone sees the totals.' },
    { scene: 'polls', title: 'Quick polls', text: 'Ask “Ready to move on?”. Results are shown only when at least three people respond.' },
  ],
} as const

export type Feature = (typeof NEWS.features)[number]
export type SceneName = Feature['scene']

/** In the account and not in the browser, so that nobody sees it again on the next device. */
export const SEEN_KEY = 'whats_new_seen'

export function hasNews(user: { created_at: string; user_metadata?: Record<string, unknown> }): boolean {
  return Date.parse(user.created_at) < Date.parse(NEWS.since) && user.user_metadata?.[SEEN_KEY] !== NEWS.id
}
