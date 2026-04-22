"use client";

// ---------------------------------------------------------------------------
// MessageMediaContent (BORD-342 Phase 1)
// ---------------------------------------------------------------------------
// Minimal WhatsApp-style rendering for inbound media bubbles. Phase 2 will
// replace this with a proper lightbox / grid / inline video player.
// ---------------------------------------------------------------------------

import type { Message } from "@repo/domain";
import { FileIcon } from "lucide-react";

const formatBytes = (bytes: number | undefined): string | null => {
	if (!bytes || bytes <= 0) return null;
	const kb = bytes / 1024;
	if (kb < 1024) return `${kb.toFixed(0)} KB`;
	return `${(kb / 1024).toFixed(1)} MB`;
};

export interface MessageMediaContentProps {
	readonly media: NonNullable<Message["media"]>;
}

export const MessageMediaContent = ({ media }: MessageMediaContentProps) => {
	// No URL means the download failed — show a subtle placeholder so the
	// operator at least knows the contact sent something.
	if (!media.url) {
		return (
			<div className="flex items-center gap-2 rounded-md border border-dashed border-muted-foreground/30 bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
				<FileIcon className="size-3.5" aria-hidden="true" />
				<span>
					{media.type === "image"
						? "Image attachment (not yet downloaded)"
						: media.type === "video"
							? "Video attachment (not yet downloaded)"
							: media.type === "audio"
								? "Audio message (not yet downloaded)"
								: media.type === "document"
									? `Document${media.filename ? `: ${media.filename}` : ""} (not yet downloaded)`
									: "Sticker (not yet downloaded)"}
				</span>
			</div>
		);
	}

	if (media.type === "image" || media.type === "sticker") {
		return (
			<a href={media.url} target="_blank" rel="noreferrer" className="block">
				{/* biome-ignore lint/performance/noImgElement: external media URL, not a Next.js static asset */}
				<img
					src={media.url}
					alt={media.caption ?? "Attached image"}
					className="max-w-[300px] rounded-lg border border-border object-cover"
					loading="lazy"
				/>
			</a>
		);
	}

	if (media.type === "video") {
		return (
			// biome-ignore lint/a11y/useMediaCaption: inbound WhatsApp videos have no captions track
			<video
				controls
				src={media.url}
				className="max-w-[300px] rounded-lg border border-border"
				preload="metadata"
			/>
		);
	}

	if (media.type === "audio") {
		return (
			// biome-ignore lint/a11y/useMediaCaption: audio-only voice message
			<audio controls src={media.url} className="max-w-[300px]" />
		);
	}

	// Document
	const size = formatBytes(media.sizeBytes);
	return (
		<a
			href={media.url}
			target="_blank"
			rel="noreferrer"
			className="flex items-center gap-3 rounded-md border border-border bg-muted/40 px-3 py-2 text-sm hover:bg-muted/60"
		>
			<FileIcon className="size-4 shrink-0" aria-hidden="true" />
			<div className="min-w-0 flex-1">
				<div className="truncate font-medium">
					{media.filename ?? "document"}
				</div>
				<div className="text-xs text-muted-foreground">
					{[media.mimeType, size].filter(Boolean).join(" · ") ||
						"open document"}
				</div>
			</div>
		</a>
	);
};
