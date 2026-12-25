// Where the pages of a file end. Only numbers here: what they stand for is measured in
// summary-files.ts.

export type Block = {
  height: number
  /** Where one card or action inside the block ends: the best places to divide it. */
  parts: number[]
  /** Between two lines of text: a part that is taller than a page is divided here. */
  lines: number[]
}
/** From `from` to `to` of a block; whole if that is all of it. */
export type Piece = { block: number; from: number; to: number }

const last = (places: number[], after: number, until: number) => places.filter((p) => p > after && p <= until).at(-1)

function placeToCut({ height, parts, lines }: Block, from: number, free: number, room: number) {
  const until = from + free
  const part = last(parts, from, until)
  const start = part ?? from
  const next = parts.find((p) => p > start) ?? height
  // The part that does not fit any more goes to the next page as a whole, unless no page can hold it.
  if (next - start <= room) return part
  return last(lines, from, until) ?? part
}

/**
 * Blocks one below the other, on as many pages as they need. A block that fits on a page is
 * never divided. A taller one is divided between its cards, and only a card that is itself
 * taller than a page between two of its lines. `note` is kept free below a divided block.
 */
export function intoPages(blocks: Block[], room: number, gap: number, note = 0): Piece[][] {
  const pages: Piece[][] = [[]]
  let used = 0
  const turn = () => { pages.push([]); used = 0 }
  blocks.forEach((block, index) => {
    for (let from = 0; ;) {
      const top = used ? used + gap : 0
      const free = room - top
      if (block.height - from <= free) {
        pages.at(-1)!.push({ block: index, from, to: block.height })
        used = top + block.height - from
        return
      }
      // Whole on the next page; and a tall one does not begin in what little is left here.
      if (used && (block.height <= room || free < room / 4)) { turn(); continue }
      // Without any place to cut, on an empty page: better in the wrong place than not at all.
      const to = placeToCut(block, from, free - note, room - note) ?? (used ? null : from + free - note)
      if (to) {
        pages.at(-1)!.push({ block: index, from, to })
        from = to
      }
      turn()
    }
  })
  return pages
}
