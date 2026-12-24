import { CONTACT_EMAIL } from '@/lib/legal-contact'

export function ContactEmail({ label }: { label: string }) {
  return (
    <p className="text-foreground/80">
      {label}:{' '}
      <a
        href={`mailto:${CONTACT_EMAIL}`}
        className="text-primary underline underline-offset-4 hover:text-primary/80 transition-colors"
      >
        {CONTACT_EMAIL}
      </a>
    </p>
  )
}
