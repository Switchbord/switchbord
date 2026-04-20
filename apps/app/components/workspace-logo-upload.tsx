"use client";
import { Button } from "@repo/design-system/components/ui/button";
import { Loader2Icon, Trash2Icon, UploadIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

interface Props {
	currentLogoUrl?: string | null;
	workspaceName: string;
	onUpload?: (logoUrl: string, thumbUrl: string) => void;
	onRemove?: () => void;
	size?: "sm" | "md" | "lg";
}

/** Append a cache-busting query param so browsers don't serve a stale cached version. */
function withCacheBust(url: string): string {
	const sep = url.includes("?") ? "&" : "?";
	return `${url}${sep}v=${Date.now()}`;
}

export function WorkspaceLogoUpload({
	currentLogoUrl,
	workspaceName,
	onUpload,
	onRemove,
	size = "md",
}: Props) {
	const inputRef = useRef<HTMLInputElement>(null);
	const router = useRouter();
	const [uploading, setUploading] = useState(false);
	const [removing, setRemoving] = useState(false);
	const [preview, setPreview] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [imgError, setImgError] = useState(false);

	// Sync preview when currentLogoUrl changes (e.g. parent refetches overview)
	useEffect(() => {
		if (currentLogoUrl) {
			setPreview(withCacheBust(currentLogoUrl));
			setImgError(false);
		} else {
			setPreview(null);
			setImgError(false);
		}
	}, [currentLogoUrl]);

	const sizePx = { sm: 48, md: 80, lg: 128 }[size];

	const handleFile = useCallback(
		async (file: File) => {
			if (!file.type.startsWith("image/")) {
				setError("Please upload an image file");
				return;
			}
			if (file.size > 5 * 1024 * 1024) {
				setError("Image must be under 5MB");
				return;
			}
			setError(null);
			setUploading(true);
			setImgError(false);

			// Show local preview immediately via data URL
			const reader = new FileReader();
			reader.onload = (e) => {
				setPreview(e.target?.result as string);
				setImgError(false);
			};
			reader.readAsDataURL(file);

			try {
				const form = new FormData();
				form.append("file", file);
				const res = await fetch("/api/settings/workspace/logo", {
					method: "POST",
					body: form,
				});
				const data = (await res.json()) as {
					logoUrl?: string;
					thumbUrl?: string;
					error?: string;
				};
				if (!res.ok) throw new Error(data.error ?? "Upload failed");
				if (data.logoUrl) {
					// Update preview to the persistent URL with cache-busting
					setPreview(withCacheBust(data.logoUrl));
					// Notify parent with CLEAN URLs (no cache-buster) so it can
					// store the canonical URL and trigger the useEffect correctly.
					onUpload?.(data.logoUrl, data.thumbUrl ?? data.logoUrl);
					// Refresh server-rendered data so other parts of the UI pick up the new logo
					router.refresh();
				}
			} catch (err) {
				setError(err instanceof Error ? err.message : "Upload failed");
				// Revert preview to the last known good URL (or initials)
				if (currentLogoUrl) {
					setPreview(withCacheBust(currentLogoUrl));
				} else {
					setPreview(null);
				}
			} finally {
				setUploading(false);
			}
		},
		[currentLogoUrl, onUpload, router],
	);

	const handleRemove = useCallback(async () => {
		setRemoving(true);
		setError(null);
		try {
			const res = await fetch("/api/settings/workspace/logo", {
				method: "DELETE",
			});
			const data = (await res.json()) as { error?: string };
			if (!res.ok) throw new Error(data.error ?? "Remove failed");
			setPreview(null);
			setImgError(false);
			onRemove?.();
			router.refresh();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Remove failed");
		} finally {
			setRemoving(false);
		}
	}, [onRemove, router]);

	const handleDrop = useCallback(
		(e: React.DragEvent) => {
			e.preventDefault();
			const file = e.dataTransfer.files[0];
			if (file) handleFile(file);
		},
		[handleFile],
	);

	const initials = workspaceName.slice(0, 2).toUpperCase();

	// If the image URL failed to load, show initials instead of broken image icon
	const showImage = preview && !imgError;

	return (
		<div className="flex flex-col items-start gap-3">
			{/* biome-ignore lint/a11y/useSemanticElements: uploader surface needs drag events + custom styling; button would intercept drop handlers */}
			<div
				className="relative cursor-pointer rounded-xl border-2 border-dashed border-zinc-200 hover:border-zinc-400 transition-colors group overflow-hidden"
				style={{ width: sizePx, height: sizePx }}
				onClick={() => !uploading && inputRef.current?.click()}
				onDrop={handleDrop}
				onDragOver={(e) => e.preventDefault()}
				role="button"
				tabIndex={0}
				onKeyDown={(e) => {
					if (e.key === "Enter" || e.key === " ") {
						e.preventDefault();
						if (!uploading) inputRef.current?.click();
					}
				}}
				aria-label="Upload workspace logo"
			>
				{showImage ? (
					// biome-ignore lint/performance/noImgElement: intentional <img> usage
					<img
						src={preview}
						alt={workspaceName}
						className="object-cover w-full h-full"
						onError={() => setImgError(true)}
					/>
				) : (
					<div className="w-full h-full flex items-center justify-center bg-zinc-100 text-zinc-500 font-semibold text-lg">
						{initials}
					</div>
				)}
				<div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
					{uploading ? (
						<Loader2Icon className="size-5 text-white animate-spin" />
					) : (
						<UploadIcon className="size-5 text-white" />
					)}
				</div>
			</div>
			<div className="space-y-1">
				<div className="flex items-center gap-2">
					<Button
						size="sm"
						variant="outline"
						onClick={() => inputRef.current?.click()}
						disabled={uploading || removing}
					>
						{uploading ? "Uploading..." : "Upload logo"}
					</Button>
					{currentLogoUrl && (
						<Button
							size="sm"
							variant="outline"
							onClick={handleRemove}
							disabled={uploading || removing}
						>
							{removing ? (
								<Loader2Icon className="size-4 animate-spin" />
							) : (
								<Trash2Icon className="size-4" />
							)}
						</Button>
					)}
				</div>
				<p className="text-xs text-muted-foreground">
					PNG, JPG, WebP up to 5MB. Cropped to square.
				</p>
				{error && <p className="text-xs text-destructive">{error}</p>}
			</div>
			<input
				ref={inputRef}
				type="file"
				accept="image/*"
				className="hidden"
				onChange={(e) => {
					const f = e.target.files?.[0];
					if (f) handleFile(f);
				}}
			/>
		</div>
	);
}
