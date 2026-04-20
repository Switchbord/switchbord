"use client";

import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@repo/design-system/components/ui/alert-dialog";
import { Button } from "@repo/design-system/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@repo/design-system/components/ui/dialog";
import { Input } from "@repo/design-system/components/ui/input";
import { Label } from "@repo/design-system/components/ui/label";
import { Textarea } from "@repo/design-system/components/ui/textarea";
import { PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

interface SavedReply {
	id: string;
	name: string;
	body: string;
	shortcut: string | null;
	created_at: string;
}

interface SavedRepliesManagerProps {
	workspaceId: string;
}

export const SavedRepliesManager = ({
	workspaceId: _workspaceId,
}: SavedRepliesManagerProps) => {
	const [replies, setReplies] = useState<readonly SavedReply[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);

	// Dialog state
	const [dialogOpen, setDialogOpen] = useState(false);
	const [editingReply, setEditingReply] = useState<SavedReply | null>(null);
	const [formName, setFormName] = useState("");
	const [formBody, setFormBody] = useState("");
	const [formShortcut, setFormShortcut] = useState("");
	const [saving, setSaving] = useState(false);
	const [formError, setFormError] = useState<string | null>(null);

	// Delete confirmation
	const [deleteTarget, setDeleteTarget] = useState<SavedReply | null>(null);
	const [deleting, setDeleting] = useState(false);

	const fetchReplies = useCallback(async () => {
		try {
			const res = await fetch("/api/saved-replies");
			if (!res.ok) throw new Error("Failed to load");
			const data = (await res.json()) as { replies?: SavedReply[] };
			setReplies(data.replies ?? []);
		} catch {
			setError("Failed to load saved replies");
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		void fetchReplies();
	}, [fetchReplies]);

	const openCreateDialog = () => {
		setEditingReply(null);
		setFormName("");
		setFormBody("");
		setFormShortcut("");
		setFormError(null);
		setDialogOpen(true);
	};

	const openEditDialog = (reply: SavedReply) => {
		setEditingReply(reply);
		setFormName(reply.name);
		setFormBody(reply.body);
		setFormShortcut(reply.shortcut ?? "");
		setFormError(null);
		setDialogOpen(true);
	};

	const handleSave = async () => {
		setFormError(null);
		if (!formName.trim()) {
			setFormError("Name is required");
			return;
		}
		if (!formBody.trim()) {
			setFormError("Body is required");
			return;
		}
		setSaving(true);
		try {
			const shortcut = formShortcut.trim() || undefined;
			if (editingReply) {
				const res = await fetch("/api/saved-replies", {
					method: "PATCH",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						id: editingReply.id,
						name: formName.trim(),
						body: formBody.trim(),
						shortcut: shortcut ?? null,
					}),
				});
				if (!res.ok) {
					const data = (await res.json()) as { error?: string };
					if (data.error === "shortcut_exists") {
						setFormError("That shortcut is already in use");
						setSaving(false);
						return;
					}
					throw new Error("Update failed");
				}
			} else {
				const res = await fetch("/api/saved-replies", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						name: formName.trim(),
						body: formBody.trim(),
						shortcut,
					}),
				});
				if (!res.ok) {
					const data = (await res.json()) as { error?: string };
					if (data.error === "shortcut_exists") {
						setFormError("That shortcut is already in use");
						setSaving(false);
						return;
					}
					throw new Error("Create failed");
				}
			}
			setDialogOpen(false);
			await fetchReplies();
		} catch {
			setFormError("Failed to save reply");
		} finally {
			setSaving(false);
		}
	};

	const handleDelete = async () => {
		if (!deleteTarget) return;
		setDeleting(true);
		try {
			const res = await fetch("/api/saved-replies", {
				method: "DELETE",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ id: deleteTarget.id }),
			});
			if (!res.ok) throw new Error("Delete failed");
			setDeleteTarget(null);
			await fetchReplies();
		} catch {
			setError("Failed to delete reply");
		} finally {
			setDeleting(false);
		}
	};

	if (loading) {
		return (
			<div className="space-y-4">
				<div className="flex items-center justify-between">
					<h3 className="text-lg font-semibold">Saved Replies</h3>
				</div>
				<p className="text-sm text-muted-foreground">Loading…</p>
			</div>
		);
	}

	return (
		<div className="space-y-4">
			<div className="flex items-center justify-between">
				<h3 className="text-lg font-semibold">Saved Replies</h3>
				<Button size="sm" className="gap-1.5" onClick={openCreateDialog}>
					<PlusIcon className="size-4" />
					Add Reply
				</Button>
			</div>

			{error && (
				<div className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">
					{error}
				</div>
			)}

			{replies.length === 0 ? (
				<p className="text-sm text-muted-foreground">
					No saved replies yet. Create one to speed up your responses.
				</p>
			) : (
				<div className="space-y-2">
					{replies.map((reply) => (
						<div
							key={reply.id}
							className="flex items-start justify-between gap-3 rounded-lg border border-border/70 p-3"
						>
							<div className="min-w-0 flex-1 space-y-1">
								<div className="flex items-center gap-2">
									<span className="font-medium text-sm">{reply.name}</span>
									{reply.shortcut && (
										<code className="rounded bg-muted px-1.5 py-0.5 text-xs font-mono">
											{reply.shortcut}
										</code>
									)}
								</div>
								<p className="text-xs text-muted-foreground line-clamp-2">
									{reply.body}
								</p>
							</div>
							<div className="flex items-center gap-1 shrink-0">
								<Button
									size="icon"
									variant="ghost"
									className="size-8"
									onClick={() => openEditDialog(reply)}
									title="Edit"
								>
									<PencilIcon className="size-3.5" />
								</Button>
								<Button
									size="icon"
									variant="ghost"
									className="size-8 text-destructive"
									onClick={() => setDeleteTarget(reply)}
									title="Delete"
								>
									<Trash2Icon className="size-3.5" />
								</Button>
							</div>
						</div>
					))}
				</div>
			)}

			{/* Add / Edit Dialog */}
			<Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
				<DialogContent className="sm:max-w-lg">
					<DialogHeader>
						<DialogTitle>
							{editingReply ? "Edit Saved Reply" : "New Saved Reply"}
						</DialogTitle>
						<DialogDescription>
							{editingReply
								? "Update the name, body, or shortcut for this saved reply."
								: "Create a canned response that operators can quickly insert into conversations."}
						</DialogDescription>
					</DialogHeader>

					<div className="space-y-4">
						<div className="space-y-2">
							<Label htmlFor="saved-reply-name">Name</Label>
							<Input
								id="saved-reply-name"
								placeholder='e.g. "Greeting" or "Business Hours"'
								value={formName}
								onChange={(e) => setFormName(e.target.value)}
								maxLength={128}
							/>
						</div>
						<div className="space-y-2">
							<Label htmlFor="saved-reply-shortcut">Shortcut (optional)</Label>
							<Input
								id="saved-reply-shortcut"
								placeholder='e.g. "/hello" or "/hours"'
								value={formShortcut}
								onChange={(e) => setFormShortcut(e.target.value)}
								maxLength={64}
							/>
							<p className="text-xs text-muted-foreground">
								Type this shortcut in the compose area to quickly insert the
								reply.
							</p>
						</div>
						<div className="space-y-2">
							<Label htmlFor="saved-reply-body">Message body</Label>
							<Textarea
								id="saved-reply-body"
								placeholder="Hi there! Thanks for reaching out…"
								value={formBody}
								onChange={(e) => setFormBody(e.target.value)}
								className="min-h-[120px] resize-none"
							/>
						</div>
						{formError && (
							<div className="text-sm text-destructive">{formError}</div>
						)}
					</div>

					<DialogFooter>
						<Button
							variant="outline"
							onClick={() => setDialogOpen(false)}
							disabled={saving}
						>
							Cancel
						</Button>
						<Button onClick={() => void handleSave()} disabled={saving}>
							{saving ? "Saving…" : editingReply ? "Save changes" : "Create"}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>

			{/* Delete Confirmation */}
			<AlertDialog
				open={!!deleteTarget}
				onOpenChange={(open) => !open && setDeleteTarget(null)}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>Delete saved reply?</AlertDialogTitle>
						<AlertDialogDescription>
							This will permanently delete "{deleteTarget?.name}". This action
							cannot be undone.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
						<AlertDialogAction
							onClick={() => void handleDelete()}
							disabled={deleting}
							className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
						>
							{deleting ? "Deleting…" : "Delete"}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
};
