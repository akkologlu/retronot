import type { MetadataRoute } from 'next'

// iPhones and iPads only deliver notifications to a site that was added to the
// Home Screen, and only treat it as an app because of this file.
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: '/',
    name: 'RetroNot',
    short_name: 'RetroNot',
    description: 'Retros that stick. Run fast, focused retrospectives with your team.',
    start_url: '/dashboard',
    scope: '/',
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: '#F59E0B',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
  }
}
