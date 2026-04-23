"use client";

import { Button } from "@repo/design-system/components/ui/button";
import { Checkbox } from "@repo/design-system/components/ui/checkbox";
import {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
	CommandSeparator,
} from "@repo/design-system/components/ui/command";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@repo/design-system/components/ui/dialog";
import { Input } from "@repo/design-system/components/ui/input";
import { PlusIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

type Tag = {
	id: string;
	label: string;
	tone: string;
};

interface TagPickerDialogProps {
	open: boolean;
	onClose: () => void;
	onConfirm: (tagIds: string[], action: "add" | "remove") => void;
	action: "add" | "remove";
}

export const TagPickerDialog = ({
	open,
	onClose,
	onConfirm,
	action,
}: TagPickerDialogProps) => {
	const [tags, setTags] = useState<Tag[]>([]);
	const [selectedTagIds, setSelectedTagIds] = useState<Set<string>>(new Set());
	const [loading, setLoading] = useState(false);
	const [creating, setCreating] = useState(false);
	const [newTagLabel, setNewTagLabel] = useState("");

	const fetchTags = useCallback(async () => {
		try {
			const res = await fetch("/api/tags");
			if (res.ok) {
				const data = (await res.json()) as { tags: Tag[] };
				setTags(data.tags);
			}
		} catch {
			// ignore
		}
	}, []);

	useEffect(() => {
		if (open) {
			setSelectedTagIds(new Set());
			setNewTagLabel("");
			setCreating(false);
			fetchTags();
		}
	}, [open, fetchTags]);

	const toggleTag = (tagId: string) => {
		setSelectedTagIds((prev) => {
			const next = new Set(prev);
			if (next.has(tagId)) {
				next.delete(tagId);
			} else {
				next.add(tagId);
			}
			return next;
		});
	};

	const handleCreateTag = async () => {
		if (!newTagLabel.trim()) return;
		setLoading(true);
		try {
			const res = await fetch("/api/tags", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ label: newTagLabel.trim() }),
			});
			if (res.ok) {
				const data = (await res.json()) as { tag: Tag };
				setTags((prev) => {
					if (prev.some((t) => t.id === data.tag.id)) return prev;
					return [...prev, data.tag].sort((a, b) =>
						a.label.localeCompare(b.label),
					);
				});
				setSelectedTagIds((prev) => new Set([...prev, data.tag.id]));
				setNewTagLabel("");
				setCreating(false);
			}
		} catch {
			// ignore
		} finally {
			setLoading(false);
		}
	};

	const handleConfirm = () => {
		onConfirm([...selectedTagIds], action);
		onClose();
	};

	const title =
		action === "add" ? "Add tags to contacts" : "Remove tags from contacts";
	const description =
		action === "add"
			? "Select tags to add to the selected contacts."
			: "Select tags to remove from the selected contacts.";

	return (
		<Dialog open={open} onOpenChange={(v) => !v && onClose()}>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>{title}</DialogTitle>
					<DialogDescription>{description}</DialogDescription>
				</DialogHeader>

				<div className="flex flex-col gap-3">
					<Command className="rounded-lg border shadow-none">
						<CommandInput placeholder="Search tags..." />
						<CommandList>
							<CommandEmpty>No tags found.</CommandEmpty>
							<CommandGroup>
								{tags.map((tag) => (
									<CommandItem
										key={tag.id}
										onSelect={() => toggleTag(tag.id)}
										className="flex items-center gap-2 cursor-pointer"
									>
										<Checkbox
											checked={selectedTagIds.has(tag.id)}
											onCheckedChange={() => toggleTag(tag.id)}
											onClick={(e) => e.stopPropagation()}
											aria-label={`Select tag ${tag.label}`}
										/>
										<span>{tag.label}</span>
									</CommandItem>
								))}
							</CommandGroup>
							{tags.length > 0 && <CommandSeparator />}
							<CommandGroup>
								{creating ? (
									<div className="flex items-center gap-2 p-2">
										<Input
											autoFocus
											className="h-7 flex-1 text-sm"
											placeholder="Tag label..."
											value={newTagLabel}
											onChange={(e) => setNewTagLabel(e.target.value)}
											onKeyDown={(e) => {
												if (e.key === "Enter") handleCreateTag();
												if (e.key === "Escape") {
													setCreating(false);
													setNewTagLabel("");
												}
											}}
											disabled={loading}
										/>
										<Button
											size="sm"
											onClick={handleCreateTag}
											disabled={loading || !newTagLabel.trim()}
										>
											Create
										</Button>
									</div>
								) : (
									<CommandItem
										onSelect={() => setCreating(true)}
										className="flex items-center gap-2 text-muted-foreground"
									>
										<PlusIcon className="size-4" />
										Create new tag
									</CommandItem>
								)}
							</CommandGroup>
						</CommandList>
					</Command>
				</div>

				<DialogFooter>
					<Button variant="outline" onClick={onClose}>
						Cancel
					</Button>
					<Button disabled={selectedTagIds.size === 0} onClick={handleConfirm}>
						{action === "add"
							? `Add ${selectedTagIds.size > 0 ? selectedTagIds.size : ""} tag${selectedTagIds.size !== 1 ? "s" : ""}`
							: `Remove ${selectedTagIds.size > 0 ? selectedTagIds.size : ""} tag${selectedTagIds.size !== 1 ? "s" : ""}`}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};
