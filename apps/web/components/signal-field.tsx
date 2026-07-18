"use client";

import { useEffect, useRef } from "react";

/**
 * SignalField — emerald-phosphor ASCII field.
 *
 * A hand-rolled ASCII renderer (no WebGL needed for the core effect): an
 * offscreen canvas rasterises drifting "incoming message" glyphs + a chat-
 * bubble mask, we sample its luminance on a grid and map brightness to a
 * charset, then paint the result as terminal text on the visible canvas.
 * Mouse movement sends a ripple through the field. Occasionally a cell
 * flips to "✓✓" — the WhatsApp double-tick — at low probability.
 *
 * Honours prefers-reduced-motion (renders one static frame), caps DPR,
 * cleans up listeners, and is aria-hidden. All copy stays in i18n; the
 * glyphs themselves are decorative.
 */

const CELL = 9; // px per ASCII cell (pre-DPR)
const DENSITY = " .·:-~=+*#%@"; // dark → bright
const TICK = "✓✓";
const PHOSPHOR = "#34d399"; // emerald-400
const PHOSPHOR_HOT = "#6ee7b7"; // emerald-300
const PHOSPHOR_DIM = "#059669"; // emerald-600
const BG = "#0a0f0d"; // near-black green ink

type Glyph = {
	x: number; // 0..1 field coords
	y: number;
	vx: number;
	vy: number;
	ch: string;
	life: number;
	maxLife: number;
};

const randomGlyphChar = () => {
	const r = Math.random();
	if (r < 0.06) return "✓";
	if (r < 0.12) return "✗";
	const alpha = "abcdefghijklmnopqrstuvwxyz0123456789";
	return alpha[Math.floor(Math.random() * alpha.length)];
};

export const SignalField = ({
	className = "",
	staticFrame = false,
	intensity = 1,
}: {
	className?: string;
	/** Render one static frame (used for the reduced-motion / no-JS fallback). */
	staticFrame?: boolean;
	/** 0..1 — scales glyph density + ambient floor. Heroes use ~0.8 so the
	    headline reads; standalone slabs use 1. */
	intensity?: number;
}) => {
	const canvasRef = useRef<HTMLCanvasElement | null>(null);

	useEffect(() => {
		const canvas = canvasRef.current;
		if (!canvas) return;
		const ctx = canvas.getContext("2d");
		if (!ctx) return;

		const reduced = window.matchMedia(
			"(prefers-reduced-motion: reduce)",
		).matches;
		const still = staticFrame || reduced;

		let raf = 0;
		let running = true;
		let glyphs: Glyph[] = [];
		const mouse = { x: -1, y: -1, active: false };

		const dpr = Math.min(window.devicePixelRatio || 1, 1.75);
		let W = 0;
		let H = 0;
		let cols = 0;
		let rows = 0;

		// Offscreen source we sample.
		const src = document.createElement("canvas");
		const sctx = src.getContext("2d");
		if (!sctx) return;

		const resize = () => {
			const rect = canvas.getBoundingClientRect();
			W = Math.max(1, Math.floor(rect.width));
			H = Math.max(1, Math.floor(rect.height));
			canvas.width = Math.floor(W * dpr);
			canvas.height = Math.floor(H * dpr);
			ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
			src.width = W;
			src.height = H;
			cols = Math.floor(W / CELL);
			rows = Math.floor(H / CELL);
			seedGlyphs();
		};

		const seedGlyphs = () => {
			const count = Math.floor(((cols * rows) / 28) * intensity);
			glyphs = Array.from({ length: count }, () => spawnGlyph(true));
		};

		const spawnGlyph = (anywhere = false): Glyph => {
			const fromLeft = Math.random() < 0.5;
			const x = anywhere ? Math.random() : fromLeft ? -0.05 : 1.05;
			const y = Math.random();
			const speed = 0.00012 + Math.random() * 0.00035;
			return {
				x,
				y,
				vx: fromLeft ? speed : -speed,
				vy: (Math.random() - 0.5) * 0.0002,
				ch: randomGlyphChar(),
				life: 0,
				maxLife: 600 + Math.random() * 900,
			};
		};

		// Chat-bubble mask: brightness is higher inside a rounded-rect bubble so
		// the ASCII resolves into a bubble silhouette drifting across the field.
		const bubbleField = (nx: number, ny: number, t: number) => {
			const cx = 0.5 + Math.sin(t * 0.00012) * 0.08;
			const cy = 0.5 + Math.cos(t * 0.00009) * 0.05;
			const bw = 0.34;
			const bh = 0.24;
			const dx = Math.abs(nx - cx) / bw;
			const dy = Math.abs(ny - cy) / bh;
			// rounded-rect-ish falloff
			const d = Math.max(dx, dy);
			if (d > 1) return 0;
			return (1 - d) * 0.55;
		};

		const renderSource = (t: number) => {
			sctx.fillStyle = BG;
			sctx.fillRect(0, 0, W, H);

			// bubble mask (bright plate)
			const grad = sctx.createRadialGradient(
				W * 0.5,
				H * 0.5,
				0,
				W * 0.5,
				H * 0.5,
				Math.max(W, H) * 0.55,
			);
			grad.addColorStop(0, "rgba(255,255,255,0.14)");
			grad.addColorStop(1, "rgba(255,255,255,0)");
			sctx.fillStyle = grad;
			sctx.fillRect(0, 0, W, H);

			// drifting glyphs
			for (const g of glyphs) {
				const gx = g.x * W;
				const gy = g.y * H;
				const fade = Math.sin((g.life / g.maxLife) * Math.PI); // in/out
				sctx.font = `600 ${CELL * 1.5}px "JetBrains Mono", monospace`;
				sctx.fillStyle = `rgba(255,255,255,${0.85 * fade})`;
				sctx.fillText(g.ch, gx, gy);
			}

			// mouse ripple — bright ring around cursor
			if (mouse.active) {
				const rg = sctx.createRadialGradient(
					mouse.x,
					mouse.y,
					0,
					mouse.x,
					mouse.y,
					CELL * 9,
				);
				rg.addColorStop(0, "rgba(255,255,255,0.55)");
				rg.addColorStop(1, "rgba(255,255,255,0)");
				sctx.fillStyle = rg;
				sctx.fillRect(0, 0, W, H);
			}
			return t;
		};

		const drawAscii = (t: number) => {
			renderSource(t);
			const data = sctx.getImageData(0, 0, W, H).data;

			ctx.fillStyle = BG;
			ctx.fillRect(0, 0, W, H);
			ctx.font = `${CELL * 1.05}px "VT323", "JetBrains Mono", monospace`;
			ctx.textBaseline = "top";

			const tickChance = 0.0035 + (mouse.active ? 0.006 : 0);
			for (let r = 0; r < rows; r++) {
				for (let c = 0; c < cols; c++) {
					const sx = Math.min(W - 1, c * CELL + (CELL >> 1));
					const sy = Math.min(H - 1, r * CELL + (CELL >> 1));
					const idx = (sy * W + sx) * 4;
					const lum =
						(data[idx] * 0.2126 +
							data[idx + 1] * 0.7152 +
							data[idx + 2] * 0.0722) /
						255;

					const nx = c / cols;
					const ny = r / rows;
					const bubble = bubbleField(nx, ny, t);
					// ambient floor keeps the field alive even where nothing drifts
					const ambient =
						(0.05 +
							0.03 *
								Math.sin(c * 0.32 + t * 0.0011) *
								Math.cos(r * 0.21 - t * 0.0007)) *
						intensity;
					const energy = Math.min(1, lum + bubble * 0.55 + ambient);

					if (energy < 0.03) continue;

					const px = c * CELL;
					const py = r * CELL;

					// ✓✓ apparition — brighter cells randomly resolve to the double-tick.
					const nearMouse =
						mouse.active && Math.hypot(px - mouse.x, py - mouse.y) < CELL * 7;
					if (
						energy > 0.24 &&
						Math.random() < (nearMouse ? 0.08 : tickChance)
					) {
						ctx.fillStyle = PHOSPHOR_HOT;
						ctx.globalAlpha = 0.95;
						ctx.fillText(TICK, px, py);
						ctx.globalAlpha = 1;
						continue;
					}

					const level = Math.min(
						DENSITY.length - 1,
						Math.floor(energy * DENSITY.length),
					);
					const ch = DENSITY[level];
					ctx.fillStyle =
						energy > 0.62
							? PHOSPHOR_HOT
							: energy > 0.34
								? PHOSPHOR
								: PHOSPHOR_DIM;
					ctx.globalAlpha = 0.32 + energy * 0.68;
					ctx.fillText(ch, px, py);
					ctx.globalAlpha = 1;
				}
			}
		};

		const step = (t: number) => {
			if (!running) return;
			for (let i = 0; i < glyphs.length; i++) {
				const g = glyphs[i];
				g.x += g.vx;
				g.y += g.vy;
				g.life += 1;
				if (g.life > g.maxLife || g.x < -0.08 || g.x > 1.08) {
					glyphs[i] = spawnGlyph();
				}
			}
			drawAscii(t);
			if (!still) raf = requestAnimationFrame(step);
		};

		const onMove = (e: PointerEvent) => {
			const rect = canvas.getBoundingClientRect();
			mouse.x = e.clientX - rect.left;
			mouse.y = e.clientY - rect.top;
			mouse.active = true;
		};
		const onLeave = () => {
			mouse.active = false;
		};

		resize();
		window.addEventListener("resize", resize);
		canvas.addEventListener("pointermove", onMove);
		canvas.addEventListener("pointerleave", onLeave);

		// Defer animation start to idle so the field never blocks LCP.
		if (still) {
			drawAscii(1200);
		} else {
			const ric =
				typeof window.requestIdleCallback === "function"
					? window.requestIdleCallback
					: (cb: IdleRequestCallback) => window.setTimeout(cb, 120);
			ric(() => {
				if (running) raf = requestAnimationFrame(step);
			});
		}

		return () => {
			running = false;
			cancelAnimationFrame(raf);
			window.removeEventListener("resize", resize);
			canvas.removeEventListener("pointermove", onMove);
			canvas.removeEventListener("pointerleave", onLeave);
		};
	}, [staticFrame, intensity]);

	return (
		<canvas
			ref={canvasRef}
			className={`signal-field ${className}`}
			aria-hidden="true"
			tabIndex={-1}
		/>
	);
};
