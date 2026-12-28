/** What the playful parts show and do not show. Synthetic data. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MoodCheckIn } from '@/components/retro/engagement/mood-check-in'
import { MoodResults } from '@/components/retro/engagement/mood-results'
import { EngagementDock } from '@/components/retro/engagement/engagement-dock'
import { PollPanel } from '@/components/retro/engagement/poll-panel'
import { PollDialog } from '@/components/retro/engagement/poll-dialog'
import { PollResults } from '@/components/retro/engagement/poll-results'
import { TeamPulse } from '@/components/retro/engagement/team-pulse'
import { CardReactions } from '@/components/retro/engagement/card-reactions'
import { DesignedCard, DesignPicker } from '@/components/retro/engagement/card-design'
import { ANSWERS_NOTE, RESULTS_FROM, THEME_IDS, type Mood, type Poll } from '@/lib/engagement/catalog'
import { setPlayfulPref } from '@/lib/engagement/prefs'
import { emptyEngagement, useEngagementStore } from '@/lib/engagement/store'
import { applyMood } from '@/lib/engagement/sync'
import { useRetroStore } from '@/lib/store/retro-store'

const h = vi.hoisted(() => ({ rpc: vi.fn(), error: vi.fn() }))
vi.mock('@/lib/supabase/client', () => ({ createClient: () => ({ rpc: h.rpc }) }))
vi.mock('sonner', () => ({ toast: { error: h.error, info: vi.fn() } }))

type Store = ReturnType<typeof useRetroStore.getState>
const mood = (over: Partial<Mood> = {}): Mood => ({ open: true, mine: null, answered: 0, counts: null, ...over })
const poll = (over: Partial<Poll> = {}): Poll => ({ id: 'p1', question: 'Which first?', options: ['Deploys', 'Meetings', 'Reviews'], open: true, answered: 2, mine: null, counts: null, ...over })
const inPhase = (phase: string) => useRetroStore.setState({ retro: { id: 'r1', phase } as Store['retro'], participants: [], cards: [] })
const answer = (data: unknown) => h.rpc.mockResolvedValue({ data, error: null, status: 200 })
const panel = (p: Poll, isModerator = false) => render(<PollPanel poll={p} isModerator={isModerator} onDismiss={() => {}} onNew={() => {}} />)
const nothing = () => {}

beforeEach(() => { useEngagementStore.setState(emptyEngagement, true); setPlayfulPref({ plainCards: false }); inPhase('group') })
afterEach(() => { cleanup(); vi.resetAllMocks() })

describe('mood check-in', () => {
  it('confirms only what is saved, and can be cleared', async () => {
    inPhase('lobby'); useEngagementStore.setState({ mood: mood() }); let save!: (v: unknown) => void
    h.rpc.mockReturnValue(new Promise((r) => { save = r })); render(<MoodCheckIn />)
    fireEvent.click(screen.getByRole('button', { name: 'Tired' }))
    expect(screen.getByRole('button', { name: 'Tired' })).toHaveAttribute('aria-pressed', 'true'); expect(screen.getByText('Saving…')).toBeInTheDocument(); expect(screen.queryByText(/^Saved/)).toBeNull()
    await act(async () => save({ data: mood({ mine: 'tired', answered: 1 }), error: null, status: 200 })); expect(screen.getByText(/^\s*Saved until the retro starts, for 24 hours at most/)).toBeInTheDocument()
    answer(mood()); await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Clear' })))
    expect(h.rpc).toHaveBeenLastCalledWith('set_retro_mood', { p_retro_id: 'r1', p_mood: null })
  })
  it('can be skipped and found again, and is not there when it closed or is not offered', () => {
    inPhase('lobby'); useEngagementStore.setState({ mood: mood() }); const { container } = render(<MoodCheckIn />)
    fireEvent.click(screen.getByRole('button', { name: 'Skip' })); expect(screen.queryByRole('button', { name: 'Sad' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /How did this sprint feel/ })); expect(screen.getByRole('button', { name: 'Sad' })).toBeInTheDocument()
    act(() => useEngagementStore.setState({ mood: mood({ open: false }) })); expect(container).toBeEmptyDOMElement(); act(() => useEngagementStore.setState({ mood: null })); expect(container).toBeEmptyDOMElement()
  })
  it('a choice is confirmed once, by the page alone; a face that is only looked at asks for nothing', async () => {
    inPhase('lobby'); useEngagementStore.setState({ mood: mood() }); answer(mood({ mine: 'sad', answered: 1 })); render(<MoodCheckIn />)
    let end!: () => void; const sad = screen.getByRole('button', { name: 'Sad' }), happy = screen.getByRole('button', { name: 'Happy' })
    for (const b of [sad, happy]) b.getAnimations = () => [{ finished: new Promise<void>((r) => { end = r }) }] as never
    fireEvent.pointerEnter(happy, { pointerType: 'mouse' }); expect(happy.dataset.lively).toBe(''); await act(async () => end()); expect('lively' in happy.dataset).toBe(false)
    fireEvent.pointerEnter(happy, { pointerType: 'touch' }); expect('lively' in happy.dataset).toBe(false); expect(h.rpc).not.toHaveBeenCalled()
    fireEvent.pointerEnter(sad, { pointerType: 'mouse' }); const first = end; await act(async () => fireEvent.click(sad)); expect(sad.dataset.lively).toBe('chosen')
    await act(async () => first()); expect(sad.dataset.lively).toBe('chosen') // the gesture before it ends without it
    await act(async () => end()); expect('lively' in sad.dataset).toBe(false); expect(sad.querySelector('.mood-tick')).not.toBeNull(); expect(h.rpc).toHaveBeenCalledOnce()
    await act(async () => fireEvent.click(sad)); expect(h.rpc).toHaveBeenCalledOnce()
  })
  it('shows no distribution of two answers', () => {
    const { container, rerender } = render(<MoodResults mood={mood({ open: false, answered: 2 })} />); expect(container).toHaveTextContent('2'); expect(container).not.toHaveTextContent('%')
    rerender(<MoodResults mood={mood({ open: false, answered: 3, counts: { happy: 2, sad: 1 } })} />); expect(container).toHaveTextContent('67%')
  })
})

describe('quick poll', () => {
  it('confirms an answer only when it is saved', async () => {
    useEngagementStore.setState({ polls: [poll()] }); let save!: (v: unknown) => void; h.rpc.mockReturnValue(new Promise((r) => { save = r })); panel(poll()); expect(screen.getByText('2 of 2 answered')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Meetings' })); expect(screen.getByText('Saving…')).toBeInTheDocument()
    expect(h.rpc).toHaveBeenCalledWith('answer_poll', { p_poll_id: 'p1', p_choice: 2 }); await act(async () => save({ data: [poll({ mine: 2, answered: 3 })], error: null, status: 200 }))
    expect(screen.queryByText('Saving…')).toBeNull(); expect(useEngagementStore.getState().polls![0].mine).toBe(2)
  })
  it('is closed only by the moderator, and shows no results while it is open', () => {
    const { container } = panel(poll({ mine: 1 })); expect(screen.queryByRole('button', { name: /Close poll/ })).toBeNull(); expect(container).not.toHaveTextContent('%'); cleanup()
    panel(poll(), true); expect(screen.getByRole('button', { name: /Close poll/ })).toBeInTheDocument(); expect(screen.getByText(/fewer than 3/)).toBeInTheDocument()
  })
  it('names a tie, and only the number of two answers', () => {
    const { container, rerender } = render(<PollResults poll={poll({ open: false, answered: 4, counts: [2, 2, 0] })} />); expect(container).toHaveTextContent(/tie/i); expect(container).toHaveTextContent('50%')
    rerender(<PollResults poll={poll({ open: false, answered: 2 })} />); expect(container).toHaveTextContent('2 answers'); expect(container).not.toHaveTextContent('%')
  })
  it('sends what was typed without empty options, and keeps it when it is refused', async () => {
    h.rpc.mockResolvedValue({ data: null, error: { code: 'P0001', message: 'Another poll is open', hint: 'open' }, status: 400 }); const close = vi.fn(); render(<PollDialog retroId="r1" open onOpenChange={close} />)
    fireEvent.click(screen.getByRole('button', { name: 'Custom' })); const start = screen.getByRole('button', { name: 'Start poll' }); expect(start).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Question'), { target: { value: '  Lunch? ' } }); fireEvent.change(screen.getByRole('textbox', { name: 'Option 1' }), { target: { value: 'Yes' } }); fireEvent.change(screen.getByRole('textbox', { name: 'Option 2' }), { target: { value: 'No' } }); fireEvent.click(screen.getByRole('button', { name: /Add option/ }))
    await act(async () => fireEvent.click(start)); expect(h.rpc).toHaveBeenCalledWith('start_poll', expect.objectContaining({ p_question: 'Lunch?', p_options: ['Yes', 'No'] }))
    expect(close).not.toHaveBeenCalled(); expect(screen.getByLabelText('Question')).toHaveValue('  Lunch? ')
  })
})

describe('card reactions', () => {
  const some = { c: { rev: 1, counts: { fire: 2, legendary: 1 }, mine: ['fire' as const] } }
  it('shows totals and one’s own, and says so without colour', () => {
    useEngagementStore.setState({ reactions: some }); render(<CardReactions cardId="c" />)
    expect(screen.getByRole('button', { name: 'Fire: 2 people, including you' })).toHaveAttribute('aria-pressed', 'true'); expect(screen.getByRole('button', { name: 'Legendary: 1 person' })).toHaveAttribute('aria-pressed', 'false')
  })
  it('changes at once, sends the state and not a flip, and goes back when refused', async () => {
    useEngagementStore.setState({ reactions: some }); let save!: (v: unknown) => void; h.rpc.mockReturnValue(new Promise((r) => { save = r })); render(<CardReactions cardId="c" />)
    fireEvent.click(screen.getByRole('button', { name: /^Fire/ })); expect(screen.getByRole('button', { name: 'Fire: 1 person' })).toBeInTheDocument(); expect(h.rpc).toHaveBeenCalledWith('set_card_reaction', { p_card_id: 'c', p_reaction: 'fire', p_on: false })
    await act(async () => save({ data: null, error: { code: 'X', message: 'x' }, status: 403 })); expect(screen.getByRole('button', { name: /Fire: 2 people/ })).toBeInTheDocument(); expect(h.error).toHaveBeenCalled()
  })
  it('has nothing to press in a finished retro, and no empty row', () => {
    useEngagementStore.setState({ reactions: some }); const { container, rerender } = render(<CardReactions cardId="c" readOnly />); expect(screen.queryAllByRole('button')).toHaveLength(0); expect(screen.getAllByRole('img')).toHaveLength(2)
    rerender(<CardReactions cardId="other" readOnly />); expect(container).toBeEmptyDOMElement()
  })
  it('does not mark one’s own in a picture for others', () => {
    useEngagementStore.setState({ reactions: some }); render(<CardReactions cardId="c" readOnly forSharing />); expect(screen.getByRole('img', { name: 'Fire: 2 people' }).className).not.toContain('border-primary')
  })
  it('can be used before the saved ones have arrived: a click says what is wanted, it does not flip', async () => {
    h.rpc.mockReturnValue(new Promise(() => {})); render(<CardReactions cardId="c" />)
    fireEvent.click(screen.getByRole('button', { name: 'Add a reaction' })); fireEvent.click(screen.getByRole('button', { name: 'Fire' }))
    expect(h.rpc).toHaveBeenCalledWith('set_card_reaction', { p_card_id: 'c', p_reaction: 'fire', p_on: true })
  })
  it('keeps only its place where the database has none', () => {
    useEngagementStore.setState({ reactionsOffered: false }); const { container } = render(<CardReactions cardId="c" />)
    expect(container.firstChild).toHaveClass('h-7'); expect(screen.queryAllByRole('button')).toHaveLength(0)
  })
})

describe('card designs', () => {
  const show = (theme: string | null) => render(<DesignedCard card={{ id: 'c', theme }}>Text</DesignedCard>).container.firstElementChild!
  it('puts a design on the card, unless this browser wants plain ones', () => {
    expect(show('on_fire')).toHaveClass('design-on_fire'); cleanup(); expect(show(null).className).not.toContain('design'); cleanup()
    setPlayfulPref({ plainCards: true }); expect(show('on_fire').className).not.toContain('design')
  })
  it('offers all eight with their names and says which is chosen', () => {
    const change = vi.fn(); render(<DesignPicker value="finally" onChange={change} onClose={nothing} />); fireEvent.click(screen.getByRole('button', { name: /Card mood/ })); const box = within(screen.getByRole('dialog'))
    expect(box.getAllByRole('button')).toHaveLength(THEME_IDS.length); expect(box.getByRole('button', { name: 'Finally' })).toHaveAttribute('aria-pressed', 'true'); fireEvent.click(box.getByRole('button', { name: "I'm Dead" })); expect(change).toHaveBeenCalledWith('im_dead')
  })
})

describe('the summary', () => {
  it('shows the check-in and closed polls, and nothing when there was neither', () => {
    const { container } = render(<TeamPulse capturing={false} />); expect(container).toBeEmptyDOMElement()
    act(() => useEngagementStore.setState({ mood: mood({ open: false, answered: 3, counts: { happy: 3 } }), polls: [poll({ open: false, answered: 3, counts: [3, 0, 0] }), poll({ id: 'p2', question: 'Still open' })] }))
    expect(container).toHaveTextContent('Team Mood'); expect(container).toHaveTextContent('Which first?'); expect(container).not.toHaveTextContent('Still open')
  })
})

describe('what the pages promise', () => {
  it('a poll says who sees an answer and how long it is kept, without promising that nobody can find out', () => {
    const { container } = panel(poll({ mine: null })); expect(container).toHaveTextContent('Individual answers are hidden from other participants.'); cleanup()
    expect(panel(poll({ mine: 1 })).container).toHaveTextContent('Saved until the poll closes, for 24 hours at most.')
  })
  it('whoever writes a poll is asked to leave personal things out, and nothing has to be confirmed', () => {
    render(<PollDialog retroId="r1" open onOpenChange={() => {}} />); expect(screen.getByRole('dialog')).toHaveTextContent(ANSWERS_NOTE)
    expect(screen.getByLabelText('Question')).toHaveAccessibleDescription('Avoid including personal or sensitive information in poll questions and answers.'); expect(screen.queryByRole('checkbox')).toBeNull()
  })
  it('an answer that ended is not shown as saved any more, and can be given again', async () => {
    inPhase('lobby'); useEngagementStore.setState({ mood: mood({ mine: 'sad', answered: 1 }) }); render(<MoodCheckIn />); expect(screen.getByRole('button', { name: 'Sad' })).toHaveAttribute('aria-pressed', 'true')
    act(() => { applyMood(mood()) }); expect(screen.getByRole('button', { name: 'Sad' })).toHaveAttribute('aria-pressed', 'false'); expect(screen.queryByText(/Saved/)).toBeNull(); expect(screen.queryByText(/checked in/)).toBeNull()
    answer(mood({ mine: 'sad', answered: 1 })); await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Sad' }))); expect(h.rpc).toHaveBeenLastCalledWith('set_retro_mood', { p_retro_id: 'r1', p_mood: 'sad' }); expect(screen.getByText(/Saved/)).toBeInTheDocument()
  })
})

describe('the look of choices and results', () => {
  const lead = (box: HTMLElement) => [...box.querySelectorAll('[data-lead]')].map((r) => r.textContent)
  it('the check-in says from how many answers on totals are shown', () => {
    inPhase('lobby'); useEngagementStore.setState({ mood: mood() }); const { container } = render(<MoodCheckIn />); expect(container).toHaveTextContent('Individual answers are hidden from other participants. Results are shown only when at least three people respond.')
    expect(container).toHaveTextContent('How did this sprint feel?'); expect(ANSWERS_NOTE).toContain(['zero', 'one', 'two', 'three'][RESULTS_FROM])
  })
  it('every mood has a bar of its own colour', () => {
    const { container } = render(<MoodResults mood={mood({ open: false, answered: 4, counts: { happy: 2, sad: 2 } })} />)
    const bars = [...container.querySelectorAll<HTMLElement>('.result-bar')].map((b) => b.style.backgroundColor); expect(bars).toHaveLength(2); expect(new Set(bars).size).toBe(2); expect(lead(container)).toEqual([])
  })
  it('marks what was chosen most, every one of a tie, and nothing without an answer', () => {
    const show = (counts: number[]) => { cleanup(); return render(<PollResults poll={poll({ open: false, answered: 3, counts })} />).container }
    let box = show([3, 1, 0]); expect(lead(box)).toHaveLength(1); expect(lead(box)[0]).toMatch(/^Most chosenDeploys/)
    box = show([2, 2, 1]); expect(lead(box).map((t) => t!.slice(0, 10))).toEqual(['TieDeploys', 'TieMeeting']); expect(box).toHaveTextContent('Tie: Deploys · Meetings'); expect(lead(show([0, 0, 0]))).toEqual([])
  })
  it('a chosen reaction jumps once, one taken back does not', () => {
    useEngagementStore.setState({ reactions: { c1: { rev: 1, counts: { fire: 2, heart: 1 }, mine: ['heart'] } } }); h.rpc.mockReturnValue(new Promise(nothing)); render(<CardReactions cardId="c1" />)
    const chip = (name: RegExp) => screen.getByRole('button', { name }); expect(document.querySelector('.reaction-pop')).toBeNull()
    fireEvent.click(chip(/^Fire/)); expect(chip(/^Fire/)).toHaveClass('reaction-pop')
    fireEvent.click(chip(/^Fire/)); expect(chip(/^Fire/)).not.toHaveClass('reaction-pop')
  })
})

describe('the dock', () => {
  const width = (px: number) => vi.stubGlobal('matchMedia', (q: string) => ({ matches: px >= Number(/\d+/.exec(q)![0]), addEventListener: nothing, removeEventListener: nothing }))
  afterEach(() => { vi.unstubAllGlobals(); document.getElementById('beside-sidebar')?.remove() })
  const dock = (px: number) => {
    width(px); const slot = document.createElement('div'); slot.id = 'beside-sidebar'; document.body.append(slot); useEngagementStore.setState({ polls: [poll()] })
    const { container } = render(<EngagementDock place={px < 768 ? 'bar' : 'sidebar'} />); return { slot, container }
  }
  it('a poll opens beside the sidebar where there is room, and can be put away and brought back', () => {
    const { slot, container } = dock(1440); expect(within(slot).getByTestId('poll-panel')).toBeInTheDocument(); expect(container.querySelector('[data-testid=poll-panel]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Hide the poll' })); expect(slot).toBeEmptyDOMElement(); fireEvent.click(screen.getByRole('button', { name: 'Poll' })); expect(slot).not.toBeEmptyDOMElement()
  })
  it.each([1280, 390])('at %i px it stays in the sidebar or over the bar', (px) => {
    const { slot, container } = dock(px); expect(slot).toBeEmptyDOMElement(); expect(container.querySelector('[data-testid=poll-panel]')).not.toBeNull()
  })
  it('Team Mood is shown when writing starts, takes no focus, and stays away once hidden', () => {
    width(1440); inPhase('write'); useEngagementStore.setState({ mood: mood({ open: false, answered: 3, counts: { happy: 2, sad: 1 } }), moodNews: true }); render(<><textarea aria-label="card" /><EngagementDock place="sidebar" /></>)
    screen.getByLabelText('card').focus(); expect(screen.getByTestId('mood-news')).toHaveTextContent('Happy: 2'); expect(screen.getByLabelText('card')).toHaveFocus()
    fireEvent.click(screen.getByRole('button', { name: 'Hide Team Mood' })); expect(screen.queryByTestId('mood-news')).toBeNull()
  })
  it.each([[false, { happy: 3 }], [true, null]])('no Team Mood by itself for who came later (%s) or with too few answers', (moodNews, counts) => {
    width(1440); inPhase('write'); useEngagementStore.setState({ mood: mood({ open: false, answered: counts ? 3 : 2, counts }), moodNews }); render(<EngagementDock place="sidebar" />); expect(screen.queryByTestId('mood-news')).toBeNull()
  })
})
