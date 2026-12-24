/**
 * PR 8 (RN-013, RN-014): what the application sends to others and shows on screen.
 * GAP: failed before the migration. GUARD: held before it, too, and has to keep holding.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import DiscussPhase from '@/components/retro/phases/discuss-phase'
import WritePhase from '@/components/retro/phases/write-phase'
import SummaryPage from '@/app/retro/[id]/summary/page'
import { useRetroStore } from '@/lib/store/retro-store'

const h = vi.hoisted(() => ({ me: '', createCard: vi.fn() }))
vi.mock('@/lib/supabase/client', () => ({ createClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: h.me } } }) }, from: vi.fn() }) }))
vi.mock('@/app/actions/card', () => ({ createCard: h.createCard, updateCardContent: vi.fn(), deleteCard: vi.fn() }))
vi.mock('@/app/actions/retro', () => ({ setDiscussionCard: vi.fn(async () => ({ success: true })), revealCardAuthor: vi.fn() }))
vi.mock('@/components/retro/phase-controls', () => ({ PhaseControls: () => null }))
vi.mock('@/lib/ai', () => ({ draftActionItem: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))

const [WRITER, READER, RETRO] = ['00000000-0000-4000-8000-0000000000aa', '00000000-0000-4000-8000-0000000000bb', '00000000-0000-4000-8000-0000000000cc']
const SECRET = 'a thought nobody else should read yet'
const card = (over = {}) => ({ id: 'c1', retro_id: RETRO, author_id: WRITER, participant_id: null, content: SECRET, column_name: 'Start', group_id: null, author_revealed: false, created_at: '2026-01-01T00:00:00Z', ...over })
const sent: { event: string; payload: unknown }[] = []
const setup = (phase: string, cards: object[], moderator = READER) => {
  const s = useRetroStore.getState()
  s.setRetro({ id: RETRO, name: 'R', team_id: 't', template_type: 'start-stop-continue', config: {}, phase, created_by: moderator, moderator_id: moderator, archived_at: null, phase_started_at: null, current_discussion_card_id: null, created_at: '2026-01-01T00:00:00Z' } as never)
  s.setCards(cards as never)
  s.setParticipants([WRITER, READER].map((id, i) => ({ id: `p${i}`, retro_id: RETRO, user_id: id, joined_at: '2026-01-01T00:00:00Z', online: true, users: { id, full_name: i ? 'Reader Person' : 'Writer Person', avatar_url: null } })) as never)
  s.setRealtimeChannel({ state: 'joined', send: async (m: (typeof sent)[number]) => { sent.push(m); return 'ok' } } as never)
}
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const show = async (ui: React.ReactElement, me: string) => { h.me = me; const { container } = render(ui); await flush(); return container }

beforeEach(() => { useRetroStore.getState().reset(); sent.length = 0; h.createCard.mockReset() })
afterEach(cleanup)

describe('what a writer sends to everybody', () => {
  const write = async () => {
    setup('write', [])
    h.createCard.mockImplementation(async (_r: string, content: string, _c: string, id: string) => ({ card: card({ id, content }) }))
    await show(<WritePhase />, WRITER)
    fireEvent.click(screen.getAllByRole('button', { name: /Add Card/ })[0])
    const box = screen.getByPlaceholderText('Type your thought...')
    fireEvent.change(box, { target: { value: SECRET } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await flush()
    return (event: string) => JSON.stringify(sent.filter((m) => m.event === event))
  }
  it('GAP "someone is typing" does not say who', async () => {
    const of = await write()
    expect(of('typing')).toContain('Start')
    expect(of('typing')).not.toContain(WRITER)
  })
  it('GAP the announcement of a card does not say whose it is', async () => {
    const of = await write()
    expect(of('card_sync')).toContain('insert')
    expect(of('card_sync')).not.toContain(WRITER)
  })
  it('GUARD the text never goes out', async () => { await write(); expect(JSON.stringify(sent)).not.toContain(SECRET) })
})

describe('what the screens show', () => {
  it.each([[READER, 'the moderator'], [WRITER, 'nobody in particular']])('GUARD writing: the card of somebody else is hidden, also from the moderator', async (moderator) => {
    setup('write', [card()], moderator)
    const el = await show(<WritePhase />, READER)
    expect(el.innerHTML).not.toContain(SECRET)
    expect(el.textContent).toContain('Hidden Content')
  })
  it('GUARD writing: the own card is readable', async () => { setup('write', [card()]); expect((await show(<WritePhase />, WRITER)).textContent).toContain(SECRET) })
  const names = () => act(() => useRetroStore.getState().setParticipantUsers({ [WRITER]: { fullName: 'Writer Person', avatarUrl: null } }))
  const onCard = () => screen.queryByText('Writer Person', { selector: 'span' })
  const reveal = () => act(() => useRetroStore.getState().updateCard(card({ author_revealed: true }) as never))
  it('GUARD discussing: the name shows only once revealed, and only the author can reveal', async () => {
    setup('discuss', [card()]); names(); await show(<DiscussPhase />, READER)
    expect(onCard()).toBeNull()
    expect(screen.queryByText('Reveal as me')).toBeNull()
    reveal()
    expect(onCard()).toBeTruthy()
    cleanup(); setup('discuss', [card()]); await show(<DiscussPhase />, WRITER)
    expect(screen.getByText('Reveal as me')).toBeTruthy()
  })
  it('DEFECT discussing: a revealed name also shows when its owner joined after this page was opened', async () => {
    setup('discuss', [card()]); await show(<DiscussPhase />, READER) // known as a participant, but not in the list of names read once at the start
    reveal()
    expect(onCard()).toBeTruthy()
  })
  it.each([false, true])('GUARD the summary, which is what PDF and image capture, names nobody (revealed: %s)', async (author_revealed) => {
    setup('summary', [card({ author_revealed })])
    const el = await show(<SummaryPage />, READER)
    expect(el.textContent).toContain(SECRET)
    expect(el.innerHTML).not.toMatch(/Writer Person|0000000000aa/)
  })
})
