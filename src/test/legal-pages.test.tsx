/** The contact for requests about personal data, and what the legal pages must not say. */
import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import CookiePolicyPage from '@/app/cookie-policy/page'
import KvkkPage from '@/app/kvkk/page'
import PrivacyPage from '@/app/privacy/page'
import TermsPage from '@/app/terms/page'
import { PRIVACY_CONTACT_EMAIL } from '@/lib/legal-contact'

const pages = { privacy: [PrivacyPage, 3], kvkk: [KvkkPage, 3], cookies: [CookiePolicyPage, 1], terms: [TermsPage, 0] } as const

describe.each(Object.entries(pages))('%s', (_name, [Page, contacts]) => {
  it('shows the one contact address, and links to no placeholder', () => {
    const { container } = render(<Page />)
    const text = container.textContent!
    expect(text).not.toContain('privacy@retronot.app')
    expect(text.split(PRIVACY_CONTACT_EMAIL)).toHaveLength(contacts + 1)
    for (const link of container.querySelectorAll('a[href^="mailto:"]')) expect(link.getAttribute('href')).toMatch(/^mailto:[^[\]]+@[^[\]]+$/)
  })
})

it('the cookie policy names what the browser keeps about notifications', () => {
  const { container } = render(<CookiePolicyPage />)
  expect(container.textContent).toContain('retronot-notifications:*')
})
