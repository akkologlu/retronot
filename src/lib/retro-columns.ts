// The columns of a retro, for every phase and for the summary.
//
// A retro keeps the names of its columns itself, in its settings. That is what counts:
// the template it was made from may have been renamed or deleted since.

import { COLUMN_COLORS, TEMPLATE_COLUMNS } from './constants'

export type RetroColumn = { id: string; name: string; color: string }
type Retro = { template_type: string; config: unknown }

const GRAY = '#6B7280'
/** What a retro is written in whose template could not be read when it was created. */
const UNNAMED = ['Column 1', 'Column 2', 'Column 3']
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

const column = (name: string, id = name, color?: unknown): RetroColumn => ({
  id,
  name,
  color: typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color) ? color : COLUMN_COLORS[name] || GRAY,
})
const isName = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''

/** Read without the schema of the settings: another part that is not valid must not cost the names. */
function savedColumns(config: unknown): RetroColumn[] {
  const { columns, customColumns } = (config ?? {}) as { columns?: unknown; customColumns?: unknown }
  for (const list of [columns, customColumns]) {
    if (!Array.isArray(list)) continue
    const read = list.flatMap((c) => {
      if (isName(c)) return [column(c)]
      return isName(c?.name) ? [column(c.name, isName(c.id) ? c.id : c.name, c.color)] : []
    })
    if (read.length) return read.filter((c, i) => read.findIndex((x) => x.id === c.id) === i)
  }
  return []
}

export function retroColumns({ template_type, config }: Retro): { columns: RetroColumn[]; known: boolean } {
  const saved = savedColumns(config)
  if (saved.length) return { columns: saved, known: true }
  const known = Object.hasOwn(TEMPLATE_COLUMNS, template_type)
  return { columns: (known ? TEMPLATE_COLUMNS[template_type] : UNNAMED).map((name) => column(name)), known }
}

export const columnNames = (retro: Retro) => retroColumns(retro).columns.map((c) => c.name)

const plain = (name: string) => name.normalize('NFC').trim().toLowerCase()

/**
 * Every item in its column. One whose column is not among those of the retro gets a
 * column of its own at the end: nothing that was written is left out.
 */
export function intoColumns<T extends { column: string }>(retro: Retro, items: T[]): (RetroColumn & { items: T[] })[] {
  const { columns, known } = retroColumns(retro)
  const own = columns.map((c) => ({ ...c, items: [] as T[] }))
  const others = new Map<string, RetroColumn & { items: T[] }>()
  for (const item of items) {
    const alike = own.filter((c) => plain(c.name) === plain(item.column))
    const place = own.find((c) => c.id === item.column) ?? own.find((c) => c.name === item.column) ?? (alike.length === 1 ? alike[0] : null)
    if (place) {
      place.items.push(item)
      continue
    }
    const name = isName(item.column) && !UUID.test(item.column) ? item.column : 'Other cards'
    if (!others.has(name)) others.set(name, { ...column(name, `other: ${name}`), items: [] })
    others.get(name)!.items.push(item)
  }
  // Names that are only a guess do not stand next to the real ones.
  const guessed = !known && others.size > 0 && own.every((c) => !c.items.length)
  return [...(guessed ? [] : own), ...others.values()]
}
