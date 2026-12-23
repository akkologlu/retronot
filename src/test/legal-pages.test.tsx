/** The contact addresses of the legal pages, before and after they are set, and what the pages must not say. */
import { render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import CookiePolicyPage from '@/app/cookie-policy/page'
import KvkkPage from '@/app/kvkk/page'
import PrivacyPage from '@/app/privacy/page'
import TermsPage from '@/app/terms/page'
import { LEGAL_CONTACTS, legalContact } from '@/lib/legal-contact'

const before = { ...LEGAL_CONTACTS }
const PLACEHOLDERS = { privacy: '[PRIVACY_CONTACT_EMAIL]', support: '[SUPPORT_CONTACT_EMAIL]' }
const ADDRESSES = { privacy: 'privacy@example.test', support: 'support@example.test' }
afterEach(() => { Object.assign(LEGAL_CONTACTS, before) })

const pages = [
  ['privacy', PrivacyPage, 'Email: not available yet', ['privacy', 'support']],
  ['kvkk', KvkkPage, 'E-posta: henüz yayımlanmadı', ['privacy', 'privacy', 'support']],
  ['cookies', CookiePolicyPage, 'Email: not available yet', ['privacy']],
  ['terms', TermsPage, 'Email: not available yet', ['support']],
] as const

describe.each(pages)('%s', (_name, Page, missing, contacts) => {
  const open = () => {
    const { container } = render(<Page />)
    return { text: container.textContent!, html: container.innerHTML, mail: [...container.querySelectorAll('a[href^="mailto:"]')].map((a) => a.getAttribute('href')) }
  }

  it('without addresses: says so, and shows neither a placeholder nor a link to one', () => {
    Object.assign(LEGAL_CONTACTS, PLACEHOLDERS)
    const { text, html, mail } = open()
    expect(text).toContain(missing)
    expect(html).not.toMatch(/CONTACT_EMAIL|mailto:|@/)
    expect(text).not.toMatch(/(General|Genel):/)
    expect(mail).toEqual([])
  })

  it('with addresses: links to them', () => {
    Object.assign(LEGAL_CONTACTS, ADDRESSES)
    const { text, mail } = open()
    expect(mail).toEqual(contacts.map((kind) => `mailto:${ADDRESSES[kind]}`))
    expect(text).not.toContain(missing)
  })

  it('names the right site', () => {
    const { html } = open()
    expect(html).toContain('retronot.com')
    expect(html).not.toContain('retronot.app')
  })
})

it.each(['', 'privacy', '[A]@[B].com', 'a@b', 'a b@example.test', 'a@example.test?bcc=x'])('%j is no address', (value) => {
  LEGAL_CONTACTS.privacy = value
  expect(legalContact('privacy')).toBeNull()
})

it('the cookie policy names what the browser keeps about notifications', () => {
  const { container } = render(<CookiePolicyPage />)
  expect(container.textContent).toContain('retronot-notifications:*')
})
