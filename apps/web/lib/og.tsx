/**
 * Shared Open Graph image template for the Switchbord marketing site.
 *
 * Used by every route's opengraph-image.tsx file. Renders a 1200×630 dark
 * card matching the existing og.png aesthetic: near-black background, white
 * wordmark, emerald accent bar, and per-page title + description text.
 *
 * The wordmark is loaded at runtime by fetching the public PNG asset so this
 * works in both Node.js and Edge runtimes without needing fs access.
 */

import { ImageResponse } from "next/og";

export const OG_WIDTH = 1200;
export const OG_HEIGHT = 630;

// Emerald-500 from the design system (#10b981 ≈ oklch(0.686 0.134 163.601))
const EMERALD = "#10b981";
// Background matches existing og.png: rgb(10,10,15) = #0a0a0f
const BG = "#0a0a0f";

interface OgImageOptions {
	title: string;
	description: string;
	/** Optional category label shown above the title, e.g. "Compare" or "Changelog" */
	category?: string;
	wordmarkDataUrl: string;
}

export function buildOgImage({
	title,
	description,
	category,
	wordmarkDataUrl,
}: OgImageOptions): ImageResponse {
	return new ImageResponse(
		<div
			style={{
				width: OG_WIDTH,
				height: OG_HEIGHT,
				background: BG,
				display: "flex",
				flexDirection: "column",
				justifyContent: "space-between",
				padding: "64px 72px",
				fontFamily: "sans-serif",
				position: "relative",
			}}
		>
			{/* Subtle emerald radial glow — top-left */}
			<div
				style={{
					position: "absolute",
					top: 0,
					left: 0,
					width: 600,
					height: 400,
					background:
						"radial-gradient(circle 400px at 20% 20%, rgba(16,185,129,0.12), transparent 70%)",
				}}
			/>

			{/* Wordmark */}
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
							}}
						>
							{category}
						</span>
					</div>
				)}

				<div
					style={{
						fontSize: title.length > 40 ? 48 : 60,
						fontWeight: 700,
						color: "#f5f5f7",
						lineHeight: 1.1,
						letterSpacing: "-0.02em",
					}}
				>
					{title}
				</div>

				<div
					style={{
						fontSize: 24,
						color: "#8a8f98",
						lineHeight: 1.4,
						maxWidth: 760,
					}}
				>
					{description}
				</div>
			</div>

			{/* Bottom-right domain badge */}
			<div
				style={{
					position: "absolute",
					bottom: 52,
					right: 72,
					display: "flex",
					alignItems: "center",
					gap: 8,
				}}
			>
				<div
					style={{
						width: 8,
						height: 8,
						borderRadius: "50%",
						background: EMERALD,
					}}
				/>
				<span
					style={{
						fontSize: 18,
						color: "#5a6070",
						letterSpacing: "0.02em",
					}}
				>
					switchbord.ai
				</span>
			</div>
		</div>,
		{ width: OG_WIDTH, height: OG_HEIGHT },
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
		"switchbord_wordmark_transparent_white.png",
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
