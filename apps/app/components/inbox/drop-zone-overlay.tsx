// BORD-345: drag-and-drop overlay for the conversation pane.

"use client";

import { cn } from "@repo/design-system/lib/utils";
import { UploadCloudIcon } from "lucide-react";

interface DropZoneOverlayProps {
	readonly active: boolean;
	readonly className?: string;
}

export const DropZoneOverlay = ({
	active,
	className,
}: DropZoneOverlayProps) => {
	if (!active) return null;
	return (
		<div
			className={cn(
				"pointer-events-none absolute inset-0 z-30 flex items-center justify-center rounded-lg border-2 border-dashed border-emerald-500/60 bg-emerald-500/10 backdrop-blur-[1px]",
				className,
			)}
		>
			<div className="flex flex-col items-center gap-2 rounded-lg bg-background/90 px-6 py-4 text-sm font-medium text-emerald-700 shadow-lg dark:text-emerald-300">
				<UploadCloudIcon className="size-5" />
				Drop files to attach
			</div>
		</div>
	);
};
