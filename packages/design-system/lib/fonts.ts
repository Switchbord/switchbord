import { cn } from '@repo/design-system/lib/utils';
import { IBM_Plex_Sans } from 'next/font/google';
import { GeistMono } from 'geist/font/mono';

const ibmPlexSans = IBM_Plex_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-inter',
});

export const fonts = cn(
  ibmPlexSans.variable,
  GeistMono.variable,
  'touch-manipulation font-sans antialiased'
);
