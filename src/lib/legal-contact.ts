/**
 * The contact addresses of the legal pages. This is the only place where they are set.
 *
 * TODO before launch: replace both placeholders with addresses somebody reads. Until then
 * the pages say that there is no address yet; a placeholder is never shown.
 */
export const LEGAL_CONTACTS = {
  privacy: '[PRIVACY_CONTACT_EMAIL]',
  support: '[SUPPORT_CONTACT_EMAIL]',
}

/** Null as long as it is not a real address. */
export function legalContact(kind: keyof typeof LEGAL_CONTACTS): string | null {
  const address = LEGAL_CONTACTS[kind]
  return /^[\w.+-]+@[\w-]+(\.[\w-]+)+$/.test(address) ? address : null
}
