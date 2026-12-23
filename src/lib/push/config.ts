export interface PushConfig {
  publicKey: string
  privateKey: string
  subject: string
  senderSecret: string
}

const RULES = {
  VAPID_PUBLIC_KEY: /^[A-Za-z0-9_-]{87}$/,
  VAPID_PRIVATE_KEY: /^[A-Za-z0-9_-]{43}$/,
  VAPID_SUBJECT: /^(mailto:[^\s@]+@[^\s@]+|https:\/\/[^\s/]+\S*)$/,
  PUSH_SENDER_SECRET: /^\S{32,}$/,
}

/** The variables that are missing or malformed. Names only: some of them are secret. */
export const pushConfigProblems = () =>
  Object.entries(RULES).flatMap(([name, rule]) => (rule.test(process.env[name] ?? '') ? [] : [name]))

/**
 * Only for the server: hand nothing but `publicKey` to the browser. Null when
 * notifications are not set up here; then the pages show nothing about them and
 * nothing is sent. See docs/notifications.md.
 */
export function pushConfig(): PushConfig | null {
  if (pushConfigProblems().length > 0) return null
  return {
    publicKey: process.env.VAPID_PUBLIC_KEY!,
    privateKey: process.env.VAPID_PRIVATE_KEY!,
    subject: process.env.VAPID_SUBJECT!,
    senderSecret: process.env.PUSH_SENDER_SECRET!,
  }
}
