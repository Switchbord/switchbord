import { cn } from '@repo/design-system/lib/utils';
import { GeistMono } from 'geist/font/mono';
import localFont from 'next/font/local';
import stacks from './fonts.module.css';

/*
 * Self-hosted IBM Plex Sans and JetBrains Mono (woff2 vendored in ../fonts, see
 * ../fonts/README.md). next/font/google downloaded them from Google Fonts during
 * every `next build`, and that download intermittently failed builds.
 *
 * This reproduces what next/font/google generated:
 * - Google's CSS had one @font-face per weight per subset, each with a
 *   unicode-range, all in one family, so a browser fetches only the subsets a page
 *   uses. localFont has no per-src unicode-range, so each subset is its own
 *   localFont family with Google's range in `declarations`. fonts.module.css lists
 *   them back into the original variables (--font-inter, --font-sans, --font-mono)
 *   in the order the browser checked Google's faces: latin first, because Google
 *   declared it last. So every character resolves to the same file and glyph.
 * - Same discrete weights. The files are variable fonts, and discrete descriptors
 *   keep `.font-display`'s 510 on the 600 face, as before. Also display swap,
 *   font-stretch 100% (IBM Plex) and only latin preloaded (was subsets: ['latin']).
 * - The size-adjusted fallback faces are next/font/google's own; see fonts.module.css.
 * next/font needs literal options, hence the repetition.
 */

// latin (preloaded, as subsets: ['latin'] did)
const ibmPlexSansLatin = localFont({
  src: [
    { path: '../fonts/ibm-plex-sans/ibm-plex-sans-latin-wght-normal.woff2', weight: '400', style: 'normal' },
    { path: '../fonts/ibm-plex-sans/ibm-plex-sans-latin-wght-normal.woff2', weight: '500', style: 'normal' },
    { path: '../fonts/ibm-plex-sans/ibm-plex-sans-latin-wght-normal.woff2', weight: '600', style: 'normal' },
    { path: '../fonts/ibm-plex-sans/ibm-plex-sans-latin-wght-normal.woff2', weight: '700', style: 'normal' },
  ],
  display: 'swap',
  declarations: [
    { prop: 'font-stretch', value: '100%' },
    { prop: 'unicode-range', value: 'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD' },
  ],
  adjustFontFallback: false,
  variable: '--font-ibm-plex-sans-latin',
});

// latin-ext
const ibmPlexSansLatinExt = localFont({
  src: [
    { path: '../fonts/ibm-plex-sans/ibm-plex-sans-latin-ext-wght-normal.woff2', weight: '400', style: 'normal' },
    { path: '../fonts/ibm-plex-sans/ibm-plex-sans-latin-ext-wght-normal.woff2', weight: '500', style: 'normal' },
    { path: '../fonts/ibm-plex-sans/ibm-plex-sans-latin-ext-wght-normal.woff2', weight: '600', style: 'normal' },
    { path: '../fonts/ibm-plex-sans/ibm-plex-sans-latin-ext-wght-normal.woff2', weight: '700', style: 'normal' },
  ],
  display: 'swap',
  declarations: [
    { prop: 'font-stretch', value: '100%' },
    { prop: 'unicode-range', value: 'U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF' },
  ],
  adjustFontFallback: false,
  preload: false,
  variable: '--font-ibm-plex-sans-latin-ext',
});

// vietnamese
const ibmPlexSansVietnamese = localFont({
  src: [
    { path: '../fonts/ibm-plex-sans/ibm-plex-sans-vietnamese-wght-normal.woff2', weight: '400', style: 'normal' },
    { path: '../fonts/ibm-plex-sans/ibm-plex-sans-vietnamese-wght-normal.woff2', weight: '500', style: 'normal' },
    { path: '../fonts/ibm-plex-sans/ibm-plex-sans-vietnamese-wght-normal.woff2', weight: '600', style: 'normal' },
    { path: '../fonts/ibm-plex-sans/ibm-plex-sans-vietnamese-wght-normal.woff2', weight: '700', style: 'normal' },
  ],
  display: 'swap',
  declarations: [
    { prop: 'font-stretch', value: '100%' },
    { prop: 'unicode-range', value: 'U+0102-0103, U+0110-0111, U+0128-0129, U+0168-0169, U+01A0-01A1, U+01AF-01B0, U+0300-0301, U+0303-0304, U+0308-0309, U+0323, U+0329, U+1EA0-1EF9, U+20AB' },
  ],
  adjustFontFallback: false,
  preload: false,
  variable: '--font-ibm-plex-sans-vietnamese',
});

// greek
const ibmPlexSansGreek = localFont({
  src: [
    { path: '../fonts/ibm-plex-sans/ibm-plex-sans-greek-wght-normal.woff2', weight: '400', style: 'normal' },
    { path: '../fonts/ibm-plex-sans/ibm-plex-sans-greek-wght-normal.woff2', weight: '500', style: 'normal' },
    { path: '../fonts/ibm-plex-sans/ibm-plex-sans-greek-wght-normal.woff2', weight: '600', style: 'normal' },
    { path: '../fonts/ibm-plex-sans/ibm-plex-sans-greek-wght-normal.woff2', weight: '700', style: 'normal' },
  ],
  display: 'swap',
  declarations: [
    { prop: 'font-stretch', value: '100%' },
    { prop: 'unicode-range', value: 'U+0370-0377, U+037A-037F, U+0384-038A, U+038C, U+038E-03A1, U+03A3-03FF' },
  ],
  adjustFontFallback: false,
  preload: false,
  variable: '--font-ibm-plex-sans-greek',
});

// cyrillic
const ibmPlexSansCyrillic = localFont({
  src: [
    { path: '../fonts/ibm-plex-sans/ibm-plex-sans-cyrillic-wght-normal.woff2', weight: '400', style: 'normal' },
    { path: '../fonts/ibm-plex-sans/ibm-plex-sans-cyrillic-wght-normal.woff2', weight: '500', style: 'normal' },
    { path: '../fonts/ibm-plex-sans/ibm-plex-sans-cyrillic-wght-normal.woff2', weight: '600', style: 'normal' },
    { path: '../fonts/ibm-plex-sans/ibm-plex-sans-cyrillic-wght-normal.woff2', weight: '700', style: 'normal' },
  ],
  display: 'swap',
  declarations: [
    { prop: 'font-stretch', value: '100%' },
    { prop: 'unicode-range', value: 'U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116' },
  ],
  adjustFontFallback: false,
  preload: false,
  variable: '--font-ibm-plex-sans-cyrillic',
});

// cyrillic-ext
const ibmPlexSansCyrillicExt = localFont({
  src: [
    { path: '../fonts/ibm-plex-sans/ibm-plex-sans-cyrillic-ext-wght-normal.woff2', weight: '400', style: 'normal' },
    { path: '../fonts/ibm-plex-sans/ibm-plex-sans-cyrillic-ext-wght-normal.woff2', weight: '500', style: 'normal' },
    { path: '../fonts/ibm-plex-sans/ibm-plex-sans-cyrillic-ext-wght-normal.woff2', weight: '600', style: 'normal' },
    { path: '../fonts/ibm-plex-sans/ibm-plex-sans-cyrillic-ext-wght-normal.woff2', weight: '700', style: 'normal' },
  ],
  display: 'swap',
  declarations: [
    { prop: 'font-stretch', value: '100%' },
    { prop: 'unicode-range', value: 'U+0460-052F, U+1C80-1C8A, U+20B4, U+2DE0-2DFF, U+A640-A69F, U+FE2E-FE2F' },
  ],
  adjustFontFallback: false,
  preload: false,
  variable: '--font-ibm-plex-sans-cyrillic-ext',
});

// latin (preloaded, as subsets: ['latin'] did)
const jetBrainsMonoLatin = localFont({
  src: [
    { path: '../fonts/jetbrains-mono/jetbrains-mono-latin-wght-normal.woff2', weight: '400', style: 'normal' },
    { path: '../fonts/jetbrains-mono/jetbrains-mono-latin-wght-normal.woff2', weight: '500', style: 'normal' },
  ],
  display: 'swap',
  declarations: [
    { prop: 'unicode-range', value: 'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD' },
  ],
  adjustFontFallback: false,
  variable: '--font-jetbrains-mono-latin',
});

// latin-ext
const jetBrainsMonoLatinExt = localFont({
  src: [
    { path: '../fonts/jetbrains-mono/jetbrains-mono-latin-ext-wght-normal.woff2', weight: '400', style: 'normal' },
    { path: '../fonts/jetbrains-mono/jetbrains-mono-latin-ext-wght-normal.woff2', weight: '500', style: 'normal' },
  ],
  display: 'swap',
  declarations: [
    { prop: 'unicode-range', value: 'U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF' },
  ],
  adjustFontFallback: false,
  preload: false,
  variable: '--font-jetbrains-mono-latin-ext',
});

// vietnamese
const jetBrainsMonoVietnamese = localFont({
  src: [
    { path: '../fonts/jetbrains-mono/jetbrains-mono-vietnamese-wght-normal.woff2', weight: '400', style: 'normal' },
    { path: '../fonts/jetbrains-mono/jetbrains-mono-vietnamese-wght-normal.woff2', weight: '500', style: 'normal' },
  ],
  display: 'swap',
  declarations: [
    { prop: 'unicode-range', value: 'U+0102-0103, U+0110-0111, U+0128-0129, U+0168-0169, U+01A0-01A1, U+01AF-01B0, U+0300-0301, U+0303-0304, U+0308-0309, U+0323, U+0329, U+1EA0-1EF9, U+20AB' },
  ],
  adjustFontFallback: false,
  preload: false,
  variable: '--font-jetbrains-mono-vietnamese',
});

// greek
const jetBrainsMonoGreek = localFont({
  src: [
    { path: '../fonts/jetbrains-mono/jetbrains-mono-greek-wght-normal.woff2', weight: '400', style: 'normal' },
    { path: '../fonts/jetbrains-mono/jetbrains-mono-greek-wght-normal.woff2', weight: '500', style: 'normal' },
  ],
  display: 'swap',
  declarations: [
    { prop: 'unicode-range', value: 'U+0370-0377, U+037A-037F, U+0384-038A, U+038C, U+038E-03A1, U+03A3-03FF' },
  ],
  adjustFontFallback: false,
  preload: false,
  variable: '--font-jetbrains-mono-greek',
});

// cyrillic
const jetBrainsMonoCyrillic = localFont({
  src: [
    { path: '../fonts/jetbrains-mono/jetbrains-mono-cyrillic-wght-normal.woff2', weight: '400', style: 'normal' },
    { path: '../fonts/jetbrains-mono/jetbrains-mono-cyrillic-wght-normal.woff2', weight: '500', style: 'normal' },
  ],
  display: 'swap',
  declarations: [
    { prop: 'unicode-range', value: 'U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116' },
  ],
  adjustFontFallback: false,
  preload: false,
  variable: '--font-jetbrains-mono-cyrillic',
});

// cyrillic-ext
const jetBrainsMonoCyrillicExt = localFont({
  src: [
    { path: '../fonts/jetbrains-mono/jetbrains-mono-cyrillic-ext-wght-normal.woff2', weight: '400', style: 'normal' },
    { path: '../fonts/jetbrains-mono/jetbrains-mono-cyrillic-ext-wght-normal.woff2', weight: '500', style: 'normal' },
  ],
  display: 'swap',
  declarations: [
    { prop: 'unicode-range', value: 'U+0460-052F, U+1C80-1C8A, U+20B4, U+2DE0-2DFF, U+A640-A69F, U+FE2E-FE2F' },
  ],
  adjustFontFallback: false,
  preload: false,
  variable: '--font-jetbrains-mono-cyrillic-ext',
});

export const fonts = cn(
  ibmPlexSansLatin.variable,
  ibmPlexSansLatinExt.variable,
  ibmPlexSansVietnamese.variable,
  ibmPlexSansGreek.variable,
  ibmPlexSansCyrillic.variable,
  ibmPlexSansCyrillicExt.variable,
  jetBrainsMonoLatin.variable,
  jetBrainsMonoLatinExt.variable,
  jetBrainsMonoVietnamese.variable,
  jetBrainsMonoGreek.variable,
  jetBrainsMonoCyrillic.variable,
  jetBrainsMonoCyrillicExt.variable,
  // --font-inter and --font-sans (both IBM Plex Sans), --font-mono (JetBrains Mono)
  stacks.ibmPlexSans,
  stacks.jetBrainsMono,
  GeistMono.variable,
  'touch-manipulation font-sans antialiased'
);

// The JetBrains Mono faces without the fallback: what the family name "JetBrains Mono"
// matched under next/font/google. For canvas text, which cannot read CSS variables.
export const jetBrainsMonoFontFamily = [
  jetBrainsMonoLatin,
  jetBrainsMonoLatinExt,
  jetBrainsMonoVietnamese,
  jetBrainsMonoGreek,
  jetBrainsMonoCyrillic,
  jetBrainsMonoCyrillicExt,
]
  .map((font) => font.style.fontFamily)
  .join(', ');
