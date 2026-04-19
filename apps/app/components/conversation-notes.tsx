"use client";

import { Button } from "@repo/design-system/components/ui/button";
import { ScrollArea } from "@repo/design-system/components/ui/scroll-area";
import { Textarea } from "@repo/design-system/components/ui/textarea";
import {
	PencilIcon,
	Trash2Icon,
	XIcon,
	CheckIcon,
	StickyNoteIcon,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

// ── Types ──────────────────────────────────────────────────────────────

export interface ConversationNote {
	readonly id: string;
	readonly workspace_id: string;
	readonly conversation_id: string;
	readonly author_id: string;
	readonly body: string;
	readonly deleted_at: string | null;
	readonly created_at: string;
	readonly updated_at: string | null;
	readonly author_name: string;
	readonly author_avatar: string | null;
}

interface ConversationNotesProps {
	readonly conversationId: string;
	readonly currentUserId?: string;
}

// ── Component ──────────────────────────────────────────────────────────

export const ConversationNotes = ({
	conversationId,
	currentUserId,
}: ConversationNotesProps) => {
	const [notes, setNotes] = useState<ConversationNote[]>([]);
	const [newNoteBody, setNewNoteBody] = useState("");
	const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
	const [editingBody, setEditingBody] = useState("");
	const [isSubmitting, setIsSubmitting] = useState(false);
	const [isLoading, setIsLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const textareaRef = useRef<HTMLTextAreaElement>(null);

	// ── Fetch notes ───────────────────────────────────────────────────

	const fetchNotes = useCallback(async () => {
		try {
			const response = await fetch(
				`/api/conversations/${conversationId}/notes`,
				{ cache: "no-store" },
			);
			if (!response.ok) {
				throw new Error(`fetch_failed_${response.status}`);
			}
			const payload = (await response.json()) as { notes?: ConversationNote[] };
			setNotes(payload.notes ?? []);
		} catch {
			// Silently ignore fetch errors; will retry on next interaction
		} finally {
			setIsLoading(false);
		}
	}, [conversationId]);

	useEffect(() => {
		void fetchNotes();
	}, [fetchNotes]);

	// ── Create note ───────────────────────────────────────────────────

	const handleCreateNote = useCallback(async () => {
		const trimmed = newNoteBody.trim();
		if (!trimmed || isSubmitting) return;

		setIsSubmitting(true);
		setError(null);

		try {
			const response = await fetch(
				`/api/conversations/${conversationId}/notes`,
				{
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ body: trimmed }),
				},
			);
			if (!response.ok) {
				throw new Error(`create_failed_${response.status}`);
			}
			setNewNoteBody("");
			await fetchNotes();
		} catch (err) {
			setError(
				err instanceof Error ? err.message : "Failed to create note",
			);
		} finally {
			setIsSubmitting(false);
		}
	}, [conversationId, newNoteBody, isSubmitting, fetchNotes]);

	// ── Delete note (soft) ────────────────────────────────────────────

	const handleDeleteNote = useCallback(
		async (noteId: string) => {
			try {
				const response = await fetch(
					`/api/conversations/${conversationId}/notes/${noteId}`,
					{ method: "DELETE" },
				);
				if (!response.ok) {
					throw new Error(`delete_failed_${response.status}`);
				}
				setNotes((prev) => prev.filter((n) => n.id !== noteId));
			} catch (err) {
				setError(
					err instanceof Error ? err.message : "Failed to delete note",
				);
			}
		},
		[conversationId],
	);

	// ── Update note ───────────────────────────────────────────────────

	const handleStartEdit = useCallback((note: ConversationNote) => {
		setEditingNoteId(note.id);
		setEditingBody(note.body);
	}, []);

	const handleCancelEdit = useCallback(() => {
		setEditingNoteId(null);
		setEditingBody("");
	}, []);

	const handleSaveEdit = useCallback(async () => {
		const trimmed = editingBody.trim();
		if (!trimmed || !editingNoteId || isSubmitting) return;

		setIsSubmitting(true);
		setError(null);

		try {
			const response = await fetch(
				`/api/conversations/${conversationId}/notes/${editingNoteId}`,
				{
					method: "PATCH",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ body: trimmed }),
				},
			);
			if (!response.ok) {
				throw new Error(`update_failed_${response.status}`);
			}
			setEditingNoteId(null);
			setEditingBody("");
			await fetchNotes();
		} catch (err) {
			setError(
				err instanceof Error ? err.message : "Failed to update note",
			);
		} finally {
			setIsSubmitting(false);
		}
	}, [conversationId, editingBody, editingNoteId, isSubmitting, fetchNotes]);

	// ── Render ────────────────────────────────────────────────────────

	return (
		<div className="flex flex-col h-full">
			<div className="flex-none p-3">
				<div className="flex items-center gap-2 text-sm font-medium">
					<StickyNoteIcon className="size-4" />
					Internal Notes
				</div>
			</div>

			<ScrollArea className="flex-1 min-h-0">
				<div className="space-y-3 px-3 pb-3">
					{isLoading ? (
						<div className="text-xs text-muted-foreground py-2">
							Loading notes…
						</div>
					) : notes.length === 0 ? (
						<div className="text-xs text-muted-foreground py-2">
							No notes yet. Add an internal note below.
						</div>
					) : (
						notes.map((note) => {
							const isEditing = editingNoteId === note.id;
							const isAuthor = currentUserId === note.author_id;

							return (
								<div
									key={note.id}
									className="rounded-lg border border-border/70 p-3 space-y-2"
								>
									<div className="flex items-center justify-between gap-2">
										<div className="flex items-center gap-2 text-xs text-muted-foreground">
											<span className="font-medium text-foreground">
												{note.author_name}
											</span>
											<span>
												{new Date(note.created_at).toLocaleString()}
											</span>
											{note.updated_at && (
												<span className="italic">
													(edited)
												</span>
											)}
										</div>
										{isAuthor && !isEditing && (
											<div className="flex items-center gap-1">
												<Button
													variant="ghost"
													size="icon"
													className="size-6"
													onClick={() =>
														handleStartEdit(note)
													}
													title="Edit note"
												>
													<PencilIcon className="size-3" />
												</Button>
												<Button
													variant="ghost"
													size="icon"
													className="size-6 text-muted-foreground hover:text-destructive"
													onClick={() =>
														void handleDeleteNote(note.id)
													}
													title="Delete note"
												>
													<Trash2Icon className="size-3" />
												</Button>
											</div>
										)}
									</div>

									{isEditing ? (
										<div className="space-y-2">
											<Textarea
												value={editingBody}
												onChange={(e) =>
													setEditingBody(e.target.value)
												}
												className="resize-none text-sm"
												rows={3}
												autoFocus
											/>
											<div className="flex items-center gap-2">
												<Button
													size="sm"
													variant="default"
													className="gap-1"
													disabled={isSubmitting}
													onClick={() =>
														void handleSaveEdit()
													}
												>
													<CheckIcon className="size-3" />
													Save
												</Button>
												<Button
													size="sm"
													variant="ghost"
													className="gap-1"
													onClick={handleCancelEdit}
												>
													<XIcon className="size-3" />
													Cancel
												</Button>
											</div>
										</div>
									) : (
										<div className="whitespace-pre-wrap text-sm leading-6">
											{note.body}
										</div>
									)}
								</div>
							);
						})
					)}
				</div>
			</ScrollArea>

			{/* New note input */}
			<div className="flex-none border-t border-border p-3 space-y-2">
				{error ? (
					<div className="text-xs text-destructive">{error}</div>
				) : null}
				<Textarea
					ref={textareaRef}
					value={newNoteBody}
					onChange={(e) => setNewNoteBody(e.target.value)}
					placeholder="Add an internal note…"
					className="resize-none text-sm"
					rows={2}
					disabled={isSubmitting}
				/>
				<Button
					size="sm"
					variant="outline"
					className="w-full gap-2"
					disabled={!newNoteBody.trim() || isSubmitting}
					onClick={() => void handleCreateNote()}
				>
					<StickyNoteIcon className="size-3.5" />
					{isSubmitting ? "Adding…" : "Add Note"}
				</Button>
			</div>
		</div>
	);
};
