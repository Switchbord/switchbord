import { cn } from '@repo/design-system/lib/utils';
import localFont from 'next/font/local';
import stacks from './fonts.module.css';
import { ibmPlexSans } from './ibm-plex-sans';

/*
 * apps/app's root-layout fonts. next/font preloads every family declared in a
 * module the layout imports, on every page, so this is not ./fonts.ts:
 * - No JetBrains Mono. apps/app never uses it (only apps/web does), yet its
 *   latin face was preloaded on every page.
 * - Geist Mono, not preloaded. apps/app only uses it for `.font-mono`
 *   (globals.css maps --font-mono to --font-geist-mono), so pages that show no
 *   monospace text no longer download it up front. `geist/font/mono` hardcodes
 *   preload, hence this localFont with geist's own options and the same file,
 *   vendored in ../fonts/geist-mono (see ../fonts/README.md).
 * IBM Plex Sans is unchanged: only its latin face is preloaded.
 */
const geistMono = localFont({
  src: '../fonts/geist-mono/geist-mono-variable.woff2',
  variable: '--font-geist-mono',
  adjustFontFallback: false,
  fallback: [
    'ui-monospace',
    'SFMono-Regular',
    'Roboto Mono',
    'Menlo',
    'Monaco',
    'Liberation Mono',
    'DejaVu Sans Mono',
    'Courier New',
    'monospace',
  ],
  weight: '100 900',
  preload: false,
});

export const fonts = cn(
  ibmPlexSans,
  // --font-inter and --font-sans (both IBM Plex Sans)
  stacks.ibmPlexSans,
  geistMono.variable,
  'touch-manipulation font-sans antialiased'
);
