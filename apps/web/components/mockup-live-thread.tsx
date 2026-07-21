"use client";

import { useEffect, useState } from "react";

/**
 * MockupLiveThread — the hero inbox conversation that plays a short honest
 * loop: operator is typing → a message lands → its status glyph flips to
 * emerald "✓✓". Realtime is the product, so the hero artifact should move.
 * Reduced-motion renders the final state with no timers.
 */

const INCOMING = "Perfetto, ci vediamo giovedì!";
const OUTGOING = "Grazie Laura, confermato per giovedì.";

export const MockupLiveThread = ({
	deliveredLabel,
}: {
	deliveredLabel: string;
}) => {
	const [phase, setPhase] = useState<0 | 1 | 2>(2); // default: complete (SSR-safe)
	const [typed, setTyped] = useState(OUTGOING.length);

	useEffect(() => {
		if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

		let t: number;
		let alive = true;
		const loop = () => {
			if (!alive) return;
			// reset
			setPhase(0);
			setTyped(0);
			// typing
			let i = 0;
			const type = () => {
				if (!alive) return;
				i += 1;
				setTyped(i);
				if (i < OUTGOING.length) {
					t = window.setTimeout(type, 28 + Math.random() * 40);
				} else {
					t = window.setTimeout(() => alive && setPhase(1), 350);
					t = window.setTimeout(() => alive && setPhase(2), 900);
					t = window.setTimeout(loop, 5200);
				}
			};
			t = window.setTimeout(type, 900);
		};
		loop();
		return () => {
			alive = false;
			window.clearTimeout(t);
		};
	}, []);

	return (
		<>
			{/* incoming */}
			<div className="max-w-[70%] rounded-2xl bg-muted/60 px-3 py-2 text-xs text-foreground/90">
				{INCOMING}
			</div>

			{/* outgoing — types itself, then lands with a ✓✓ */}
			<div className="ml-auto max-w-[70%] rounded-2xl border border-emerald-100 bg-emerald-50 px-3 py-2 text-xs">
				<span>{OUTGOING.slice(0, typed)}</span>
				{phase === 0 && (
					<span className="ml-0.5 inline-block h-3 w-px animate-pulse bg-emerald-700 align-middle" />
				)}
				{phase >= 1 && (
					<span
						role="img"
						className={`tick ml-1.5 align-middle text-[11px] transition-opacity duration-500 ${
							phase === 2 ? "opacity-100" : "opacity-30"
						}`}
						aria-label={deliveredLabel}
					>
						✓✓
					</span>
				)}
			</div>

			{/* typing indicator for the contact while operator composes */}
			{phase === 0 && typed > 0 && typed < OUTGOING.length && (
				<div className="flex items-center gap-1 px-1 py-0.5">
					<span className="size-1.5 animate-bounce rounded-full bg-muted-foreground/40 [animation-delay:0ms]" />
					<span className="size-1.5 animate-bounce rounded-full bg-muted-foreground/40 [animation-delay:150ms]" />
					<span className="size-1.5 animate-bounce rounded-full bg-muted-foreground/40 [animation-delay:300ms]" />
				</div>
			)}
		</>
	);
};
