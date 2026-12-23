/** What the database function board_cards() makes of a card, for the fake servers. */
import { textsAreOpen } from '@/lib/board-cards'

type Row = Record<string, unknown>
export const asBoardCard = (viewer: string, retros: Row[]) => (row: Row): Row => {
  const mine = row.author_id === viewer
  const open = textsAreOpen(retros.find((r) => r.id === row.retro_id)?.phase as string)
  const named = mine || row.author_revealed
  return { ...row, content: open || mine ? row.content : '', author_id: named ? row.author_id : null, participant_id: named ? row.participant_id : null }
}
