"use client";

import type { ConversationLabel } from "@repo/database";
import { Button } from "@repo/design-system/components/ui/button";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@repo/design-system/components/ui/popover";
import { ScrollArea } from "@repo/design-system/components/ui/scroll-area";
import { CheckIcon, PlusIcon, SearchIcon, TagIcon, XIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import {
	type Dispatch,
	type SetStateAction,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { LabelBadge } from "./label-badge";

// ── Types ──────────────────────────────────────────────────────────────

interface LabelPickerProps {
	readonly conversationId: string;
	readonly onLabelsChange?: () => void;
	// Frontend audit #8: the workspace label list, when the parent already
	// holds it (InboxWorkspace loads it once on mount). The picker then fetches
	// only the conversation's labels on a conversation switch, refreshes the
	// workspace list when it opens, and updates the parent's list through
	// `onWorkspaceLabelsChange` (a state setter: a created label is merged in
	// with a functional update). Without it, the picker loads the workspace
	// list itself, as before.
	readonly workspaceLabels?: readonly ConversationLabel[];
	readonly onWorkspaceLabelsChange?: Dispatch<
		SetStateAction<readonly ConversationLabel[]>
	>;
}

/** `current` with `labels` added, or replaced where the id already exists. */
export const mergeLabelsById = <T extends { readonly id: string }>(
	current: readonly T[],
	labels: readonly T[],
): T[] => {
	const incoming = new Map(labels.map((label) => [label.id, label]));
	const merged = current.map((label) => {
		const next = incoming.get(label.id);
		if (!next) return label;
		incoming.delete(label.id);
		return next;
	});
	return [...merged, ...incoming.values()];
};

const ignoreLabelsChange: Dispatch<
	SetStateAction<readonly ConversationLabel[]>
> = () => undefined;

// ── Component ──────────────────────────────────────────────────────────

export const LabelPicker = ({
	conversationId,
	onLabelsChange,
	workspaceLabels: providedWorkspaceLabels,
	onWorkspaceLabelsChange,
}: LabelPickerProps) => {
	const t = useTranslations("inbox.labelPicker");
	const [isOpen, setIsOpen] = useState(false);
	const [ownWorkspaceLabels, setOwnWorkspaceLabels] = useState<
		readonly ConversationLabel[]
	>([]);
	const hasProvidedWorkspaceLabels = providedWorkspaceLabels !== undefined;
	const workspaceLabels = providedWorkspaceLabels ?? ownWorkspaceLabels;
	const onWorkspaceLabelsChangeRef = useRef(onWorkspaceLabelsChange);
	onWorkspaceLabelsChangeRef.current = onWorkspaceLabelsChange;
	const setWorkspaceLabels = useCallback<
		Dispatch<SetStateAction<readonly ConversationLabel[]>>
	>(
		(update) => {
			if (hasProvidedWorkspaceLabels) {
				(onWorkspaceLabelsChangeRef.current ?? ignoreLabelsChange)(update);
				return;
			}
			setOwnWorkspaceLabels(update);
		},
		[hasProvidedWorkspaceLabels],
	);
	const [conversationLabels, setConversationLabels] = useState<
		ConversationLabel[]
	>([]);
	const [search, setSearch] = useState("");
	const [isLoading, setIsLoading] = useState(true);
	const [isCreating, setIsCreating] = useState(false);
	const [isToggling, setIsToggling] = useState<string | null>(null);
	const searchInputRef = useRef<HTMLInputElement>(null);
	const fetchSequenceRef = useRef(0);

	// Fetch the conversation's labels, plus the workspace labels unless the
	// parent provides them and this is not an explicit refresh (popover open).
	const fetchLabels = useCallback(
		async ({ includeWorkspace }: { readonly includeWorkspace: boolean }) => {
			const sequence = fetchSequenceRef.current + 1;
			fetchSequenceRef.current = sequence;
			try {
				const [wsRes, convRes] = await Promise.all([
					includeWorkspace
						? fetch("/api/labels", { cache: "no-store" })
						: Promise.resolve(null),
					fetch(`/api/conversations/${conversationId}/labels`, {
						cache: "no-store",
					}),
				]);

				if (fetchSequenceRef.current !== sequence) return;

				if (wsRes?.ok) {
					const wsPayload = (await wsRes.json()) as {
						labels?: ConversationLabel[];
					};
					if (fetchSequenceRef.current === sequence) {
						setWorkspaceLabels(wsPayload.labels ?? []);
					}
				}

				if (convRes.ok) {
					const convPayload = (await convRes.json()) as {
						labels?: ConversationLabel[];
					};
					if (fetchSequenceRef.current === sequence) {
						setConversationLabels(convPayload.labels ?? []);
					}
				}
			} catch {
				// Silently ignore; will retry on next open
			} finally {
				if (fetchSequenceRef.current === sequence) {
					setIsLoading(false);
				}
			}
		},
		[conversationId, setWorkspaceLabels],
	);

	useEffect(() => {
		setConversationLabels([]);
		setSearch("");
		setIsLoading(true);
		void fetchLabels({ includeWorkspace: !hasProvidedWorkspaceLabels });
	}, [fetchLabels, hasProvidedWorkspaceLabels]);

	useEffect(() => {
		if (!isOpen) return;
		void fetchLabels({ includeWorkspace: true });
	}, [isOpen, fetchLabels]);

	// Focus search input when popover opens
	useEffect(() => {
		if (isOpen) {
			const timer = setTimeout(() => {
				searchInputRef.current?.focus();
			}, 50);
			return () => clearTimeout(timer);
		}
	}, [isOpen]);

	// Set of label IDs currently on the conversation
	const activeLabelIds = useMemo(
		() => new Set(conversationLabels.map((l) => l.id)),
		[conversationLabels],
	);

	// Filter labels by search
	const filteredLabels = useMemo(() => {
		if (!search.trim()) return workspaceLabels;
		const lower = search.toLowerCase();
		return workspaceLabels.filter((l) => l.name.toLowerCase().includes(lower));
	}, [workspaceLabels, search]);

	// Whether the search text matches an existing label exactly (case-insensitive)
	const exactMatchExists = useMemo(() => {
		if (!search.trim()) return true;
		return workspaceLabels.some(
			(l) => l.name.toLowerCase() === search.trim().toLowerCase(),
		);
	}, [workspaceLabels, search]);

	// Toggle a label on/off for the conversation
	const handleToggleLabel = useCallback(
		async (labelId: string, isActive: boolean) => {
			setIsToggling(labelId);
			try {
				const response = await fetch(
					`/api/conversations/${conversationId}/labels`,
					{
						method: isActive ? "DELETE" : "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({ labelId }),
					},
				);

				if (!response.ok) {
					throw new Error(`toggle_failed_${response.status}`);
				}

				// Update local state
				if (isActive) {
					setConversationLabels((prev) => prev.filter((l) => l.id !== labelId));
				} else {
					const label = workspaceLabels.find((l) => l.id === labelId);
					if (label) {
						setConversationLabels((prev) => [...prev, label]);
					}
				}

				onLabelsChange?.();
			} catch (error) {
				console.error("Toggle label error:", error);
			} finally {
				setIsToggling(null);
			}
		},
		[conversationId, workspaceLabels, onLabelsChange],
	);

	// Create a new label and add it to the conversation
	const handleCreateLabel = useCallback(async () => {
		const name = search.trim();
		if (!name || isCreating || exactMatchExists) return;

		setIsCreating(true);
		try {
			const response = await fetch("/api/labels", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ name }),
			});

			if (!response.ok) {
				throw new Error(`create_failed_${response.status}`);
			}

			const payload = (await response.json()) as {
				label?: ConversationLabel;
			};
			const newLabel = payload.label;
			if (!newLabel) return;

			// Add the new label to the conversation
			const linkResponse = await fetch(
				`/api/conversations/${conversationId}/labels`,
				{
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ labelId: newLabel.id }),
				},
			);

			if (!linkResponse.ok) {
				throw new Error(`link_failed_${linkResponse.status}`);
			}

			// An older fetch still in flight (popover open, conversation switch)
			// read the lists before this label existed: drop its result so it
			// cannot remove the label again.
			fetchSequenceRef.current += 1;
			setIsLoading(false);
			setWorkspaceLabels((prev) => mergeLabelsById(prev, [newLabel]));
			setConversationLabels((prev) => mergeLabelsById(prev, [newLabel]));
			setSearch("");
			onLabelsChange?.();
		} catch (error) {
			console.error("Create label error:", error);
		} finally {
			setIsCreating(false);
		}
	}, [
		search,
		isCreating,
		exactMatchExists,
		conversationId,
		onLabelsChange,
		setWorkspaceLabels,
	]);

	return (
		<div className="flex items-center gap-2">
			{/* Show active labels */}
			{conversationLabels.map((label) => (
				<LabelBadge key={label.id} label={label} size="sm" />
			))}

			{/* Label picker popover */}
			<Popover open={isOpen} onOpenChange={setIsOpen}>
				<PopoverTrigger asChild>
					<Button
						variant="outline"
						size="sm"
						className="gap-1.5 text-xs h-6 px-2"
					>
						<TagIcon className="size-3" />
						{t("label")}
					</Button>
				</PopoverTrigger>
				<PopoverContent className="w-64 p-0" align="start">
					<div className="space-y-0">
						{/* Search */}
						<div className="border-b border-border p-2">
							<div className="flex items-center gap-2 rounded-md border border-border bg-background px-2 py-1">
								<SearchIcon className="size-3.5 text-muted-foreground" />
								<input
									ref={searchInputRef}
									type="text"
									value={search}
									onChange={(e) => setSearch(e.target.value)}
									placeholder={t("searchPlaceholder")}
									className="flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
								/>
								{search ? (
									<button
										type="button"
										onClick={() => setSearch("")}
										className="text-muted-foreground hover:text-foreground"
									>
										<XIcon className="size-3" />
									</button>
								) : null}
							</div>
						</div>

						{/* Label list */}
						<ScrollArea className="max-h-60">
							<div className="p-1">
								{isLoading ? (
									<div className="px-2 py-3 text-xs text-muted-foreground">
										{t("loading")}
									</div>
								) : filteredLabels.length === 0 && !search.trim() ? (
									<div className="px-2 py-3 text-xs text-muted-foreground">
										{t("empty")}
									</div>
								) : (
									filteredLabels.map((label) => {
										const isActive = activeLabelIds.has(label.id);
										const isBusy = isToggling === label.id;

										return (
											<button
												key={label.id}
												type="button"
												className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent ${
													isActive ? "bg-accent/50" : ""
												}`}
												disabled={isBusy}
												onClick={() =>
													void handleToggleLabel(label.id, isActive)
												}
											>
												<span
													className="size-3 shrink-0 rounded-full border"
													style={{
														backgroundColor: isActive
															? label.color
															: "transparent",
														borderColor: label.color,
													}}
												>
													{isActive ? (
														<CheckIcon
															className="size-3 text-white"
															style={{ color: "white" }}
														/>
													) : null}
												</span>
												<span className="truncate">{label.name}</span>
											</button>
										);
									})
								)}
							</div>
						</ScrollArea>

						{/* Create new label option */}
						{search.trim() && !exactMatchExists ? (
							<div className="border-t border-border p-1">
								<button
									type="button"
									className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent text-muted-foreground hover:text-foreground"
									disabled={isCreating}
									onClick={() => void handleCreateLabel()}
								>
									<PlusIcon className="size-3.5" />
									{t("create", { name: search.trim() })}
								</button>
							</div>
						) : null}
					</div>
				</PopoverContent>
			</Popover>
		</div>
	);
};
