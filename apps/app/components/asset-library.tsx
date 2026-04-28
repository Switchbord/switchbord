"use client";
import { Button } from "@repo/design-system/components/ui/button";
import {
	Tabs,
	TabsContent,
	TabsList,
	TabsTrigger,
} from "@repo/design-system/components/ui/tabs";
import { cn } from "@repo/design-system/lib/utils";
import {
	CopyIcon,
	FileIcon,
	FileTextIcon,
	ImageIcon,
	Loader2Icon,
	TrashIcon,
	UploadIcon,
	VideoIcon,
} from "lucide-react";
import Image from "next/image";
import { useCallback, useEffect, useRef, useState } from "react";

export interface Asset {
	id: string;
	file_name: string;
	public_url: string;
	thumb_url: string | null;
	content_type: string;
	file_size_bytes: number;
	asset_type: "logo" | "image" | "document" | "video";
	created_at: string;
}

interface Props {
	/** When an asset is clicked in the library */
	onSelect?: (asset: Asset) => void;
	/** Compact mode for use in sidebar panels */
	compact?: boolean;
	/** Restrict selectable/uploaded media to one asset kind. */
	assetType?: FilterTab;
	/** Label shown on selectable asset hover. */
	selectLabel?: string;
}

type FilterTab = "all" | "image" | "document" | "video";

function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function acceptForAssetType(assetType: FilterTab): string {
	switch (assetType) {
		case "image":
			return "image/*";
		case "document":
			return "application/pdf";
		case "video":
			return "video/mp4,video/quicktime";
		default:
			return "image/*,application/pdf,video/mp4,video/quicktime";
	}
}

function AssetIcon({
	assetType,
	className,
}: {
	assetType: Asset["asset_type"];
	className?: string;
}) {
	switch (assetType) {
		case "image":
		case "logo":
			return (
				<ImageIcon className={cn("size-6 text-muted-foreground", className)} />
			);
		case "document":
			return (
				<FileTextIcon
					className={cn("size-6 text-muted-foreground", className)}
				/>
			);
		case "video":
			return (
				<VideoIcon className={cn("size-6 text-muted-foreground", className)} />
			);
		default:
			return (
				<FileIcon className={cn("size-6 text-muted-foreground", className)} />
			);
	}
}

export function AssetLibrary({
	onSelect,
	compact = false,
	assetType = "all",
	selectLabel = "Select",
}: Props) {
	const [assets, setAssets] = useState<Asset[]>([]);
	const [loading, setLoading] = useState(true);
	const [activeTab, setActiveTab] = useState<FilterTab>(assetType);
	const [uploading, setUploading] = useState(false);
	const [copiedId, setCopiedId] = useState<string | null>(null);
	const [deletingId, setDeletingId] = useState<string | null>(null);
	const inputRef = useRef<HTMLInputElement>(null);
	const tabsLocked = assetType !== "all";

	const fetchAssets = useCallback(async (type?: string) => {
		setLoading(true);
		try {
			const url =
				type && type !== "all"
					? `/api/settings/assets?type=${type}`
					: "/api/settings/assets";
			const res = await fetch(url);
			const data = (await res.json()) as { assets?: Asset[] };
			setAssets(data.assets ?? []);
		} catch {
			// ignore
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		const nextTab = tabsLocked ? assetType : activeTab;
		fetchAssets(nextTab !== "all" ? nextTab : undefined);
	}, [activeTab, assetType, fetchAssets, tabsLocked]);

	const handleUpload = useCallback(
		async (file: File) => {
			setUploading(true);
			try {
				const form = new FormData();
				form.append("file", file);
				const res = await fetch("/api/settings/assets", {
					method: "POST",
					body: form,
				});
				if (res.ok) {
					const nextTab = tabsLocked ? assetType : activeTab;
					await fetchAssets(nextTab !== "all" ? nextTab : undefined);
				}
			} finally {
				setUploading(false);
			}
		},
		[activeTab, assetType, fetchAssets, tabsLocked],
	);

	const handleCopy = useCallback(async (asset: Asset) => {
		await navigator.clipboard.writeText(asset.public_url);
		setCopiedId(asset.id);
		setTimeout(() => setCopiedId(null), 2000);
	}, []);

	const handleDelete = useCallback(
		async (asset: Asset) => {
			setDeletingId(asset.id);
			try {
				await fetch(`/api/settings/assets/${asset.id}`, { method: "DELETE" });
				const nextTab = tabsLocked ? assetType : activeTab;
				await fetchAssets(nextTab !== "all" ? nextTab : undefined);
			} finally {
				setDeletingId(null);
			}
		},
		[activeTab, assetType, fetchAssets, tabsLocked],
	);

	const effectiveTab = tabsLocked ? assetType : activeTab;

	return (
		<div className={cn("flex flex-col gap-3", compact ? "text-xs" : "")}>
			<div className="flex items-center justify-between gap-2">
				<Tabs
					value={effectiveTab}
					onValueChange={(v) => {
						if (!tabsLocked) setActiveTab(v as FilterTab);
					}}
				>
					<TabsList className={compact ? "h-7" : ""}>
						<TabsTrigger
							value="all"
							disabled={tabsLocked}
							className={compact ? "text-xs px-2 py-0.5" : ""}
						>
							All
						</TabsTrigger>
						<TabsTrigger
							value="image"
							disabled={tabsLocked && assetType !== "image"}
							className={compact ? "text-xs px-2 py-0.5" : ""}
						>
							Images
						</TabsTrigger>
						<TabsTrigger
							value="document"
							disabled={tabsLocked && assetType !== "document"}
							className={compact ? "text-xs px-2 py-0.5" : ""}
						>
							Docs
						</TabsTrigger>
						<TabsTrigger
							value="video"
							disabled={tabsLocked && assetType !== "video"}
							className={compact ? "text-xs px-2 py-0.5" : ""}
						>
							Videos
						</TabsTrigger>
					</TabsList>

					<TabsContent value={effectiveTab} className="mt-0" />
				</Tabs>

				<Button
					size="sm"
					variant="outline"
					disabled={uploading}
					onClick={() => inputRef.current?.click()}
					className={compact ? "h-7 text-xs px-2" : ""}
				>
					{uploading ? (
						<Loader2Icon className="size-3 animate-spin" />
					) : (
						<UploadIcon className="size-3" />
					)}
					{!compact && " Upload"}
				</Button>
				<input
					ref={inputRef}
					type="file"
					className="hidden"
					accept={acceptForAssetType(assetType)}
					onChange={(e) => {
						const f = e.target.files?.[0];
						if (f) void handleUpload(f);
						e.currentTarget.value = "";
					}}
				/>
			</div>

			{loading ? (
				<div className="flex items-center justify-center py-8">
					<Loader2Icon className="size-5 animate-spin text-muted-foreground" />
				</div>
			) : assets.length === 0 ? (
				<div className="flex flex-col items-center justify-center py-8 text-center gap-2">
					<ImageIcon className="size-8 text-muted-foreground/40" />
					<p className="text-sm text-muted-foreground">No assets yet</p>
					<p className="text-xs text-muted-foreground">
						Upload images, documents, or videos
					</p>
				</div>
			) : (
				<div
					className={cn(
						"grid gap-2",
						compact ? "grid-cols-3" : "grid-cols-4 sm:grid-cols-5",
					)}
				>
					{assets.map((asset) => (
						// biome-ignore lint/a11y/useSemanticElements: card is an interactive tile; button element would break grid layout and nested interactive children
						<div
							key={asset.id}
							className="group relative rounded-lg border border-border/70 overflow-hidden cursor-pointer hover:border-zinc-400 transition-colors"
							onClick={() => onSelect?.(asset)}
							role="button"
							tabIndex={0}
							onKeyDown={(e) => {
								if (e.key === "Enter" || e.key === " ") {
									e.preventDefault();
									onSelect?.(asset);
								}
							}}
							title={asset.file_name}
						>
							{/* Thumbnail */}
							<div
								className={cn(
									"flex items-center justify-center bg-muted/30",
									compact ? "h-16" : "h-24",
								)}
							>
								{asset.thumb_url ||
								asset.asset_type === "image" ||
								asset.asset_type === "logo" ? (
									<div className="relative w-full h-full">
										<Image
											src={asset.thumb_url ?? asset.public_url}
											alt={asset.file_name}
											fill
											className="object-cover"
											unoptimized
										/>
									</div>
								) : (
									<AssetIcon assetType={asset.asset_type} />
								)}
							</div>

							{/* File name */}
							{!compact && (
								<div className="px-1.5 py-1">
									<p className="text-xs truncate text-muted-foreground">
										{asset.file_name}
									</p>
									<p className="text-xs text-muted-foreground/60">
										{formatBytes(asset.file_size_bytes)}
									</p>
								</div>
							)}

							{/* Hover actions */}
							<div className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-1">
								{onSelect && (
									<span className="rounded bg-white/20 px-2 py-1 font-medium text-white text-xs">
										{selectLabel}
									</span>
								)}
								<button
									type="button"
									className="rounded bg-white/20 p-1 hover:bg-white/30 transition-colors"
									onClick={(e) => {
										e.stopPropagation();
										void handleCopy(asset);
									}}
									title="Copy URL"
								>
									<CopyIcon
										className={cn(
											"text-white",
											copiedId === asset.id
												? "text-emerald-300 dark:text-emerald-400"
												: "",
											compact ? "size-3" : "size-3.5",
										)}
									/>
								</button>
								<button
									type="button"
									className="rounded bg-white/20 p-1 hover:bg-red-500/60 transition-colors"
									onClick={(e) => {
										e.stopPropagation();
										void handleDelete(asset);
									}}
									title="Delete"
									disabled={deletingId === asset.id}
								>
									{deletingId === asset.id ? (
										<Loader2Icon
											className={cn(
												"text-white animate-spin",
												compact ? "size-3" : "size-3.5",
											)}
										/>
									) : (
										<TrashIcon
											className={cn(
												"text-white",
												compact ? "size-3" : "size-3.5",
											)}
										/>
									)}
								</button>
							</div>
						</div>
					))}
				</div>
			)}
		</div>
	);
}
