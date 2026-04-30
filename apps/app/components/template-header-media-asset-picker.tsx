"use client";

import { Button } from "@repo/design-system/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@repo/design-system/components/ui/dialog";
import { ImageIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { type Asset, AssetLibrary } from "./asset-library";

interface Props {
	readonly value?: string;
	readonly onChange: (url: string | undefined) => void;
	readonly disabled?: boolean;
}

export function TemplateHeaderMediaAssetPicker({
	value,
	onChange,
	disabled = false,
}: Props) {
	const [open, setOpen] = useState(false);

	return (
		<div className="space-y-2 rounded-lg border border-dashed bg-muted/20 p-3">
			<div className="flex items-start justify-between gap-3">
				<div className="space-y-1">
					<p className="font-medium text-sm">Send-time image</p>
					<p className="text-muted-foreground text-xs leading-relaxed">
						Image-header templates require a runtime image when sent. Choose an
						uploaded workspace asset, or upload one here before sending.
					</p>
				</div>
				<Dialog open={open} onOpenChange={setOpen}>
					<DialogTrigger asChild>
						<Button
							disabled={disabled}
							size="sm"
							type="button"
							variant="outline"
						>
							<ImageIcon className="size-3.5" />
							{value ? "Change image" : "Choose image"}
						</Button>
					</DialogTrigger>
					<DialogContent className="max-w-3xl">
						<DialogHeader>
							<DialogTitle>Select image header asset</DialogTitle>
							<DialogDescription>
								Choose a workspace image to send with this template header.
							</DialogDescription>
						</DialogHeader>
						<AssetLibrary
							assetType="image"
							onSelect={(asset: Asset) => {
								onChange(asset.public_url);
								setOpen(false);
							}}
							selectLabel="Use image"
						/>
					</DialogContent>
				</Dialog>
			</div>

			{value && (
				<div className="flex items-center gap-2 rounded-md border bg-background p-2">
					{/* biome-ignore lint/performance/noImgElement: selected asset thumbnail inside a form control */}
					<img
						alt="Selected template header"
						className="size-14 rounded object-cover"
						src={value}
					/>
					<p className="min-w-0 flex-1 truncate text-muted-foreground text-xs">
						{value}
					</p>
					<Button
						disabled={disabled}
						onClick={() => onChange(undefined)}
						size="icon"
						type="button"
						variant="ghost"
					>
						<XIcon className="size-4" />
						<span className="sr-only">Clear image</span>
					</Button>
				</div>
			)}
		</div>
	);
}
