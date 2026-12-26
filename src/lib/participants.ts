type Entry = { user_id: string | null; users?: unknown }
type Retro = { team_id: string | null; phase: string; archived_at: string | null }

/** Finished or archived: it is only looked at, and nobody becomes a participant any more (migration 083). */
export const isClosed = (retro: Pick<Retro, 'phase' | 'archived_at'>) => retro.phase === 'summary' || !!retro.archived_at

/**
 * Took part and is no longer in the team. The entry stays, so that the retro keeps its
 * numbers (migration 074), but the profile cannot be read any more: `users` is null.
 * It is missing, not null, in rows that came without it, as those of the change feed.
 */
export const isFormerMember = (retro: Pick<Retro, 'team_id'> | null, p: Entry) =>
  !!retro?.team_id && !!p.user_id && p.users === null

/** Everybody who took part, once a retro is over; before that, only who still can. */
export function shownParticipants<P extends Entry>(retro: Retro | null, participants: P[]): P[] {
  if (!retro || isClosed(retro)) return participants
  return participants.filter((p) => !isFormerMember(retro, p))
}
