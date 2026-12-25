import type { ComponentProps, ReactNode } from 'react'
import { cn } from '@/lib/utils'

/** An icon with a small word under it: there is no room for more, and an icon alone says too little. */
export function DockButton({ label, icon, badge, className, ...props }: { label: string; icon: ReactNode; badge?: boolean } & ComponentProps<'button'>) {
  return (
    <button
      type="button"
      className={cn(
        'relative flex h-11 min-w-12 flex-1 flex-col items-center justify-center gap-0.5 rounded-md text-[10px] font-medium text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-expanded:bg-accent aria-expanded:text-foreground max-md:max-w-20',
        className,
      )}
      {...props}
    >
      {icon}
      {label}
      {badge && <span className="absolute right-2 top-1 h-2 w-2 rounded-full bg-primary" aria-hidden="true" />}
    </button>
  )
}
