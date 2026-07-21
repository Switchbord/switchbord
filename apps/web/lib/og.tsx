/**
 * Shared Open Graph image template for the Switchbord marketing site.
 *
 * Used by every route's opengraph-image.tsx file. Renders a 1200×630 card in
 * the landing aesthetic: warm-paper background, ink wordmark, an emerald ASCII
 * switchboard backdrop (deterministic — stable across builds), serif-weight
 * title, and a ✓✓ delivered glyph.
 *
 * The wordmark is read from the public/ directory so this works in both
 * Node.js and Edge runtimes without needing fs access.
 */

import { ImageResponse } from "next/og";
export const OG_WIDTH = 1200;
export const OG_HEIGHT = 630;

// Warm paper + emerald, matching the new landing aesthetic.
const PAPER = "#fafaf8";
const INK = "#10160f";
const EMERALD = "#059669";
const EMERALD_DIM = "#a7c4b5";
const MUTED = "#5a6258";

interface OgImageOptions {
	title: string;
	description: string;
	/** Optional category label shown above the title, e.g. "Compare" or "Changelog" */
	category?: string;
	wordmarkDataUrl: string;
}

/**
 * Deterministic pseudo-random (no Math.random — OG renders must be stable
 * across builds so the cached image doesn't regenerate differently).
 */
const prand = (seed: number) => {
	let s = seed % 2147483647;
	if (s <= 0) s += 2147483646;
	return () => {
		s = (s * 16807) % 2147483647;
		return (s - 1) / 2147483646;
	};
};

/**
 * ASCII switchboard backdrop — a field of drifting glyphs over a jack grid,
 * rendered as a static decorative layer behind the card content. Deterministic
 * so the OG image is stable. Emerald ink on paper, like the live hero.
 */
const SwitchboardBackdrop = () => {
	const rand = prand(20260721);
	const cols = 30;
	const rows = 15;
	const glyphs = "abcdefghijklmnopqrstuvwxyz0123456789-+=*·";
	const cells: { x: number; y: number; ch: string; hot: boolean }[] = [];
	for (let r = 0; r < rows; r++) {
		for (let c = 0; c < cols; c++) {
			if (rand() < 0.62) continue; // present enough to read as a field
			cells.push({
				x: c * 40 + 12,
				y: r * 40 + 20,
				ch: glyphs[Math.floor(rand() * glyphs.length)],
				hot: rand() < 0.2,
			});
		}
	}
	// jack grid along the bottom
	const jacks: number[] = [];
	for (let c = 0; c < 34; c++) jacks.push(c * 36 + 18);
	return (
		<div
			style={{
				position: "absolute",
				top: 0,
				left: 0,
				width: OG_WIDTH,
				height: OG_HEIGHT,
				display: "flex",
				overflow: "hidden",
			}}
		>
			{cells.map((cell) => (
				<div
					key={`c${cell.x}-${cell.y}`}
					style={{
						position: "absolute",
						left: cell.x,
						top: cell.y,
						fontSize: 21,
						fontFamily: "JetBrainsMono",
						color: cell.hot ? EMERALD : EMERALD_DIM,
						opacity: cell.hot ? 0.95 : 0.7,
					}}
				>
					{cell.ch}
				</div>
			))}
			{jacks.map((x) => (
				<div
					key={`j${x}`}
					style={{
						position: "absolute",
						left: x,
						top: OG_HEIGHT - 58,
						fontSize: 23,
						fontFamily: "JetBrainsMono",
						color: EMERALD,
						opacity: 0.9,
					}}
				>
					o
				</div>
			))}
			{/* soft paper wash so the text reads over the field (kept translucent so
			    the switchboard texture stays visible at the edges) */}
			<div
				style={{
					position: "absolute",
					top: 0,
					left: 0,
					width: OG_WIDTH,
					height: OG_HEIGHT,
					background:
						"radial-gradient(62% 52% at 42% 50%, rgba(250,250,248,0.78) 0%, rgba(250,250,248,0.34) 54%, rgba(250,250,248,0.02) 100%)",
				}}
			/>
		</div>
	);
};

export async function buildOgImage({
	title,
	description,
	category,
	wordmarkDataUrl,
}: OgImageOptions): Promise<ImageResponse> {
	return new ImageResponse(
		<div
			style={{
				width: OG_WIDTH,
				height: OG_HEIGHT,
				background: PAPER,
				display: "flex",
				flexDirection: "column",
				justifyContent: "space-between",
				padding: "64px 72px",
				fontFamily: "sans-serif",
				position: "relative",
			}}
		>
			<SwitchboardBackdrop />

			{/* Wordmark (recolored to ink via filter on the transparent PNG) */}
			{/* biome-ignore lint/performance/noImgElement: ImageResponse context — next/image not available here */}
			<img
				src={wordmarkDataUrl}
				width={220}
				height={63}
				style={{ objectFit: "contain", objectPosition: "left" }}
				alt="Switchbord"
			/>

			{/* Content block */}
			<div
				style={{
					display: "flex",
					flexDirection: "column",
					gap: 16,
					maxWidth: 860,
					position: "relative",
				}}
			>
				{category && (
					<div
						style={{
							display: "flex",
							alignItems: "center",
							gap: 8,
						}}
					>
						<div
							style={{
								width: 28,
								height: 3,
								background: EMERALD,
								borderRadius: 2,
							}}
						/>
						<span
							style={{
								fontSize: 18,
								fontWeight: 500,
								color: EMERALD,
								letterSpacing: "0.04em",
								textTransform: "uppercase",
								fontFamily: "JetBrainsMono",
							}}
						>
							{category}
						</span>
					</div>
				)}

				<div
					style={{
						fontSize: title.length > 40 ? 46 : 58,
						fontWeight: 400,
						color: INK,
						lineHeight: 1.06,
						letterSpacing: "-0.02em",
					}}
				>
					{title}
				</div>

				<div
					style={{
						fontSize: 24,
						color: MUTED,
						lineHeight: 1.4,
						maxWidth: 760,
					}}
				>
					{description}
				</div>
			</div>

			{/* Bottom-right ✓✓ delivered glyph */}
			<div
				style={{
					position: "absolute",
					bottom: 52,
					right: 72,
					display: "flex",
					alignItems: "center",
					gap: 10,
				}}
			>
				<span
					style={{
						fontSize: 18,
						color: MUTED,
						letterSpacing: "0.02em",
					}}
				>
					switchbord.ai
				</span>
				<span
					style={{
						fontSize: 20,
						color: EMERALD,
						fontFamily: "JetBrainsMono, monospace",
						letterSpacing: "-0.05em",
					}}
				>
					✓✓
				</span>
			</div>
		</div>,
		{
			width: OG_WIDTH,
			height: OG_HEIGHT,
			fonts: [
				{
					name: "JetBrainsMono",
					data: await fetchJetBrainsMono(),
					style: "normal",
					weight: 400,
				},
			],
		},
	);
}

/**
 * Load JetBrains Mono (has the ✓ glyph) for the terminal accents in the OG
 * image. Read from public/ so it works offline and is deterministic across
 * builds (no runtime font-CDN dependency).
 */
async function fetchJetBrainsMono(): Promise<ArrayBuffer> {
	const fs = await import("node:fs/promises");
	const path = await import("node:path");
	const filePath = path.join(
		process.cwd(),
		"public",
		"JetBrainsMono-Regular.ttf",
	);
	const buffer = await fs.readFile(filePath);
	return buffer.buffer.slice(
		buffer.byteOffset,
		buffer.byteOffset + buffer.byteLength,
	);
}

/**
 * Read the white wordmark PNG from the public/ directory at build/runtime
 * and return a base64 data URL.
 *
 * Earlier this implementation fetched `${baseUrl}/switchbord_wordmark_…png`
 * via HTTP, falling back to `http://localhost:3001` when VERCEL_URL was
 * unset. That works on Vercel but causes `ECONNREFUSED` during GitHub
 * Actions prerender (no local server, no VERCEL_URL). Reading from disk
 * is environment-independent and works in both Node.js and Edge OG
 * runtimes — `next/og` evaluates these routes in a Node-like context
 * during static generation.
 */
export async function fetchWordmarkDataUrl(_baseUrl?: string): Promise<string> {
	const fs = await import("node:fs/promises");
	const path = await import("node:path");
	const filePath = path.join(
		process.cwd(),
		"public",
		"switchbord_wordmark_transparent.png",
	);
	const buffer = await fs.readFile(filePath);
	const b64 = buffer.toString("base64");
	return `data:image/png;base64,${b64}`;
}

/**
 * Retained for compatibility with callers that pass the result into
 * `fetchWordmarkDataUrl` — now unused by the wordmark loader, but other
 * places (e.g. metadata canonical URLs) still rely on this helper.
 */
export function getSiteBaseUrl(): string {
	if (process.env.VERCEL_URL) {
		return `https://${process.env.VERCEL_URL}`;
	}
	if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
		return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
	}
	return "http://localhost:3001";
}
