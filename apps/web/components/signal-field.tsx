"use client";

import { jetBrainsMonoFontFamily } from "@repo/design-system/lib/fonts";
import { useEffect, useRef } from "react";
import { vt323FontFamily } from "@/lib/fonts";

/**
 * SignalField — emerald-on-paper ASCII switchboard.
 *
 * Re-architected for performance: NO per-frame getImageData / pixel readback.
 * Every glyph is an independent entity drawn directly to the canvas, batched
 * by color so we pay ~4 fillStyle changes per frame instead of thousands.
 *
 * The scene: a vintage telephone switchboard rendered in ASCII — a static
 * grid of jacks (sockets) along the bottom, with "conversations" drifting as
 * glyphs above. Move the cursor and plug-cords (· · ·) stretch from the
 * nearest jacks to the pointer, like an operator patching a call through.
 * ✓✓ apparitions resolve at low probability; the WhatsApp double-tick.
 *
 * Emerald ink on paper (light) — the opposite of the old dark slab.
 * prefers-reduced-motion renders one static frame. DPR-capped, listeners
 * cleaned up, aria-hidden. Pure decoration.
 */

const PHOSPHOR = "#059669"; // emerald-600
const HOT = "#10b981"; // emerald-500
const DIM = "#a7c4b5"; // soft emerald-gray for the static grid
const TICK = "✓✓";

type Drifter = {
	x: number; // px
	y: number;
	vx: number;
	vy: number;
	ch: string;
	life: number;
	maxLife: number;
};

const randChar = () => {
	const r = Math.random();
	if (r < 0.05) return "✓";
	if (r < 0.1) return "·";
	const a = "abcdefghijklmnopqrstuvwxyz0123456789-+=*";
	return a[Math.floor(Math.random() * a.length)];
};

export const SignalField = ({
	className = "",
	staticFrame = false,
}: {
	className?: string;
	staticFrame?: boolean;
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
		let W = 0;
		let H = 0;
		let drifters: Drifter[] = [];
		let jacks: { x: number; y: number }[] = [];
		const mouse = { x: -1, y: -1, active: false };

		const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
		const GLYPH = 15; // px per glyph slot
		const JACK_GAP = 34; // px between switchboard jacks

		const resize = () => {
			const rect = canvas.getBoundingClientRect();
			W = Math.max(1, Math.floor(rect.width));
			H = Math.max(1, Math.floor(rect.height));
			canvas.width = Math.floor(W * dpr);
			canvas.height = Math.floor(H * dpr);
			ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
			buildScene();
			if (still) drawFrame();
		};

		const buildScene = () => {
			// switchboard jack grid pinned to the lower third
			jacks = [];
			const rows = 3;
			const cols = Math.floor(W / JACK_GAP);
			for (let r = 0; r < rows; r++) {
				for (let c = 0; c < cols; c++) {
					jacks.push({
						x: c * JACK_GAP + JACK_GAP / 2,
						y: H - rows * 26 + r * 26 + 12,
					});
				}
			}
			// drifting conversation glyphs in the upper two-thirds
			const count = Math.floor((W * H) / 16000);
			drifters = Array.from({ length: count }, () => spawn(true));
		};

		const spawn = (anywhere = false): Drifter => {
			const fromLeft = Math.random() < 0.5;
			const speed = 0.12 + Math.random() * 0.3;
			return {
				x: anywhere ? Math.random() * W : fromLeft ? -20 : W + 20,
				y: Math.random() * H * 0.6 + H * 0.05,
				vx: fromLeft ? speed : -speed,
				vy: (Math.random() - 0.5) * 0.12,
				ch: randChar(),
				life: 0,
				maxLife: 500 + Math.random() * 700,
			};
		};

		const drawFrame = () => {
			ctx.clearRect(0, 0, W, H);
			ctx.font = `400 ${GLYPH}px ${vt323FontFamily}, ${jetBrainsMonoFontFamily}, monospace`;
			ctx.textBaseline = "middle";
			ctx.textAlign = "center";

			// ── 1. static switchboard grid (dim) ───────────────────────────────
			ctx.fillStyle = DIM;
			for (const j of jacks) {
				ctx.fillText("o", j.x, j.y); // jack socket
			}

			// ── 2. plug-cords from nearest jacks to cursor (stroked catenary) ──
			if (mouse.active) {
				// find 5 nearest jacks
				const nearest = [...jacks]
					.sort(
						(a, b) =>
							Math.hypot(a.x - mouse.x, a.y - mouse.y) -
							Math.hypot(b.x - mouse.x, b.y - mouse.y),
					)
					.slice(0, 5);
				ctx.strokeStyle = PHOSPHOR;
				ctx.lineWidth = 2;
				ctx.lineCap = "round";
				for (const j of nearest) {
					const dist = Math.hypot(mouse.x - j.x, mouse.y - j.y);
					const sag = Math.min(70, dist * 0.24);
					ctx.beginPath();
					ctx.moveTo(j.x, j.y);
					ctx.quadraticCurveTo(
						(j.x + mouse.x) / 2,
						Math.max(j.y, mouse.y) + sag,
						mouse.x,
						mouse.y,
					);
					ctx.stroke();
					// the jack "lights up" where the cord leaves it
					ctx.fillStyle = HOT;
					ctx.beginPath();
					ctx.arc(j.x, j.y, 5, 0, Math.PI * 2);
					ctx.fill();
				}
				// the glowing plug at the cursor
				ctx.fillStyle = PHOSPHOR;
				ctx.beginPath();
				ctx.arc(mouse.x, mouse.y, 7, 0, Math.PI * 2);
				ctx.fill();
				ctx.strokeStyle = HOT;
				ctx.lineWidth = 2;
				ctx.beginPath();
				ctx.arc(mouse.x, mouse.y, 14, 0, Math.PI * 2);
				ctx.stroke();
			}

			// ── 3. drifting conversation glyphs (kept faint so cords pop) ──────
			ctx.fillStyle = PHOSPHOR;
			for (const g of drifters) {
				const fade = Math.sin((g.life / g.maxLife) * Math.PI);
				ctx.globalAlpha = 0.12 + fade * 0.38;
				ctx.fillText(g.ch, g.x, g.y);
			}
			ctx.globalAlpha = 1;

			// ── 4. ✓✓ apparitions near bright drifters / cursor ────────────────
			ctx.fillStyle = HOT;
			const tickP = mouse.active ? 0.05 : 0.012;
			for (const g of drifters) {
				const nearMouse =
					mouse.active && Math.hypot(g.x - mouse.x, g.y - mouse.y) < 90;
				if (Math.random() < (nearMouse ? 0.12 : tickP * (g.life % 2))) {
					ctx.fillText(TICK, g.x, g.y);
				}
			}
		};

		const step = () => {
			if (!running) return;
			for (let i = 0; i < drifters.length; i++) {
				const g = drifters[i];
				g.x += g.vx;
				g.y += g.vy;
				g.life += 1;
				if (g.life > g.maxLife || g.x < -30 || g.x > W + 30) {
					drifters[i] = spawn();
				}
			}
			drawFrame();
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

		if (still) {
			drawFrame();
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
	}, [staticFrame]);

	return (
		<canvas
			ref={canvasRef}
			className={`signal-field ${className}`}
			aria-hidden="true"
			tabIndex={-1}
		/>
	);
};
