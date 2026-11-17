import { cn } from "@repo/design-system/lib/utils";
import localFont from "next/font/local";
import stacks from "./fonts.module.css";

/* Web-only display and terminal faces. Body stays IBM Plex Sans (design-system).
   Aleo carries headlines (editorial slab). VT323 carries ASCII/eyebrow/tick
   accents. Both load once at the root, so there is no FOUT/CLS.

   Self-hosted (woff2 vendored in ../fonts, see ../fonts/README.md) instead of
   next/font/google, which downloaded them during `next build`. Same approach as
   @repo/design-system/lib/fonts: one localFont family per Google subset with
   Google's unicode-range, joined into --font-display / --font-terminal by
   fonts.module.css (latin first), the same weights, display swap, latin-only
   preload, and next/font/google's own fallback faces (Times New Roman for
   Aleo, Arial for VT323). next/font needs literal options, hence the repetition. */

// latin (preloaded, as subsets: ['latin'] did)
const aleoLatin = localFont({
	src: [
		{
			path: "../fonts/aleo/aleo-latin-wght-normal.woff2",
			weight: "300",
			style: "normal",
		},
		{
			path: "../fonts/aleo/aleo-latin-wght-normal.woff2",
			weight: "400",
			style: "normal",
		},
	],
	display: "swap",
	declarations: [
		{
			prop: "unicode-range",
			value:
				"U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
		},
	],
	adjustFontFallback: false,
	variable: "--font-aleo-latin",
});

// latin-ext
const aleoLatinExt = localFont({
	src: [
		{
			path: "../fonts/aleo/aleo-latin-ext-wght-normal.woff2",
			weight: "300",
			style: "normal",
		},
		{
			path: "../fonts/aleo/aleo-latin-ext-wght-normal.woff2",
			weight: "400",
			style: "normal",
		},
	],
	display: "swap",
	declarations: [
		{
			prop: "unicode-range",
			value:
				"U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF",
		},
	],
	adjustFontFallback: false,
	preload: false,
	variable: "--font-aleo-latin-ext",
});

// vietnamese
const aleoVietnamese = localFont({
	src: [
		{
			path: "../fonts/aleo/aleo-vietnamese-wght-normal.woff2",
			weight: "300",
			style: "normal",
		},
		{
			path: "../fonts/aleo/aleo-vietnamese-wght-normal.woff2",
			weight: "400",
			style: "normal",
		},
	],
	display: "swap",
	declarations: [
		{
			prop: "unicode-range",
			value:
				"U+0102-0103, U+0110-0111, U+0128-0129, U+0168-0169, U+01A0-01A1, U+01AF-01B0, U+0300-0301, U+0303-0304, U+0308-0309, U+0323, U+0329, U+1EA0-1EF9, U+20AB",
		},
	],
	adjustFontFallback: false,
	preload: false,
	variable: "--font-aleo-vietnamese",
});

// latin (preloaded, as subsets: ['latin'] did)
const vt323Latin = localFont({
	src: [
		{
			path: "../fonts/vt323/vt323-latin-400-normal.woff2",
			weight: "400",
			style: "normal",
		},
	],
	display: "swap",
	declarations: [
		{
			prop: "unicode-range",
			value:
				"U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
		},
	],
	adjustFontFallback: false,
	variable: "--font-vt323-latin",
});

// latin-ext
const vt323LatinExt = localFont({
	src: [
		{
			path: "../fonts/vt323/vt323-latin-ext-400-normal.woff2",
			weight: "400",
			style: "normal",
		},
	],
	display: "swap",
	declarations: [
		{
			prop: "unicode-range",
			value:
				"U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF",
		},
	],
	adjustFontFallback: false,
	preload: false,
	variable: "--font-vt323-latin-ext",
});

// vietnamese
const vt323Vietnamese = localFont({
	src: [
		{
			path: "../fonts/vt323/vt323-vietnamese-400-normal.woff2",
			weight: "400",
			style: "normal",
		},
	],
	display: "swap",
	declarations: [
		{
			prop: "unicode-range",
			value:
				"U+0102-0103, U+0110-0111, U+0128-0129, U+0168-0169, U+01A0-01A1, U+01AF-01B0, U+0300-0301, U+0303-0304, U+0308-0309, U+0323, U+0329, U+1EA0-1EF9, U+20AB",
		},
	],
	adjustFontFallback: false,
	preload: false,
	variable: "--font-vt323-vietnamese",
});

export const webFonts = cn(
	aleoLatin.variable,
	aleoLatinExt.variable,
	aleoVietnamese.variable,
	vt323Latin.variable,
	vt323LatinExt.variable,
	vt323Vietnamese.variable,
	// --font-display (Aleo), --font-terminal (VT323)
	stacks.aleo,
	stacks.vt323,
);

// The VT323 faces without the fallback: what the family name "VT323" matched
// under next/font/google. For canvas text, which cannot read CSS variables.
export const vt323FontFamily = [vt323Latin, vt323LatinExt, vt323Vietnamese]
	.map((font) => font.style.fontFamily)
	.join(", ");
