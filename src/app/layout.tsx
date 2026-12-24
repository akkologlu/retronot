import type { Metadata } from 'next'
import { Inter } from 'next/font/google'
import './globals.css'
import { Toaster } from '@/components/ui/sonner'
import { ThemeProvider } from 'next-themes'
import { CookieConsentBanner } from '@/components/layout/cookie-consent'
import { VisitStatistics } from '@/components/layout/visit-statistics'

const inter = Inter({ subsets: ['latin'] })

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_BASE_URL || 'https://retronot.app'),
  title: 'RetroNot',
  description: 'Retros that stick. Run fast, focused retrospectives with your team.',
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className={inter.className}>
        <ThemeProvider attribute="class" defaultTheme="system" enableSystem>
          <a
            href="#main-content"
            className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-primary focus:px-4 focus:py-2 focus:text-primary-foreground focus:outline-none"
          >
            Skip to content
          </a>
          {children}
          <CookieConsentBanner />
          <Toaster />
        </ThemeProvider>
        <VisitStatistics />
      </body>
    </html>
  )
}
