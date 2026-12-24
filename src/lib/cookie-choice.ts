import { useSyncExternalStore } from 'react'

const KEY = 'retronot-cookie-consent'
const CHANGED = 'retronot:cookie-choice'

export type CookieChoice = 'all' | 'essential'

// For browsers that do not let us store anything: the banner must still close.
let unsaved: CookieChoice | null = null

/** What this browser answered in the cookie banner; null before the answer. */
export function getCookieChoice(): CookieChoice | null {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { analytics?: boolean } | null
    if (saved) return saved.analytics === true ? 'all' : 'essential'
  } catch {
    // blocked storage or a damaged value
  }
  return unsaved
}

/** null asks again. */
export function setCookieChoice(choice: CookieChoice | null) {
  unsaved = choice
  try {
    if (choice) localStorage.setItem(KEY, JSON.stringify({ essential: true, analytics: choice === 'all', timestamp: new Date().toISOString() }))
    else localStorage.removeItem(KEY)
  } catch {
    // kept in `unsaved` until the page is left
  }
  window.dispatchEvent(new Event(CHANGED))
}

function subscribe(changed: () => void) {
  window.addEventListener(CHANGED, changed)
  window.addEventListener('storage', changed) // answered in another tab
  return () => {
    window.removeEventListener(CHANGED, changed)
    window.removeEventListener('storage', changed)
  }
}

/** undefined while the server renders and until the browser has been read. */
export function useCookieChoice() {
  return useSyncExternalStore<CookieChoice | null | undefined>(subscribe, getCookieChoice, () => undefined)
}
