/**
 * Dynamic favicon badge renderer.
 *
 * Draws a red notification dot (with optional count) over the existing favicon.
 * Used to visually flag unread inbound messages when the tab is not focused.
 *
 * Pattern: Slack / Gmail tab-badge behaviour.
 */

let originalFaviconHref: string | null = null;
let badgeInterval: ReturnType<typeof setInterval> | null = null;
let pulsePhase = 0;

const SIZE = 32;
const DOT_RADIUS = 5;
const PULSE_SPEED = 0.15;

function getExistingFavicon(): HTMLLinkElement | null {
	return (
		document.querySelector('link[rel~="icon"]') ||
		document.querySelector('link[rel="shortcut icon"]')
	);
}

function drawBadgeCanvas(count: number, pulse: number): HTMLCanvasElement {
	const canvas = document.createElement("canvas");
	canvas.width = SIZE;
	canvas.height = SIZE;
	const ctx = canvas.getContext("2d");
	if (!ctx) return canvas;

	// Draw original favicon as base (or a rounded-rect placeholder)
	ctx.fillStyle = "#ffffff";
	ctx.fillRect(0, 0, SIZE, SIZE);
	ctx.fillStyle = "#18181b";
	roundRect(ctx, 2, 2, SIZE - 4, SIZE - 4, 4);
	ctx.fill();

	// Draw "S" monogram (Switchbord)
	ctx.fillStyle = "#ffffff";
	ctx.font = "bold 16px system-ui, sans-serif";
	ctx.textAlign = "center";
	ctx.textBaseline = "middle";
	ctx.fillText("S", SIZE / 2, SIZE / 2);

	// Pulsing red dot in top-right corner
	const dotX = SIZE - DOT_RADIUS - 2;
	const dotY = DOT_RADIUS + 2;
	const glow = 1 + Math.sin(pulse) * 0.3;

	ctx.save();
	ctx.globalAlpha = 0.25;
	ctx.fillStyle = "#ef4444";
	ctx.beginPath();
	ctx.arc(dotX, dotY, DOT_RADIUS * glow * 1.6, 0, Math.PI * 2);
	ctx.fill();
	ctx.restore();

	ctx.fillStyle = "#ef4444";
	ctx.beginPath();
	ctx.arc(dotX, dotY, DOT_RADIUS, 0, Math.PI * 2);
	ctx.fill();

	// Optional count badge for > 0 unread
	if (count > 0) {
		const text = count > 9 ? "9+" : String(count);
		ctx.font = "bold 9px system-ui, sans-serif";
		ctx.fillStyle = "#ffffff";
		ctx.textAlign = "center";
		ctx.textBaseline = "middle";
		ctx.fillText(text, dotX, dotY);
	}

	return canvas;
}

function roundRect(
	ctx: CanvasRenderingContext2D,
	x: number,
	y: number,
	w: number,
	h: number,
	r: number,
) {
	ctx.beginPath();
	ctx.moveTo(x + r, y);
	ctx.lineTo(x + w - r, y);
	ctx.quadraticCurveTo(x + w, y, x + w, y + r);
	ctx.lineTo(x + w, y + h - r);
	ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
	ctx.lineTo(x + r, y + h);
	ctx.quadraticCurveTo(x, y + h, x, y + h - r);
	ctx.lineTo(x, y + r);
	ctx.quadraticCurveTo(x, y, x + r, y);
	ctx.closePath();
}

function applyFavicon(href: string) {
	let link = getExistingFavicon();
	if (!link) {
		link = document.createElement("link");
		link.rel = "icon";
		document.head.appendChild(link);
	}
	link.href = href;
}

/** Start a pulsing favicon badge showing unread count. */
export function startFaviconBadge(count: number) {
	if (originalFaviconHref === null) {
		originalFaviconHref = getExistingFavicon()?.href ?? "/favicon.ico";
	}
	if (badgeInterval) {
		clearInterval(badgeInterval);
	}
	pulsePhase = 0;
	badgeInterval = setInterval(() => {
		pulsePhase += PULSE_SPEED;
		const canvas = drawBadgeCanvas(count, pulsePhase);
		applyFavicon(canvas.toDataURL("image/png"));
	}, 100);
}

/** Stop the badge and restore the original favicon. */
export function stopFaviconBadge() {
	if (badgeInterval) {
		clearInterval(badgeInterval);
		badgeInterval = null;
	}
	if (originalFaviconHref !== null) {
		applyFavicon(originalFaviconHref);
		originalFaviconHref = null;
	}
}
