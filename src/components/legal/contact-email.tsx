import { legalContact, type LEGAL_CONTACTS } from '@/lib/legal-contact'

interface ContactEmailProps {
  kind: keyof typeof LEGAL_CONTACTS
  label: string
  /** Shown while there is no address. Without it, the whole line is left out. */
  missing?: string
}

export function ContactEmail({ kind, label, missing }: ContactEmailProps) {
  const address = legalContact(kind)
  if (!address && !missing) return null
  return (
    <p className="text-foreground/80">
      {label}:{' '}
      {address ? (
        <a
          href={`mailto:${address}`}
          className="text-primary underline underline-offset-4 hover:text-primary/80 transition-colors"
        >
          {address}
        </a>
      ) : (
        missing
      )}
    </p>
  )
}
