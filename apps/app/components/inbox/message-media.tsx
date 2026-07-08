"use client";

// ---------------------------------------------------------------------------
// MessageMedia (BORD-344)
// ---------------------------------------------------------------------------
// Polished media rendering for inbox bubbles. Supersedes the Phase 1
// MessageMediaContent (which still exists for backwards compatibility with
// code that imports it directly) by adding:
//
//   - Image / sticker: loading skeleton + error placeholder, click to
//     request the lightbox via the onOpen callback
//   - Sticker: no bubble background, smaller max width (≤160px)
//   - Video: inline player with rounded frame, click to lightbox
//   - Audio: player with rounded background
//   - Document: polished icon + filename + size layout
//   - Multi-image grid: 2xN grid cropped-square thumbnails
//
// All behaviours are additive — callers who don't pass onOpen get a link-like
// fallback (anchor tag) so the bubble still works.
// ---------------------------------------------------------------------------

import type { Message } from "@repo/domain";
import {
	FileIcon,
	FileSpreadsheetIcon,
	FileTextIcon,
	ImageOffIcon,
	PlayIcon,
	Volume2Icon,
} from "lucide-react";
import { useState } from "react";

type Media = NonNullable<Message["media"]>;

const formatBytes = (bytes: number | undefined): string | null => {
	if (!bytes || bytes <= 0) return null;
	const kb = bytes / 1024;
	if (kb < 1024) return `${kb.toFixed(0)} KB`;
	return `${(kb / 1024).toFixed(1)} MB`;
};

/** Return a file-type-specific icon component based on filename / mimeType. */
const FileTypeIcon = ({
	filename,
	mimeType,
	className,
}: {
	readonly filename?: string | null;
	readonly mimeType?: string | null;
	readonly className?: string;
}) => {
	const name = (filename ?? "").toLowerCase();
	const mime = (mimeType ?? "").toLowerCase();
	if (name.endsWith(".pdf") || mime.includes("pdf")) {
		return <FileTextIcon className={className} aria-hidden="true" />;
	}
	if (
		name.endsWith(".xls") ||
		name.endsWith(".xlsx") ||
		name.endsWith(".csv") ||
		mime.includes("spreadsheet") ||
		mime.includes("excel") ||
		mime.includes("csv")
	) {
		return <FileSpreadsheetIcon className={className} aria-hidden="true" />;
	}
	if (
		name.endsWith(".doc") ||
		name.endsWith(".docx") ||
		name.endsWith(".txt") ||
		name.endsWith(".rtf") ||
		mime.includes("word") ||
		mime.includes("text")
	) {
		return <FileTextIcon className={className} aria-hidden="true" />;
	}
	return <FileIcon className={className} aria-hidden="true" />;
};

// --- Image ---------------------------------------------------------------

const ImageBubble = ({
	media,
	onOpen,
	isSticker,
}: {
	readonly media: Media;
	readonly onOpen?: () => void;
	readonly isSticker: boolean;
}) => {
	// BORD-CLS: track the image's real aspect ratio so the reserved box matches
	// the loaded image exactly (no reflow). Seed from persisted dimensions if
	// available; otherwise capture natural dimensions on first load and cache.
	const seededRatio =
		media.width && media.height ? media.width / media.height : undefined;
	const [ratio, setRatio] = useState<number | undefined>(seededRatio);
	const [state, setState] = useState<"loading" | "loaded" | "error">("loading");

	const maxWidth = isSticker ? 160 : 320;
	// Default aspect ratio when dimensions are unknown (matches the previous
	// 0.66 skeleton: 3:2 landscape). Used purely to reserve a stable box before
	// the natural ratio is known — replaced by `ratio` once the image loads.
	const DEFAULT_RATIO = 3 / 2;
	const effectiveRatio = ratio ?? DEFAULT_RATIO;
	const Frame = onOpen ? "button" : "a";
	const frameProps = onOpen
		? ({ type: "button", onClick: onOpen } as const)
		: ({ href: media.url, target: "_blank", rel: "noreferrer" } as const);

	return (
		<Frame
			{...(frameProps as Record<string, unknown>)}
			className={`relative block cursor-zoom-in overflow-hidden text-left transition-opacity hover:opacity-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
				isSticker ? "" : "rounded-xl border border-border/70 bg-muted/20"
			}`}
			// Reserve the box up-front: fixed width + aspect-ratio holds height so
			// the bubble does not resize when the <img> loads.
			style={{ width: maxWidth, maxWidth, aspectRatio: effectiveRatio }}
		>
			{state === "loading" ? (
				<div
					className="absolute inset-0 animate-pulse bg-muted"
					aria-hidden="true"
				/>
			) : null}
			{state === "error" ? (
				<div className="absolute inset-0 flex items-center justify-center gap-2 bg-muted/40 text-xs text-muted-foreground">
					<ImageOffIcon className="size-4" aria-hidden="true" />
					Image failed to load
				</div>
			) : null}
			{/* biome-ignore lint/performance/noImgElement: external media URL, not a Next.js static asset */}
			<img
				src={media.url}
				alt={media.caption ?? "Attached image"}
				loading="lazy"
				onLoad={(e) => {
					// Capture the natural aspect ratio so the reserved box snaps to
					// the true dimensions with no further layout shift.
					const el = e.currentTarget;
					if (!ratio && el.naturalWidth && el.naturalHeight) {
						setRatio(el.naturalWidth / el.naturalHeight);
					}
					setState("loaded");
				}}
				onError={() => setState("error")}
				className={`block size-full ${isSticker ? "" : "rounded-xl"} ${
					state === "loaded" ? "object-cover" : "absolute inset-0 opacity-0"
				}`}
			/>
		</Frame>
	);
};

// --- Video ---------------------------------------------------------------

const VideoBubble = ({
	media,
	onOpen,
}: {
	readonly media: Media;
	readonly onOpen?: () => void;
}) => {
	// When onOpen is provided, render a poster-style card with a play overlay
	// that lightboxes on click. Otherwise fall back to an inline player.
	if (onOpen) {
		return (
			<button
				type="button"
				onClick={onOpen}
				className="relative block overflow-hidden rounded-lg border border-border bg-black text-left transition-opacity hover:opacity-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
				style={{ maxWidth: 300 }}
			>
				{/* biome-ignore lint/a11y/useMediaCaption: inbound video, no caption track */}
				<video
					src={media.url}
					preload="metadata"
					className="block w-full rounded-lg"
					style={{ maxWidth: 300 }}
				/>
				<span
					className="pointer-events-none absolute inset-0 flex items-center justify-center"
					aria-hidden="true"
				>
					<span className="flex size-12 items-center justify-center rounded-full bg-black/60 text-white ring-1 ring-white/20">
						<PlayIcon className="size-5 translate-x-0.5" />
					</span>
				</span>
			</button>
		);
	}
	return (
		// biome-ignore lint/a11y/useMediaCaption: inbound video, no caption track
		<video
			controls
			src={media.url}
			className="max-w-[300px] rounded-lg border border-border"
			preload="metadata"
		/>
	);
};

// --- Audio ---------------------------------------------------------------

const AudioBubble = ({ media }: { readonly media: Media }) => (
	<div className="flex items-center gap-2 rounded-full border border-border bg-muted/40 px-3 py-2">
		{/* biome-ignore lint/a11y/useMediaCaption: inbound audio, no caption track */}
		<audio controls src={media.url} className="min-w-[240px]" />
	</div>
);

// --- Document ------------------------------------------------------------

const DocumentBubble = ({ media }: { readonly media: Media }) => {
	const size = formatBytes(media.sizeBytes);
	const isPdf =
		(media.filename ?? "").toLowerCase().endsWith(".pdf") ||
		(media.mimeType ?? "").toLowerCase().includes("pdf");
	const [showPreview, setShowPreview] = useState(false);

	return (
		<div className="flex max-w-[320px] flex-col gap-2">
			<a
				href={media.url}
				target="_blank"
				rel="noreferrer"
				download={media.filename ?? undefined}
				className="flex items-center gap-3 rounded-lg border border-border bg-muted/40 px-3 py-2.5 text-sm transition-colors hover:bg-muted/60"
			>
				<div className="flex size-9 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
					<FileTypeIcon
						filename={media.filename}
						mimeType={media.mimeType}
						className="size-4"
					/>
				</div>
				<div className="min-w-0 flex-1">
					<div className="truncate font-medium">
						{media.filename ?? "document"}
					</div>
					<div className="text-xs text-muted-foreground">
						{[media.mimeType, size].filter(Boolean).join(" · ") ||
							"Open document"}
					</div>
				</div>
			</a>
			{isPdf && !showPreview ? (
				<button
					type="button"
					onClick={() => setShowPreview(true)}
					className="self-start rounded-md px-2 py-1 text-xs font-medium text-primary transition-colors hover:bg-primary/10"
				>
					Preview PDF
				</button>
			) : null}
			{isPdf && showPreview ? (
				<div className="overflow-hidden rounded-lg border border-border bg-muted/20">
					<iframe
						src={media.url}
						title={media.filename ?? "PDF preview"}
						className="block h-[300px] w-full"
					/>
					<button
						type="button"
						onClick={() => setShowPreview(false)}
						className="w-full border-t border-border bg-muted/40 px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted/60"
					>
						Hide preview
					</button>
				</div>
			) : null}
		</div>
	);
};

// --- Missing URL placeholder --------------------------------------------

const MissingMedia = ({ media }: { readonly media: Media }) => {
	const Icon =
		media.type === "image" || media.type === "sticker"
			? ImageOffIcon
			: media.type === "audio"
				? Volume2Icon
				: FileTypeIcon;
	const label =
		media.type === "image"
			? "Image attachment"
			: media.type === "video"
				? "Video attachment"
				: media.type === "audio"
					? "Audio message"
					: media.type === "document"
						? `Document${media.filename ? `: ${media.filename}` : ""}`
						: "Sticker";
	return (
		<div className="flex max-w-[320px] items-start gap-3 rounded-xl border border-dashed border-border/80 bg-muted/35 px-3 py-2.5 text-xs text-muted-foreground">
			<div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-background text-muted-foreground shadow-sm ring-1 ring-border/70">
				{media.type === "document" ? (
					<FileTypeIcon
						filename={media.filename}
						mimeType={media.mimeType}
						className="size-4"
					/>
				) : (
					<Icon className="size-4" aria-hidden="true" />
				)}
			</div>
			<div className="min-w-0 space-y-0.5">
				<div className="font-medium text-foreground">{label}</div>
				<div>Received, but the media file is not available yet.</div>
			</div>
		</div>
	);
};

export interface MessageMediaProps {
	readonly media: Media;
	readonly onOpenLightbox?: () => void;
}

/**
 * Single-item media renderer. For 2+ consecutive image messages from the
 * same sender, see MediaGrid (rendered by the message-bubble grouping path).
 */
export const MessageMedia = ({ media, onOpenLightbox }: MessageMediaProps) => {
	if (!media.url) return <MissingMedia media={media} />;

	if (media.type === "image" || media.type === "sticker") {
		return (
			<ImageBubble
				media={media}
				onOpen={onOpenLightbox}
				isSticker={media.type === "sticker"}
			/>
		);
	}
	if (media.type === "video") {
		return <VideoBubble media={media} onOpen={onOpenLightbox} />;
	}
	if (media.type === "audio") {
		return <AudioBubble media={media} />;
	}
	return <DocumentBubble media={media} />;
};

// --- Media grid (multi-image grouping) ----------------------------------

export interface MediaGridProps {
	readonly messages: readonly Message[];
	readonly onOpenMessage?: (messageId: string) => void;
}

export const MediaGrid = ({ messages, onOpenMessage }: MediaGridProps) => {
	// 2 images → 2 cols, 3 → 3 cols, 4+ → 4 cols.
	const cols = messages.length === 2 ? 2 : messages.length === 3 ? 3 : 4;
	const gridStyle = {
		gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
	};
	return (
		<div
			className="grid gap-0.5 overflow-hidden rounded-lg border border-border bg-border"
			style={{ ...gridStyle, maxWidth: 320 }}
		>
			{messages.map((message) => {
				if (!message.media?.url) return null;
				const Frame = onOpenMessage ? "button" : "a";
				const frameProps = onOpenMessage
					? ({
							type: "button",
							onClick: () => onOpenMessage(message.id),
						} as const)
					: ({
							href: message.media.url,
							target: "_blank",
							rel: "noreferrer",
						} as const);
				return (
					<Frame
						key={message.id}
						{...(frameProps as Record<string, unknown>)}
						className="relative block aspect-square overflow-hidden bg-muted hover:opacity-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
					>
						{/* biome-ignore lint/performance/noImgElement: external media URL, not a Next.js static asset */}
						<img
							src={message.media.url}
							alt={message.media.caption ?? "Attached image"}
							loading="lazy"
							className="absolute inset-0 size-full object-cover"
						/>
					</Frame>
				);
			})}
		</div>
	);
};
