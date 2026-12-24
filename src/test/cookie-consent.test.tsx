import { fireEvent, render, screen } from '@testing-library/react'
import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChangeCookieChoice, CookieConsentBanner } from '@/components/layout/cookie-consent'
import { VisitStatistics } from '@/components/layout/visit-statistics'
import { getCookieChoice, setCookieChoice } from '@/lib/cookie-choice'

type Props = { beforeSend: (event: object) => object | null }
const h = vi.hoisted(() => ({ sends: [] as Props['beforeSend'][] }))
vi.mock('@vercel/analytics/next', () => ({ Analytics: ({ beforeSend }: Props) => { h.sends[0] = beforeSend; return <i data-testid="visits" /> } }))
vi.mock('@vercel/speed-insights/next', () => ({ SpeedInsights: ({ beforeSend }: Props) => { h.sends[1] = beforeSend; return <i data-testid="speed" /> } }))

const page = <><CookieConsentBanner /><VisitStatistics /><ChangeCookieChoice /></>
const banner = () => screen.queryByRole('region', { name: 'Cookies' })
const statistics = () => [screen.queryByTestId('visits'), screen.queryByTestId('speed')].filter(Boolean).length
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

beforeEach(() => {
  setCookieChoice(null)
  localStorage.clear()
  h.sends = []
})
afterEach(() => vi.restoreAllMocks())

describe('the cookie banner', () => {
  it('asks, and nothing is counted before the answer', () => {
    render(page)
    expect(banner()).not.toBeNull()
    expect(statistics()).toBe(0)
  })

  it.each([['Essentials Only', 'essential', 0], ['Accept All', 'all', 2]] as const)('%s', (button, choice, count) => {
    const { unmount } = render(page)
    click(button)
    expect(banner()).toBeNull()
    expect(statistics()).toBe(count)
    unmount()
    render(page) // the next visit
    expect(getCookieChoice()).toBe(choice)
    expect(banner()).toBeNull()
    expect(statistics()).toBe(count)
  })

  it('taking the answer back stops the statistics at once and asks again', () => {
    render(page)
    click('Accept All')
    const event = { url: '/' }
    expect(h.sends.map((send) => send(event))).toEqual([event, event])
    click('Change your choice')
    expect(banner()).not.toBeNull()
    expect(statistics()).toBe(0)
    // The scripts are still in the page.
    expect(h.sends.map((send) => send(event))).toEqual([null, null])
  })

  it('an answer in another tab counts here', () => {
    render(page)
    localStorage.setItem('retronot-cookie-consent', '{"essential":true,"analytics":false}')
    fireEvent(window, new StorageEvent('storage'))
    expect(banner()).toBeNull()
  })

  it('closes where nothing can be stored, and counts a damaged value as no answer', () => {
    localStorage.setItem('retronot-cookie-consent', '{')
    render(page)
    expect(banner()).not.toBeNull()
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    click('Essentials Only')
    expect(banner()).toBeNull()
  })

  it('the server sends neither the banner nor the statistics', () => {
    setCookieChoice('all')
    expect(renderToString(<><CookieConsentBanner /><VisitStatistics /></>)).toBe('')
  })
})
