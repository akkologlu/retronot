import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/types/supabase'
import { readThemedCards, withoutSecretVotes } from '@/lib/board-cards'
import { isClosed } from '@/lib/participants'

type Client = SupabaseClient<Database, 'public'>

type Tables = Database['public']['Tables']
type Row<T extends keyof Tables> = Tables[T]['Row']
type RetroWithRows = Row<'retros'> & {
  retro_participants: (Row<'retro_participants'> & { users: Row<'users'> | null })[]
  retro_groups: Row<'retro_groups'>[]
  retro_votes: Row<'retro_votes'>[]
  action_items: Row<'action_items'>[]
}

// One request for the retro and its rows: with one for each table the slowest of them,
// often one that has to open a connection first, decided when the board shows. The
// cards come from board_cards(), which leaves out what the caller must not see yet.
async function readBoard(supabase: Client, retroId: string) {
  const [retroResult, cardsResult] = await Promise.all([
    supabase
      .from('retros')
      .select('*, retro_participants(*, users(*)), retro_groups(*), retro_votes(*), action_items(*)')
      .eq('id', retroId)
      .maybeSingle(),
    readThemedCards((name) => supabase.rpc(name, { p_retro_id: retroId })),
  ])
  if (!retroResult.data) return null
  const {
    retro_participants: participants,
    retro_groups: groups,
    retro_votes: votes,
    action_items: actionItems,
    ...retro
  } = retroResult.data as unknown as RetroWithRows
  return { retro, participants, groups, votes, actionItems, cards: cardsResult.data ?? [] }
}

/**
 * What the retro page needs before it can show anything, in one round trip for
 * whoever already takes part.
 *
 * The board is read together with the access check instead of after it. The
 * database applies its rules to every one of these reads, so this gives nobody more
 * than before, and nothing is returned unless the caller is in the team.
 */
export async function loadRetro(supabase: Client, retroId: string, userId: string) {
  // SECURITY DEFINER function (bypasses RLS): tells whether the retro exists and
  // whether the user is a team member.
  const [{ data: accessRows }, firstRead] = await Promise.all([
    supabase.rpc('check_retro_access', { p_retro_id: retroId }),
    readBoard(supabase, retroId),
  ])
  const access = accessRows?.[0]
  if (!access) return { status: 'not-found' as const }
  if (!access.is_team_member) return { status: 'not-a-member' as const, teamName: access.team_name }

  let board = firstRead
  if (!board || (!isClosed(board.retro) && !board.participants.some((p) => p.user_id === userId))) {
    // A team member opening a retro that is still going on becomes a participant. Some
    // of the rows are only for participants, so they are read again afterwards. Whoever
    // opens one that is over only looks at it: who took part stays as it was.
    await supabase
      .from('retro_participants')
      .upsert(
        { retro_id: retroId, user_id: userId, online: true },
        { onConflict: 'retro_id,user_id', ignoreDuplicates: true }
      )
    board = await readBoard(supabase, retroId)
  }

  if (!board) return { status: 'not-found' as const }
  // Also with a database from before 087: the votes of others never reach the page.
  const own = new Set(board.participants.filter((p) => p.user_id === userId).map((p) => p.id))
  return { status: 'open' as const, ...board, votes: withoutSecretVotes(board.votes, board.retro.phase, (id) => own.has(id)) }
}
