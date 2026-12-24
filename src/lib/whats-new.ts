/**
 * What the "What's new" window tells, once per account. For the next announcement
 * change the id, the date and the features; the scenes are in
 * src/components/whats-new/scenes.tsx.
 */
export const NEWS = {
  id: '2026-12',
  label: 'December update',
  /** The day it goes live. Accounts made later know nothing else, so nothing is new to them. */
  since: '2026-12-24T00:00:00Z',
  features: [
    {
      scene: 'notify',
      title: 'Get notified about new retros',
      text: 'Know when a teammate starts a retrospective, even when RetroNot is closed.',
    },
    {
      scene: 'actions',
      title: 'Follow up on action items',
      text: 'Review what’s still open from your last retro before you start writing.',
    },
    {
      scene: 'votes',
      title: 'Faster retros',
      text: 'Retros open quicker, and everyone sees your votes almost at once.',
    },
    {
      scene: 'leave',
      title: 'Leave when you need to',
      text: 'There’s a leave button now. If the moderator leaves, someone else takes over.',
    },
  ],
} as const

export type Feature = (typeof NEWS.features)[number]
export type SceneName = Feature['scene']

/** In the account and not in the browser, so that nobody sees it again on the next device. */
export const SEEN_KEY = 'whats_new_seen'

export function hasNews(user: { created_at: string; user_metadata?: Record<string, unknown> }): boolean {
  return Date.parse(user.created_at) < Date.parse(NEWS.since) && user.user_metadata?.[SEEN_KEY] !== NEWS.id
}
