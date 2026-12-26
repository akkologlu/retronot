// The summary of a retro as a file: one long picture, or a PDF with pages of one size.
//
// Both are pictures of what the page shows, so that card moods, emoji and every alphabet
// look the same in them. For the PDF the columns are measured as they stand on the page
// (see data-file in the summary) and their cards are laid out on sheets, which are drawn
// one after the other: only one of them is in memory as a picture at a time.

import { intoPages, type Block, type Piece } from './page-breaks'

/** A4 across, in CSS pixels: 1 to 1, so that text has the size it has on the screen. */
const SHEET = { width: 1123, height: 794 }
const TOP = 92
const BOTTOM = 56
const COLUMN = 320
const COLUMN_GAP = 24
const ACROSS = 3
const SIDE = (SHEET.width - ACROSS * COLUMN - (ACROSS - 1) * COLUMN_GAP) / 2
/** Votes stand above the edge of a card and its shadow below it. */
const ABOVE = 14
const BELOW = 4
const GAP = 6
const NOTE = 18
/** Twice as fine as the screen: sharp when printed. */
const FINENESS = 2

/** The largest picture that every browser can draw (iOS). */
const MOST_PIXELS = 16_000_000
const LONGEST_SIDE = 16_000

/** How fine a picture of this size can be. Too large, and the browser gives an empty one. */
export const finenessFor = (width: number, height: number, wanted: number) =>
  Math.min(wanted, Math.sqrt(MOST_PIXELS / Math.max(1, width * height)), LONGEST_SIDE / Math.max(1, width, height))

function make(style: Partial<CSSStyleDeclaration>, ...children: (Node | string)[]) {
  const el = document.createElement('div')
  Object.assign(el.style, style)
  el.append(...children)
  return el
}

const inside = (el: Element, name: string) => el.querySelector<HTMLElement>(`[data-file=${name}]`)!

/** What must not be cut through, as [top, bottom] from the top of the block. */
function solidParts(el: HTMLElement, top: number) {
  const solid: [number, number][] = []
  const add = (r: DOMRect) => { if (r.height) solid.push([r.top - top, r.bottom - top]) }
  const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  while (texts.nextNode()) {
    range.selectNodeContents(texts.currentNode)
    if (range.getClientRects) for (const line of range.getClientRects()) add(line)
  }
  el.querySelectorAll('svg, img, [role=img]').forEach((x) => add(x.getBoundingClientRect()))
  return solid.sort((a, b) => a[0] - b[0])
}

function measure(el: HTMLElement): Block {
  const box = el.getBoundingClientRect()
  const top = box.top - ABOVE
  const lines: number[] = []
  let end = -Infinity
  for (const [from, to] of solidParts(el, top)) {
    if (from >= end && end > 0) lines.push((from + end) / 2)
    end = Math.max(end, to)
  }
  return {
    height: box.height + ABOVE + BELOW,
    parts: [...el.querySelectorAll('[data-file=part]')].map((p) => p.getBoundingClientRect().bottom - top + 3),
    lines,
  }
}

type Column = { column: HTMLElement; heading: HTMLElement; blocks: HTMLElement[]; pages: Piece[][] }

function readColumn(column: HTMLElement): Column {
  const heading = inside(column, 'heading')
  const blocks = [...inside(column, 'list').children] as HTMLElement[]
  const frame = parseFloat(getComputedStyle(column).paddingTop) || 16
  const room = SHEET.height - TOP - BOTTOM - 2 * frame - heading.getBoundingClientRect().height - GAP
  return { column, heading, blocks, pages: intoPages(blocks.map(measure), room, GAP, NOTE) }
}

const small = { fontSize: '11px', lineHeight: '14px', color: 'var(--muted-foreground)' }

function drawPiece(block: HTMLElement, { from, to }: Piece, first: boolean) {
  const { width, height } = block.getBoundingClientRect()
  const whole = height + ABOVE + BELOW
  const copy = block.cloneNode(true) as HTMLElement
  Object.assign(copy.style, { margin: '0', position: 'absolute', left: '0', top: `${ABOVE - from}px`, width: `${width}px` })
  const cut = from > 0 || to < whole
  const place = make({ position: 'relative', height: `${to - from}px`, width: `${width}px`, marginTop: first ? '0' : `${GAP}px`, overflow: cut ? 'hidden' : 'visible' }, copy)
  return to < whole ? [place, make({ ...small, height: `${NOTE}px`, paddingTop: '3px', width: `${width}px`, borderTop: '1px dashed var(--border)' }, 'Continues on the next page')] : [place]
}

function drawColumn({ column, heading, blocks, pages }: Column, page: number) {
  const box = column.cloneNode(false) as HTMLElement
  Object.assign(box.style, { position: 'relative', height: 'auto', flex: 'none', width: `${COLUMN}px` })
  const title = heading.cloneNode(true) as HTMLElement
  title.style.margin = `0 0 ${GAP}px`
  box.append(title)
  if (page) box.append(make({ ...small, position: 'absolute', top: '2px', right: '8px', fontSize: '10px' }, 'continued'))
  pages[page].forEach((piece, i) => box.append(...drawPiece(blocks[piece.block], piece, i === 0)))
  return box
}

/**
 * Which part of which column stands where. Side by side as on the page, where a column that
 * ended before leaves its place empty; or, if that needs more sheets because one column is
 * much longer than the others, one after the other through all places.
 */
export function arrange<C extends { pages: unknown[] }>(columns: C[]) {
  type Place = { column: C; page: number } | null
  const inThrees = <T,>(list: T[]) => Array.from({ length: Math.ceil(list.length / ACROSS) }, (_, i) => list.slice(i * ACROSS, (i + 1) * ACROSS))
  const beside: Place[][] = inThrees(columns).flatMap((three) =>
    Array.from({ length: Math.max(...three.map((c) => c.pages.length)) }, (_, page) => three.map((column) => (page < column.pages.length ? { column, page } : null))))
  const flowing: Place[][] = inThrees(columns.flatMap((column) => column.pages.map((_, page) => ({ column, page }))))
  return flowing.length < beside.length ? flowing : beside
}

/** The sheets of the PDF, made of the columns that `content` shows right now. */
export function layOut(content: HTMLElement, name: string): HTMLElement[] {
  const sheets = arrange([...content.querySelectorAll<HTMLElement>('[data-file=column]')].map(readColumn))
  return sheets.map((places, i) => {
    const title = make({ position: 'absolute', top: '36px', left: `${SIDE}px`, right: `${SIDE}px` },
      make({ fontSize: '18px', lineHeight: '26px', fontWeight: '700', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }, name),
      make(small, 'Retro Summary'))
    const row = make({ position: 'absolute', top: `${TOP}px`, left: `${SIDE}px`, display: 'flex', alignItems: 'flex-start', gap: `${COLUMN_GAP}px` },
      ...places.map((p) => (p ? drawColumn(p.column, p.page) : make({ width: `${COLUMN}px`, flex: 'none' }))))
    const foot = make({ ...small, position: 'absolute', bottom: '26px', left: '0', right: '0', textAlign: 'center' }, `Page ${i + 1} of ${sheets.length}`)
    const sheet = make({ position: 'relative', width: `${SHEET.width}px`, height: `${SHEET.height}px`, overflow: 'hidden', background: 'var(--background)', color: 'var(--foreground)' }, title, row, foot)
    sheet.dataset.testid = 'pdf-sheet'
    return sheet
  })
}

/** `onLaidOut`: the page itself is not needed any more and can look as before. */
export async function savePdf(content: HTMLElement, name: string, fileName: string, onLaidOut: () => void) {
  const [{ toCanvas, getFontEmbedCSS }, { default: JsPDF }] = await Promise.all([import('html-to-image'), import('jspdf')])
  const sheets = layOut(content, name)
  const place = make({ position: 'fixed', top: '0', left: '-10000px' })
  place.setAttribute('aria-hidden', 'true')
  place.inert = true
  document.body.append(place)
  onLaidOut()
  try {
    const pdf = new JsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' })
    const { pageSize } = pdf.internal
    let fontEmbedCSS: string | undefined
    for (const [i, sheet] of sheets.entries()) {
      place.replaceChildren(sheet)
      fontEmbedCSS ??= await getFontEmbedCSS(sheet)
      const picture = await toCanvas(sheet, { pixelRatio: FINENESS, fontEmbedCSS })
      if (i) pdf.addPage()
      pdf.addImage(picture.toDataURL('image/jpeg', 0.92), 'JPEG', 0, 0, pageSize.getWidth(), pageSize.getHeight())
      picture.width = picture.height = 0
    }
    pdf.save(fileName)
  } finally {
    place.remove()
  }
}

export async function savePicture(content: HTMLElement, fileName: string) {
  const { toPng } = await import('html-to-image')
  // Parts of the page let it shine through: white behind the dark theme makes them gray.
  const { backgroundColor } = getComputedStyle(document.body)
  const link = document.createElement('a')
  link.href = await toPng(content, {
    cacheBust: true,
    pixelRatio: finenessFor(content.scrollWidth, content.scrollHeight, window.devicePixelRatio || 1),
    backgroundColor,
    style: { backgroundColor },
  })
  link.download = fileName
  link.click()
}
