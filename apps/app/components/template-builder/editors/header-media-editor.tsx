"use client";

import { Button } from "@repo/design-system/components/ui/button";
import { Input } from "@repo/design-system/components/ui/input";
import { Label } from "@repo/design-system/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@repo/design-system/components/ui/select";
import type { HeaderMediaComponent } from "@repo/domain";
import { ExternalLinkIcon } from "lucide-react";
import { type Asset, AssetLibrary } from "../../asset-library";

interface Props {
	value: HeaderMediaComponent;
	onChange: (next: HeaderMediaComponent) => void;
}

export function HeaderMediaEditor({ value, onChange }: Props) {
	const handle = value.example?.header_handle?.[0] ?? "";
	const sampleUrl = value.example?.header_url?.[0] ?? "";
	const isImage = value.format === "IMAGE";

	return (
		<div className="space-y-3">
			<div className="space-y-1">
				<Label>Format</Label>
				<Select
					onValueChange={(v) =>
						onChange({
							...value,
							format: v as HeaderMediaComponent["format"],
						})
					}
					value={value.format}
				>
					<SelectTrigger className="w-48">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value="IMAGE">Image</SelectItem>
						<SelectItem value="VIDEO">Video</SelectItem>
						<SelectItem value="DOCUMENT">Document</SelectItem>
					</SelectContent>
				</Select>
			</div>

			{isImage && (
				<div className="space-y-2 rounded-lg border border-dashed bg-muted/20 p-3">
					<div className="space-y-1">
						<Label>Workspace image sample</Label>
						<p className="text-muted-foreground text-xs leading-relaxed">
							Upload or select the image used to preview this template while the
							Meta approval handle is generated.
						</p>
					</div>
					<AssetLibrary
						assetType="image"
						compact
						onSelect={(asset: Asset) =>
							onChange({
								...value,
								example: {
									...value.example,
									header_url: [asset.public_url],
								},
							})
						}
						selectLabel="Use sample"
					/>
					{sampleUrl && (
						<p className="truncate text-muted-foreground text-xs">
							Selected: {sampleUrl}
						</p>
					)}
				</div>
			)}

			<div className="space-y-1">
				<Label htmlFor="media-handle">Sample media handle</Label>
				<Input
					id="media-handle"
					onChange={(e) =>
						onChange({
							...value,
							example: {
								...value.example,
								header_handle: [e.target.value],
							},
						})
					}
					placeholder="handle returned by Meta resumable upload API"
					value={handle}
				/>
				{!handle && (
					<p className="text-xs text-muted-foreground">
						Sample media for approval is uploaded in the next step.
					</p>
				)}
			</div>

			<div>
				<Button asChild size="sm" variant="outline">
					<a
						href="/settings/integrations/channels/whatsapp"
						rel="noopener noreferrer"
						target="_blank"
					>
						<ExternalLinkIcon className="size-3.5" />
						Open asset library
					</a>
				</Button>
			</div>
		</div>
	);
}
