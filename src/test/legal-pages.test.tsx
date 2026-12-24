/** The contact address of the legal pages, and what the pages must not say. */
import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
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
