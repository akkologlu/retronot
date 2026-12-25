/** The contact address of the legal pages, and what the pages must not say. */
import { render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import CookiePolicyPage from '@/app/cookie-policy/page'
import KvkkPage from '@/app/kvkk/page'
import PrivacyPage from '@/app/privacy/page'
import TermsPage from '@/app/terms/page'

const pages = [
  ['privacy', PrivacyPage, 1],
  ['kvkk', KvkkPage, 2],
  ['cookies', CookiePolicyPage, 1],
  ['terms', TermsPage, 1],
] as const

describe.each(pages)('%s', (_name, Page, times) => {
  const open = () => {
    const { container } = render(<Page />)
    return { html: container.innerHTML, mail: [...container.querySelectorAll('a[href^="mailto:"]')].map((a) => [a.getAttribute('href'), a.textContent]) }
  }

  it('links to the one contact address', () => {
    const { html, mail } = open()
    expect(mail).toEqual(Array(times).fill(['mailto:retronotinfo@gmail.com', 'retronotinfo@gmail.com']))
    expect(html).not.toMatch(/CONTACT_EMAIL|not available yet|henüz yayımlanmadı/)
  })

  it('names the right site', () => {
    const { html } = open()
    expect(html).toContain('retronot.com')
    expect(html).not.toContain('retronot.app')
  })

  it('says nothing about AI, which RetroNot does not have', () => {
    expect(open().html).not.toMatch(/\bAI\b|OpenAI|Gemini|Groq|yapay zek/i)
  })
})

it('the cookie policy names what the browser keeps about notifications', () => {
  const { container } = render(<CookiePolicyPage />)
  expect(container.textContent).toContain('retronot-notifications:*')
})

describe('moods, reactions and polls', () => {
  const text = (Page: () => React.ReactNode) => render(<Page />).container.textContent!.replace(/\s+/g, ' ')
  afterEach(() => { vi.unstubAllEnvs() })

  it.each([
    ['privacy', PrivacyPage, ['Mood check-in', 'Poll answers', 'Card reactions', 'Card moods', 'delete the single ones', 'three or more answers', 'let people guess', 'Mood & Poll Answers', 'within 24 hours', 'older ones once an hour']],
    ['kvkk', KvkkPage, ['Ruh hali yanıtı', 'Anket yanıtı', 'Kart tepkileri', 'Kart görünümü', 'tek tek yanıtlar silinir', 'en az üç yanıt', 'tahmin edilebilir', 'Ruh hali ve anket yanıtları', '24 saat içinde silinir', 'saatte bir silinir']],
  ] as const)('%s says what is stored, what others see and for how long', (_name, Page, words) => {
    const shown = text(Page)
    words.forEach((word) => expect(shown).toContain(word))
    // Nobody checked how long backups are kept.
    expect(shown).not.toMatch(/up to 30 days beyond deletion|silme sonrasında 30 gün/)
  })

  it.each([
    ['privacy', PrivacyPage, /Live reactions/],
    ['kvkk', KvkkPage, /canlı tepkiler/],
    ['cookies', CookiePolicyPage, /live reactions/],
  ] as const)('%s speaks of live reactions only where there are some', (_name, Page, words) => {
    vi.stubEnv('NEXT_PUBLIC_LIVE_REACTIONS', '')
    expect(text(Page)).not.toMatch(words)
    vi.stubEnv('NEXT_PUBLIC_LIVE_REACTIONS', 'on')
    expect(text(Page)).toMatch(words)
  })
})
