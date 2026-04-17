import { cn } from '@repo/design-system/lib/utils';
import { IBM_Plex_Sans, JetBrains_Mono } from 'next/font/google';
import { GeistMono } from 'geist/font/mono';

const ibmPlexSans = IBM_Plex_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-inter',
});

// Expose --font-sans and --font-mono variables that design-token utilities
// (.font-display / .font-ui / .font-mono-ui) reference. JetBrains Mono is a
// variable font and supports the 510 weight used by `.font-display`.
const sansUi = IBM_Plex_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-sans',
});

const jetBrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  weight: ['400', '500'],
  variable: '--font-mono',
  display: 'swap',
});

export const fonts = cn(
  ibmPlexSans.variable,
  sansUi.variable,
  GeistMono.variable,
  jetBrainsMono.variable,
  'touch-manipulation font-sans antialiased'
);
