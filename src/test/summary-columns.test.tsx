/**
 * What the summary shows of a finished retro, whatever its columns were called. A retro
 * keeps the names of its columns itself: the template may be renamed or gone since.
 */
import { render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import SummaryPage from '@/app/retro/[id]/summary/page'
import { emptyEngagement, useEngagementStore } from '@/lib/engagement/store'
import { useRetroStore } from '@/lib/store/retro-store'

const asked = vi.hoisted(() => vi.fn())
vi.mock('@/lib/supabase/client', () => ({ createClient: () => ({ from: asked, rpc: asked }) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))

const TEMPLATE = '11111111-1111-4111-8111-111111111111'
const AT = '2026-01-01T00:00:00Z'
type Row = Record<string, unknown>
const card = (id: string, column_name: string, more: Row = {}) => ({ id, retro_id: 'r', content: `Text ${id}`, column_name, group_id: null, author_id: null, participant_id: null, author_revealed: false, theme: 'classic', created_at: AT, ...more })
const named = (...customColumns: string[]) => ({ allowGuests: false, voteLimit: 5, phaseTimers: {}, customColumns })

function show(board: { config?: unknown; template?: string; retro?: Row; cards?: Row[]; votes?: string[]; groups?: string[]; actions?: Row[]; people?: Row[] }) {
  const s = useRetroStore.getState()
  s.reset()
  s.setRetro({ id: 'r', name: 'R', team_id: 't', template_type: board.template ?? TEMPLATE, config: board.config ?? {}, phase: 'summary', created_by: 'm', moderator_id: 'm', created_at: AT, archived_at: null, ...board.retro } as never)
  s.setCards((board.cards ?? []) as never)
  s.setGroups((board.groups ?? []).map((id) => ({ id, retro_id: 'r', name: 'Group', created_at: AT })) as never)
  s.setVotes((board.votes ?? []).map((card_id, i) => ({ id: `v${i}`, retro_id: 'r', card_id, participant_id: `p${i}`, created_at: AT })) as never)
  s.setActionItems((board.actions ?? []).map((a, i) => ({ id: `a${i}`, retro_id: 'r', card_id: null, carried_over_from: null, due_date: null, ...a })) as never)
  s.setParticipants((board.people ?? []) as never)
  return render(<SummaryPage />)
}
/** The column under this heading. */
const column = (name: string) => within(screen.getByText(name, { selector: '.font-semibold' }).closest<HTMLElement>('.w-80')!)
const headings = (page: HTMLElement) => [...page.querySelectorAll('.w-80 > .font-semibold')].map((h) => h.textContent)
const texts = () => screen.queryAllByText(/^Text /).map((t) => t.textContent).sort()

beforeEach(() => { asked.mockReset(); useEngagementStore.setState({ ...emptyEngagement, reactionsOffered: false }, true) })

describe('columns with names of their own', () => {
  it.each([[['Good', 'Bad']], [['Went well', 'Fikirler 💡', 'Riskler', 'İyi', 'Teşekkür', 'A column with quite a long name']]])('%j: in their order, each with its cards', (names) => {
    const { container } = show({ config: named(...names), cards: names.map((n, i) => card(`c${i}`, n)) })
    expect(headings(container)).toEqual(names)
    names.forEach((n, i) => expect(column(n).getByText(`Text c${i}`)).toBeInTheDocument())
    // The template is not needed, so it does not matter whether it still exists.
    expect(asked).not.toHaveBeenCalled()
  })
  it('shows an empty column too', () => {
    show({ config: named('Good', 'Bad'), cards: [card('a', 'Good')] })
    expect(column('Bad').getByText('No cards')).toBeInTheDocument()
  })
  it('knows them although another part of the settings is not valid', () => {
    show({ config: { ...named('Good', 'Bad'), voteLimit: 99 }, cards: [card('a', 'Good')] })
    expect(column('Good').getByText('Text a')).toBeInTheDocument()
  })
  it('finds cards by the id of a column as well as by its name', () => {
    const { container } = show({ config: { columns: [{ id: 'col-1', name: 'Keep doing', color: '#0ea5e9' }, { id: 'col-2', name: 'Drop it' }] }, cards: [card('a', 'col-1'), card('b', 'Drop it')] })
    expect(headings(container)).toEqual(['Keep doing', 'Drop it'])
    expect(column('Keep doing').getByText('Text a')).toBeInTheDocument()
    expect(column('Drop it').getByText('Text b')).toBeInTheDocument()
  })
  it('two columns with one name do not show a card twice', () => {
    show({ config: named('Good', 'Good'), cards: [card('a', 'Good')] })
    expect(texts()).toEqual(['Text a'])
  })
  it('an archived retro is shown like any other', () => {
    show({ config: named('Good', 'Bad'), retro: { archived_at: AT }, cards: [card('a', 'Bad')] })
    expect(column('Bad').getByText('Text a')).toBeInTheDocument()
  })
})

describe('no card is left out', () => {
  it('a retro whose template was gone when it started has the names that writing used', () => {
    const { container } = show({ config: { voteLimit: 5 }, cards: [card('a', 'Column 1'), card('b', 'Column 3')] })
    expect(headings(container)).toEqual(['Column 1', 'Column 2', 'Column 3'])
    expect(texts()).toEqual(['Text a', 'Text b'])
  })
  it('without any names, the cards say what the columns were', () => {
    const { container } = show({ config: null, cards: [card('a', 'Wins'), card('b', 'Losses'), card('c', 'Wins')] })
    expect(headings(container)).toEqual(['Wins', 'Losses'])
    expect(texts()).toEqual(['Text a', 'Text b', 'Text c'])
  })
  it('a card under an unknown name gets a column with that name, after the others', () => {
    const { container } = show({ config: named('Good', 'Bad'), cards: [card('a', 'Good'), card('b', 'Renamed later'), card('c', TEMPLATE), card('d', ' ')] })
    expect(headings(container)).toEqual(['Good', 'Bad', 'Renamed later', 'Other cards'])
    expect(column('Renamed later').getByText('Text b')).toBeInTheDocument()
    expect(column('Other cards').getAllByText(/^Text/)).toHaveLength(2)
  })
  it('spaces and capitals do not make another column', () => {
    const { container } = show({ config: named('Good ', 'Bad'), cards: [card('a', 'good'), card('b', ' BAD')] })
    expect(headings(container)).toEqual(['Good ', 'Bad'])
  })
  it('names that differ only in capitals stay apart', () => {
    show({ config: named('Go', 'GO'), cards: [card('a', 'GO')] })
    expect(column('GO').getByText('Text a')).toBeInTheDocument()
  })
  it('also in a retro with a built-in template', () => {
    const { container } = show({ template: 'start-stop-continue', cards: [card('a', 'Start'), card('b', 'Elsewhere')] })
    expect(headings(container)).toEqual(['Start', 'Stop', 'Continue', 'Elsewhere'])
  })
  it.each(['start-stop-continue', 'sad-mad-happy', 'keep-problem-try'])('guard: %s has its three columns and no other', (template) => {
    const { container } = show({ template })
    expect(headings(container)).toHaveLength(3)
  })
  it('an action whose card is gone is still there', () => {
    show({ template: 'start-stop-continue', cards: [card('a', 'Start')], actions: [{ card_id: 'a', content: 'Do this' }, { card_id: null, content: 'Card was deleted' }] })
    expect(column('Start').getByText('Do this')).toBeInTheDocument()
    expect(screen.getAllByText('Card was deleted')).toHaveLength(1)
  })
})

describe('what belongs to a card, in a custom column', () => {
  const board = () => show({
    config: named('Good', 'Bad'), groups: ['g'], people: [{ id: 'p', user_id: 'u', users: { id: 'u', full_name: 'Synthetic Author' } }],
    cards: [card('a', 'Good', { group_id: 'g', theme: 'on_fire' }), card('b', 'Good', { group_id: 'g', author_id: 'u', author_revealed: true }), card('c', 'Bad', { author_id: 'u' }), card('d', 'Bad', { group_id: 'gone' })],
    votes: ['a', 'b', 'b', 'c'], actions: [{ card_id: 'b', content: 'From the group' }, { card_id: 'c', content: 'From the card' }],
  })
  it('groups stay together, with the votes of all their cards and their actions', () => {
    const { container } = board()
    const group = screen.getByText('Text a').closest<HTMLElement>('[data-slot=card]')!
    expect(within(group).getByText('Text b')).toBeInTheDocument()
    expect(within(group).getByText('From the group')).toBeInTheDocument()
    expect(group.querySelectorAll('.bg-primary')).toHaveLength(3)
    expect(container.querySelectorAll('[data-slot=card]')).toHaveLength(3)
    expect(column('Bad').getByText('From the card')).toBeInTheDocument()
  })
  it('a card that names a group which is not there is shown alone', () => {
    board()
    expect(column('Bad').getByText('Text d')).toBeInTheDocument()
  })
  it('card moods and reactions are shown', () => {
    useEngagementStore.setState({ reactionsOffered: true, reactions: { c: { rev: 1, counts: { fire: 4 }, mine: [] } } })
    board()
    expect(screen.getByText('Text a').closest('.design-on_fire')).not.toBeNull()
    expect(column('Bad').getByRole('img', { name: 'Fire: 4 people' })).toBeInTheDocument()
  })
  it('names nobody, not even an author who was revealed in the discussion', () => {
    const { container } = board()
    expect(texts()).toHaveLength(4)
    expect(container.innerHTML).not.toContain('Synthetic Author')
  })
})
