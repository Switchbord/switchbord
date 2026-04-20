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
import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@repo/design-system/components/ui/dropdown-menu";
import {
	CheckIcon,
	ChevronDownIcon,
	DownloadIcon,
	LayersIcon,
	MinusIcon,
	PlusIcon,
	TagIcon,
	Trash2Icon,
	XIcon,
} from "lucide-react";
import { useState } from "react";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type BulkAction = "tag-add" | "tag-remove" | "segment" | "export" | "delete";

type BulkActionBarProps = {
	/** Number of currently selected contacts */
	selectedCount: number;
	/** Total number of contacts in the current view */
	totalCount: number;
	/** Whether all contacts in the view are selected */
	allSelected: boolean;
	/** Callback to select all contacts */
	onSelectAll: () => void;
	/** Callback to clear the selection */
	onClearSelection: () => void;
	/** Callback when a bulk action is triggered */
	onAction: (action: BulkAction) => void;
	/** Whether an operation is in progress */
	loading?: boolean;
};

// ---------------------------------------------------------------------------
// BulkActionBar
// ---------------------------------------------------------------------------

export const BulkActionBar = ({
	selectedCount,
	totalCount,
	allSelected,
	onSelectAll,
	onClearSelection,
	onAction,
	loading = false,
}: BulkActionBarProps) => {
	const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);

	if (selectedCount === 0) {
		return null;
	}

	return (
		<>
			<AlertDialog open={deleteConfirmOpen} onOpenChange={setDeleteConfirmOpen}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>
							Delete {selectedCount} contacts?
						</AlertDialogTitle>
						<AlertDialogDescription>
							This will soft-delete {selectedCount} selected{" "}
							{selectedCount === 1 ? "contact" : "contacts"}. They will be
							marked as deleted but can be recovered by an administrator. This
							action cannot be undone from the contact ledger view.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel disabled={loading}>Cancel</AlertDialogCancel>
						<AlertDialogAction
							className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
							onClick={() => {
								onAction("delete");
								setDeleteConfirmOpen(false);
							}}
							disabled={loading}
						>
							{loading ? "Deleting…" : "Delete contacts"}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>

			<div className="flex items-center gap-3 rounded-lg border border-border/70 bg-muted/40 px-4 py-2">
				{/* Selection info */}
				<div className="flex items-center gap-2 text-sm font-medium">
					<Badge variant="secondary" className="tabular-nums">
						{selectedCount}
					</Badge>
					<span>selected</span>
				</div>

				{/* Select all / clear */}
				{!allSelected && (
					<Button
						variant="ghost"
						size="sm"
						onClick={onSelectAll}
						disabled={loading}
					>
						<CheckIcon className="size-3.5" />
						Select all {totalCount}
					</Button>
				)}
				<Button
					variant="ghost"
					size="sm"
					onClick={onClearSelection}
					disabled={loading}
				>
					<XIcon className="size-3.5" />
					Clear
				</Button>

				{/* Separator */}
				<div className="mx-1 h-5 w-px bg-border" />

				{/* Action buttons */}
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<Button variant="outline" size="sm" disabled={loading}>
							<TagIcon className="size-3.5" />
							Tag
							<ChevronDownIcon className="size-3.5" />
						</Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="start">
						<DropdownMenuItem onClick={() => onAction("tag-add")}>
							<PlusIcon className="size-4" />
							Add tags
						</DropdownMenuItem>
						<DropdownMenuSeparator />
						<DropdownMenuItem onClick={() => onAction("tag-remove")}>
							<MinusIcon className="size-4" />
							Remove tags
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>

				<Button
					variant="outline"
					size="sm"
					onClick={() => onAction("segment")}
					disabled={loading}
				>
					<LayersIcon className="size-3.5" />
					Add to segment
				</Button>

				<Button
					variant="outline"
					size="sm"
					onClick={() => onAction("export")}
					disabled={loading}
				>
					<DownloadIcon className="size-3.5" />
					Export
				</Button>

				<Button
					variant="outline"
					size="sm"
					className="text-destructive hover:text-destructive"
					onClick={() => setDeleteConfirmOpen(true)}
					disabled={loading}
				>
					<Trash2Icon className="size-3.5" />
					Delete
				</Button>
			</div>
		</>
	);
};

export type { BulkAction };
