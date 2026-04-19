"use client";

import { Button } from "@repo/design-system/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuShortcut,
	DropdownMenuTrigger,
} from "@repo/design-system/components/ui/dropdown-menu";
import {
	Dialog,
	DialogContent,
	DialogHeader,
	DialogTitle,
	DialogDescription,
	DialogFooter,
} from "@repo/design-system/components/ui/dialog";
import { Input } from "@repo/design-system/components/ui/input";
import { CheckIcon, PlusIcon, SaveIcon, StarIcon, Trash2Icon, FolderOpenIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SavedView, SavedViewFilters } from "@/lib/saved-views";
import {
	createViewId,
	loadSavedViews,
	removeViewById,
	saveSavedViews,
	updateViewById,
} from "@/lib/saved-views";

// ── Props ─────────────────────────────────────────────────────────────────

interface SavedViewsMenuProps {
	/** Current workspace id (used as localStorage key namespace) */
	workspaceId: string;
	/** Current active filters (captured when saving a new view) */
	currentFilters: SavedViewFilters;
	/** Called when the user selects a saved view to apply */
	onApplyView: (filters: SavedViewFilters) => void;
}

// ── Component ─────────────────────────────────────────────────────────────

export function SavedViewsMenu({
	workspaceId,
	currentFilters,
	onApplyView,
}: SavedViewsMenuProps) {
	const [views, setViews] = useState<readonly SavedView[]>([]);
	const [activeViewId, setActiveViewId] = useState<string | null>(null);
	const [saveDialogOpen, setSaveDialogOpen] = useState(false);
	const [manageDialogOpen, setManageDialogOpen] = useState(false);
	const [newViewName, setNewViewName] = useState("");
	const [renameViewId, setRenameViewId] = useState<string | null>(null);
	const [renameValue, setRenameValue] = useState("");
	const renameInputRef = useRef<HTMLInputElement | null>(null);

	// Load saved views on mount / workspace change
	useEffect(() => {
		setViews(loadSavedViews(workspaceId));
	}, [workspaceId]);

	// Persist whenever views change
	const persist = useCallback(
		(next: readonly SavedView[]) => {
			setViews(next);
			saveSavedViews(workspaceId, next);
		},
		[workspaceId],
	);

	// ── Save current view ──────────────────────────────────────────────
	const handleSaveCurrentView = useCallback(() => {
		const name = newViewName.trim();
		if (!name) return;
		const id = createViewId();
		const view: SavedView = {
			id,
			name,
			filters: currentFilters,
			isDefault: false,
		};
		persist([...views, view]);
		setNewViewName("");
		setSaveDialogOpen(false);
		setActiveViewId(id);
	}, [newViewName, currentFilters, views, persist]);

	// ── Apply a view ───────────────────────────────────────────────────
	const handleApplyView = useCallback(
		(view: SavedView) => {
			setActiveViewId(view.id);
			onApplyView(view.filters);
		},
		[onApplyView],
	);

	// ── Set as default ─────────────────────────────────────────────────
	const handleSetDefault = useCallback(
		(id: string) => {
			persist(
				updateViewById(
					views.map((v) => ({
						...v,
						isDefault: v.id === id,
					})),
					id,
					{ isDefault: true },
				),
			);
		},
		[views, persist],
	);

	// ── Delete a view ─────────────────────────────────────────────────
	const handleDelete = useCallback(
		(id: string) => {
			const next = removeViewById(views, id);
			persist(next);
			if (activeViewId === id) {
				setActiveViewId(null);
			}
		},
		[views, persist, activeViewId],
	);

	// ── Rename a view ─────────────────────────────────────────────────
	const handleStartRename = useCallback(
		(view: SavedView) => {
			setRenameViewId(view.id);
			setRenameValue(view.name);
		},
		[],
	);

	const handleCommitRename = useCallback(() => {
		if (!renameViewId) return;
		const trimmed = renameValue.trim();
		if (trimmed) {
			persist(updateViewById(views, renameViewId, { name: trimmed }));
		}
		setRenameViewId(null);
		setRenameValue("");
	}, [renameViewId, renameValue, views, persist]);

	// Focus rename input on mount
	useEffect(() => {
		if (renameViewId) {
			renameInputRef.current?.focus();
		}
	}, [renameViewId]);

	// Active view display name
	const activeViewName = useMemo(
		() => views.find((v) => v.id === activeViewId)?.name ?? "All conversations",
		[views, activeViewId],
	);

	return (
		<>
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<Button
						variant="outline"
						size="sm"
						className="gap-2"
					>
						<FolderOpenIcon className="size-4" />
						{activeViewName}
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="start" className="w-56">
					<DropdownMenuLabel>Saved Views</DropdownMenuLabel>
					<DropdownMenuSeparator />
					<DropdownMenuGroup>
						{views.length === 0 ? (
							<DropdownMenuItem disabled>
								No saved views yet
							</DropdownMenuItem>
						) : (
							views.map((view) => (
								<DropdownMenuItem
									key={view.id}
									onClick={() => handleApplyView(view)}
									className="gap-2"
								>
									{view.id === activeViewId ? (
										<CheckIcon className="size-4 text-emerald-600" />
									) : (
										<span className="size-4" />
									)}
									<span className="truncate">
										{view.name}
									</span>
									{view.isDefault && (
										<StarIcon className="ml-auto size-3 text-amber-500" />
									)}
								</DropdownMenuItem>
							))
						)}
					</DropdownMenuGroup>
					<DropdownMenuSeparator />
					<DropdownMenuGroup>
						<DropdownMenuItem
							onClick={() => {
								setNewViewName("");
								setSaveDialogOpen(true);
							}}
							className="gap-2"
						>
							<SaveIcon className="size-4" />
							Save current view
						</DropdownMenuItem>
						<DropdownMenuItem
							onClick={() => setManageDialogOpen(true)}
							className="gap-2"
						>
							<PlusIcon className="size-4" />
							Manage views
						</DropdownMenuItem>
					</DropdownMenuGroup>
				</DropdownMenuContent>
			</DropdownMenu>

			{/* Save-current-view dialog */}
			<Dialog open={saveDialogOpen} onOpenChange={setSaveDialogOpen}>
				<DialogContent className="sm:max-w-sm">
					<DialogHeader>
						<DialogTitle>Save Current View</DialogTitle>
						<DialogDescription>
							Give this filter preset a name so you can quickly
							switch back to it later.
						</DialogDescription>
					</DialogHeader>
					<Input
						placeholder="View name"
						value={newViewName}
						onChange={(e) => setNewViewName(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter") handleSaveCurrentView();
						}}
						autoFocus
					/>
					<DialogFooter>
						<Button
							variant="outline"
							onClick={() => setSaveDialogOpen(false)}
						>
							Cancel
						</Button>
						<Button
							onClick={handleSaveCurrentView}
							disabled={!newViewName.trim()}
						>
							Save
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>

			{/* Manage-views dialog */}
			<Dialog open={manageDialogOpen} onOpenChange={setManageDialogOpen}>
				<DialogContent className="sm:max-w-md">
					<DialogHeader>
						<DialogTitle>Manage Saved Views</DialogTitle>
						<DialogDescription>
							Rename, set as default, or delete your saved
							filter presets.
						</DialogDescription>
					</DialogHeader>
					{views.length === 0 ? (
						<p className="py-6 text-center text-sm text-muted-foreground">
							No saved views yet. Use "Save current view" to
							create one.
						</p>
					) : (
						<div className="space-y-2">
							{views.map((view) => (
								<div
									key={view.id}
									className="flex items-center gap-2 rounded-md border border-border/70 px-3 py-2"
								>
									{renameViewId === view.id ? (
										<Input
											ref={renameInputRef}
											value={renameValue}
											onChange={(e) =>
												setRenameValue(e.target.value)
											}
											onBlur={handleCommitRename}
											onKeyDown={(e) => {
												if (e.key === "Enter")
													handleCommitRename();
												if (e.key === "Escape") {
													setRenameViewId(null);
													setRenameValue("");
												}
											}}
											className="h-7 text-sm"
										/>
									) : (
										<span className="flex-1 truncate text-sm">
											{view.name}
											{view.isDefault && (
												<span className="ml-2 text-xs text-amber-500">
													★ default
												</span>
											)}
										</span>
									)}
									{renameViewId !== view.id && (
										<>
											<Button
												variant="ghost"
												size="icon"
												className="size-7"
												title="Rename"
												onClick={() =>
													handleStartRename(view)
												}
											>
												<SaveIcon className="size-3.5" />
											</Button>
											{!view.isDefault && (
												<Button
													variant="ghost"
													size="icon"
													className="size-7"
													title="Set as default"
													onClick={() =>
														handleSetDefault(view.id)
													}
												>
													<StarIcon className="size-3.5" />
												</Button>
											)}
											<Button
												variant="ghost"
												size="icon"
												className="size-7 text-muted-foreground hover:text-destructive"
												title="Delete"
												onClick={() =>
													handleDelete(view.id)
												}
											>
												<Trash2Icon className="size-3.5" />
											</Button>
										</>
									)}
								</div>
							))}
						</div>
					)}
				</DialogContent>
			</Dialog>
		</>
	);
}
