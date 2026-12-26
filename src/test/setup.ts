import '@testing-library/jest-dom'
import { afterAll } from 'vitest'

// A window that is still open when the last test ends is closed by the clean-up, and Radix finishes that one
// timer later. Without this pause the document can be gone by then, and a green run ends with an error.
const wait = globalThis.setTimeout // the real one, also for a file that ends with fake timers
afterAll(() => new Promise<void>((resolve) => { wait(resolve, 5) }))
