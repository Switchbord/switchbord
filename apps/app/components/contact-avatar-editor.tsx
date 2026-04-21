"use client";

import { ContactAvatar } from "@repo/design-system/components/contact-avatar";
import { Button } from "@repo/design-system/components/ui/button";
import { Loader2, Trash2, Upload } from "lucide-react";
import { useRef, useState } from "react";

export type ContactAvatarEditorProps = {
	contactId: string;
	name?: string | null;
	waId?: string | null;
	phoneE164?: string | null;
	avatarUrl?: string | null;
	onChange?: (url: string | null) => void;
};

export function ContactAvatarEditor({
	contactId,
	name,
	waId,
	phoneE164,
	avatarUrl,
	onChange,
}: ContactAvatarEditorProps) {
	const inputRef = useRef<HTMLInputElement>(null);
	const [current, setCurrent] = useState<string | null>(avatarUrl ?? null);
	const [busy, setBusy] = useState<false | "upload" | "delete">(false);
	const [error, setError] = useState<string | null>(null);

	const handleFile = async (file: File) => {
		setBusy("upload");
		setError(null);
		try {
			const fd = new FormData();
			fd.append("file", file);
			const res = await fetch(`/api/contacts/${contactId}/avatar`, {
				method: "POST",
				body: fd,
			});
			if (!res.ok) {
				const payload = (await res.json().catch(() => null)) as {
					error?: string;
				} | null;
				throw new Error(payload?.error ?? `upload failed (${res.status})`);
			}
			const data = (await res.json()) as { avatar_url: string };
			setCurrent(data.avatar_url);
			onChange?.(data.avatar_url);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Upload failed");
		} finally {
			setBusy(false);
			if (inputRef.current) inputRef.current.value = "";
		}
	};

	const handleDelete = async () => {
		setBusy("delete");
		setError(null);
		try {
			const res = await fetch(`/api/contacts/${contactId}/avatar`, {
				method: "DELETE",
			});
			if (!res.ok) {
				const payload = (await res.json().catch(() => null)) as {
					error?: string;
				} | null;
				throw new Error(payload?.error ?? `delete failed (${res.status})`);
			}
			setCurrent(null);
			onChange?.(null);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Delete failed");
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="flex items-center gap-3">
			<ContactAvatar
				name={name}
				waId={waId}
				phoneE164={phoneE164}
				avatarUrl={current}
				size="lg"
			/>
			<div className="flex flex-col gap-1.5">
				<div className="flex gap-2">
					<Button
						type="button"
						size="sm"
						variant="outline"
						disabled={busy !== false}
						onClick={() => inputRef.current?.click()}
						className="gap-1.5"
					>
						{busy === "upload" ? (
							<Loader2 className="size-3.5 animate-spin" />
						) : (
							<Upload className="size-3.5" />
						)}
						{current ? "Replace" : "Upload"}
					</Button>
					{current ? (
						<Button
							type="button"
							size="sm"
							variant="ghost"
							disabled={busy !== false}
							onClick={handleDelete}
							className="gap-1.5"
						>
							{busy === "delete" ? (
								<Loader2 className="size-3.5 animate-spin" />
							) : (
								<Trash2 className="size-3.5" />
							)}
							Remove
						</Button>
					) : null}
				</div>
				<p className="text-xs text-muted-foreground">
					JPG, PNG or WEBP, up to 2&nbsp;MB. Auto-resized to 256×256.
				</p>
				{error ? <p className="text-xs text-destructive">{error}</p> : null}
			</div>
			<input
				ref={inputRef}
				type="file"
				accept="image/jpeg,image/png,image/webp"
				className="hidden"
				onChange={(e) => {
					const f = e.target.files?.[0];
					if (f) void handleFile(f);
				}}
			/>
		</div>
	);
}
