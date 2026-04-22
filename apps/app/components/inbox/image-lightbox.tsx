"use client";

// ---------------------------------------------------------------------------
// ImageLightbox (BORD-344)
// ---------------------------------------------------------------------------
// Full-viewport overlay for images, videos, and audio messages in a
// conversation. Built on the design-system Dialog (Radix Dialog under the
// hood) so it portals out of the inbox container's overflow-hidden shell.
//
// Controls:
//   - Escape → close (Radix Dialog default)
//   - ArrowLeft / ArrowRight → prev / next media
//   - Click backdrop → close (Radix Dialog default via modal overlay)
//   - Download button → opens the media URL (with download attr)
//
// Documents aren't displayed here — the document bubble downloads directly.
// ---------------------------------------------------------------------------

import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogTitle,
} from "@repo/design-system/components/ui/dialog";
import type { Message } from "@repo/domain";
import { DownloadIcon } from "lucide-react";
import { useCallback, useEffect, useMemo } from "react";

export interface ImageLightboxProps {
	readonly open: boolean;
	readonly items: readonly Message[];
	readonly index: number;
	readonly onOpenChange: (open: boolean) => void;
	readonly onIndexChange: (next: number) => void;
}

export const ImageLightbox = ({
	open,
	items,
	index,
	onOpenChange,
	onIndexChange,
}: ImageLightboxProps) => {
	const current = items[index];

	const goPrev = useCallback(() => {
		if (items.length === 0) return;
		const next = (index - 1 + items.length) % items.length;
		onIndexChange(next);
	}, [index, items.length, onIndexChange]);

	const goNext = useCallback(() => {
		if (items.length === 0) return;
		const next = (index + 1) % items.length;
		onIndexChange(next);
	}, [index, items.length, onIndexChange]);

	useEffect(() => {
		if (!open) return;
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "ArrowLeft") {
				event.preventDefault();
				goPrev();
			} else if (event.key === "ArrowRight") {
				event.preventDefault();
				goNext();
			}
		};
		window.addEventListener("keydown", onKey);
		return () => {
			window.removeEventListener("keydown", onKey);
		};
	}, [open, goPrev, goNext]);

	const caption = useMemo(() => {
		if (!current?.media) return null;
		return current.media.caption ?? current.body ?? null;
	}, [current]);

	// Override the design-system DialogContent defaults to make it fill the
	// viewport. tailwind-merge makes the later classes win over the earlier
	// max-w, positioning, border, rounded, etc.
	const fullscreenClasses =
		"!fixed !inset-0 !top-0 !left-0 !translate-x-0 !translate-y-0 !max-w-none !w-screen !h-screen !max-h-none !grid-cols-1 !p-0 !gap-0 !rounded-none !border-0 !bg-transparent !shadow-none flex flex-col";

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent
				className={fullscreenClasses}
				showCloseButton={false}
				onPointerDownOutside={(e) => e.preventDefault()}
			>
				<DialogTitle className="sr-only">Media viewer</DialogTitle>
				<DialogDescription className="sr-only">
					Use arrow keys to navigate between media. Press escape to close.
				</DialogDescription>

				{/* Opaque backdrop layer — the design-system DialogOverlay sits
				    between the content and the page, but we render a solid black
				    panel inside so the viewer feels fullscreen. */}
				<div className="absolute inset-0 bg-black/90" aria-hidden="true" />

				{/* Top bar: counter + download + close */}
				<div className="relative z-10 flex items-center justify-between gap-3 p-3 text-white">
					<div className="text-xs text-white/70">
						{items.length > 0 ? `${index + 1} / ${items.length}` : ""}
					</div>
					<div className="flex items-center gap-2">
						{current?.media?.url ? (
							<a
								className="inline-flex items-center gap-1.5 rounded-md bg-white/10 px-3 py-1.5 text-xs font-medium text-white hover:bg-white/20"
								href={current.media.url}
								target="_blank"
								rel="noreferrer"
								download={current.media.filename ?? undefined}
							>
								<DownloadIcon className="size-3.5" aria-hidden="true" />
								Download
							</a>
						) : null}
						<button
							type="button"
							onClick={() => onOpenChange(false)}
							className="inline-flex size-8 items-center justify-center rounded-md bg-white/10 text-white hover:bg-white/20"
							aria-label="Close viewer"
						>
							✕
						</button>
					</div>
				</div>

				{/* Stage. Clicking outside the media closes the viewer. */}
				<button
					type="button"
					className="relative z-10 flex flex-1 min-h-0 items-center justify-center px-4"
					onClick={() => onOpenChange(false)}
					aria-label="Close viewer"
				>
					{/** biome-ignore lint/a11y/noStaticElementInteractions: stopPropagation wrapper so clicks on the media itself don't close the viewer; the parent button handles backdrop-click closure. */}
					<div
						className="flex max-h-full max-w-full items-center justify-center"
						onClick={(e) => e.stopPropagation()}
						onKeyDown={(e) => e.stopPropagation()}
					>
						{current?.media?.url && current.media.type === "video" ? (
							// biome-ignore lint/a11y/useMediaCaption: inbound video, no caption track
							<video
								src={current.media.url}
								controls
								autoPlay
								className="max-h-[85vh] max-w-[95vw] rounded-md"
							/>
						) : current?.media?.url && current.media.type === "audio" ? (
							<div className="flex flex-col items-center gap-3 rounded-lg bg-white/5 p-6">
								{/* biome-ignore lint/a11y/useMediaCaption: inbound audio, no caption track */}
								<audio
									src={current.media.url}
									controls
									autoPlay
									className="min-w-[320px]"
								/>
								<div className="text-xs text-white/70">Voice message</div>
							</div>
						) : current?.media?.url ? (
							// Image + sticker share the same rendering.
							// biome-ignore lint/performance/noImgElement: external media URL, not a Next.js static asset
							<img
								src={current.media.url}
								alt={current.media.caption ?? "Attached media"}
								className="max-h-[85vh] max-w-[95vw] rounded-md object-contain"
							/>
						) : null}
					</div>
				</button>

				{/* Prev/next arrows — only shown if 2+ items */}
				{items.length > 1 ? (
					<>
						<button
							type="button"
							onClick={(e) => {
								e.stopPropagation();
								goPrev();
							}}
							className="absolute left-3 top-1/2 z-20 -translate-y-1/2 inline-flex size-10 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20"
							aria-label="Previous media"
						>
							‹
						</button>
						<button
							type="button"
							onClick={(e) => {
								e.stopPropagation();
								goNext();
							}}
							className="absolute right-3 top-1/2 z-20 -translate-y-1/2 inline-flex size-10 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20"
							aria-label="Next media"
						>
							›
						</button>
					</>
				) : null}

				{/* Caption */}
				{caption ? (
					<div className="relative z-10 px-6 pb-6 pt-2 text-center text-sm text-white/90">
						{caption}
					</div>
				) : (
					<div className="pb-6" aria-hidden="true" />
				)}
			</DialogContent>
		</Dialog>
	);
};
