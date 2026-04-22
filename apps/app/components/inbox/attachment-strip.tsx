// BORD-345: horizontal strip of pending attachment chips above the composer.

"use client";

import { Button } from "@repo/design-system/components/ui/button";
import { cn } from "@repo/design-system/lib/utils";
import {
	FileIcon,
	FileTextIcon,
	ImageIcon,
	VideoIcon,
	XIcon,
} from "lucide-react";
import type { PendingAttachment } from "./attachment-adapter";

interface AttachmentStripProps {
	readonly attachments: readonly PendingAttachment[];
	readonly onRemove: (id: string) => void;
	readonly disabled?: boolean;
	readonly warnOverLimit?: boolean;
	readonly className?: string;
}

const formatSize = (bytes: number): string => {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

const iconFor = (mime: string) => {
	if (mime.startsWith("image/")) return ImageIcon;
	if (mime.startsWith("video/")) return VideoIcon;
	if (mime === "application/pdf") return FileTextIcon;
	return FileIcon;
};

export const AttachmentStrip = ({
	attachments,
	onRemove,
	disabled,
	warnOverLimit,
	className,
}: AttachmentStripProps) => {
	if (attachments.length === 0) return null;
	return (
		<div className={cn("space-y-2", className)}>
			{warnOverLimit ? (
				<div className="text-xs text-amber-600 dark:text-amber-400">
					Maximum 10 attachments — additional files were skipped.
				</div>
			) : null}
			<div className="flex gap-2 overflow-x-auto pb-1">
				{attachments.map((att) => {
					const isVisual =
						att.file.type.startsWith("image/") ||
						att.file.type.startsWith("video/");
					const Icon = iconFor(att.file.type);
					return (
						<div
							key={att.id}
							className="group relative flex shrink-0 items-center gap-2 rounded-md border bg-background px-2 py-1.5 text-xs"
							data-slot="attachment-chip"
						>
							{isVisual && att.previewUrl ? (
								// Preview thumbnail
								att.file.type.startsWith("image/") ? (
									// biome-ignore lint/performance/noImgElement: local object URL, not optimisable
									<img
										src={att.previewUrl}
										alt=""
										className="size-[60px] shrink-0 rounded object-cover"
									/>
								) : (
									<video
										src={att.previewUrl}
										className="size-[60px] shrink-0 rounded object-cover bg-muted"
										muted
										playsInline
									>
										<track kind="captions" />
									</video>
								)
							) : (
								<div className="flex size-[60px] shrink-0 items-center justify-center rounded bg-muted">
									<Icon className="size-6 text-muted-foreground" />
								</div>
							)}
							<div className="flex min-w-0 max-w-[140px] flex-col">
								<span className="truncate font-medium" title={att.file.name}>
									{att.file.name}
								</span>
								<span className="text-muted-foreground">
									{formatSize(att.file.size)}
								</span>
							</div>
							<Button
								variant="ghost"
								size="icon"
								type="button"
								aria-label={`Remove ${att.file.name}`}
								className="size-6 shrink-0 opacity-70 hover:opacity-100"
								disabled={disabled}
								onClick={() => onRemove(att.id)}
							>
								<XIcon className="size-3" />
							</Button>
						</div>
					);
				})}
			</div>
		</div>
	);
};
