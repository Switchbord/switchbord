"use client";

import type { ConversationLabel } from "@repo/database";
import { EmptyState } from "@repo/design-system/components/empty-state";
import {
	Avatar,
	AvatarFallback,
} from "@repo/design-system/components/ui/avatar";
import { Badge } from "@repo/design-system/components/ui/badge";
import { Kbd } from "@repo/design-system/components/ui/kbd";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@repo/design-system/components/ui/popover";
import { ScrollArea } from "@repo/design-system/components/ui/scroll-area";
import {
	SidebarContent,
	SidebarGroup,
	SidebarGroupContent,
} from "@repo/design-system/components/ui/sidebar";
import { cn } from "@repo/design-system/lib/utils";
import type { Conversation, Message } from "@repo/domain";
import {
	ArchiveIcon,
	CheckCheck,
	CheckIcon,
	CircleArrowUpIcon,
	Clock,
	ContactRoundIcon,
	Inbox,
	MessageSquare,
	MessageSquareIcon,
	PanelLeftIcon,
	SearchIcon,
	TagIcon,
	User,
	UsersRoundIcon,
} from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { Virtuoso, type VirtuosoHandle } from "react-virtuoso";
import type { CachedOperatorInfo } from "@/lib/inbox-cache";
import { sanitizeOperatorInfo } from "@/lib/inbox-cache";
import {
	isLatestMessageGbAgentAutoOutbound,
	sortConversationsByInboxPriority,
} from "./inbox/conversation-actions-menu";
import { useOperatorCache } from "./inbox/operator-cache-context";
import { ConversationListRow } from "./inbox-conversation-list-row";
import { MessageSearch, type SearchHitSelection } from "./message-search";

// ── Types ──────────────────────────────────────────────────────────────────

type SectionId = "all" | "open" | "mine" | "awaiting" | "resolved" | "archived";

type Section = {
	id: SectionId;
	url: string;
	icon: typeof MessageSquare;
	isActive?: boolean;
};

type OperatorInfo = Omit<CachedOperatorInfo, "cachedAt">;

const sectionLabelKeys: Record<SectionId, string> = {
	all: "sections.all",
	open: "sections.open",
	mine: "sections.mine",
	awaiting: "sections.awaiting",
	resolved: "sections.resolved",
	archived: "sections.archived",
};

const sections: Section[] = [
	{ id: "all", url: "#all", icon: MessageSquare, isActive: true },
	{ id: "open", url: "#open", icon: Inbox },
	{ id: "mine", url: "#mine", icon: User },
	{ id: "awaiting", url: "#awaiting", icon: Clock },
	{ id: "resolved", url: "#resolved", icon: CheckCheck },
	{ id: "archived", url: "#archive", icon: ArchiveIcon },
];

const PREVIEW_MAX_LENGTH = 20;

export const truncateConversationPreview = (value: string) => {
	const normalized = value.trim().replace(/\s+/g, " ");
	if (normalized.length <= PREVIEW_MAX_LENGTH) {
		return normalized;
	}
	return `${normalized.slice(0, PREVIEW_MAX_LENGTH).trimEnd()}…`;
};

const mediaPreviewLabel = (media: Message["media"]) => {
	if (!media) return "";
	const filename = media.filename?.trim();
	const caption = media.caption?.trim();
	if (caption) return caption;
	const label =
		media.type === "image"
			? "Image"
			: media.type === "video"
				? "Video"
				: media.type === "audio"
					? "Audio message"
					: media.type === "document"
						? "Document"
						: "Media";
	return filename && media.type !== "audio" ? `${label} · ${filename}` : label;
};

export const getLatestConversationMessage = (
	conversation: Conversation,
): Message | undefined =>
	conversation.messages.reduce<Message | undefined>((latest, message) => {
		if (!latest) return message;
		const latestTime = new Date(latest.createdAt).getTime();
		const messageTime = new Date(message.createdAt).getTime();
		if (Number.isNaN(messageTime)) return latest;
		if (Number.isNaN(latestTime) || messageTime > latestTime) return message;
		return latest;
	}, undefined);

export const resolveConversationPreview = (conversation: Conversation) => {
	const lastMsg = getLatestConversationMessage(conversation);
	const rawPreview =
		lastMsg?.body?.trim() ||
		mediaPreviewLabel(lastMsg?.media) ||
		conversation.subject?.trim() ||
		"No message preview";
	return {
		direction: lastMsg?.direction ?? null,
		text: truncateConversationPreview(rawPreview),
	};
};

// ── Helpers ────────────────────────────────────────────────────────────────

const filterConversations = (
	conversations: Conversation[],
	sectionId: string,
	currentOperatorId?: string,
): Conversation[] => {
	const isArchiveSection = sectionId === "archived";

	// Archive section shows only archived; all other sections exclude archived
	const visible = conversations.filter((c) =>
		isArchiveSection ? c.archivedAt != null : c.archivedAt == null,
	);

	const filtered = (() => {
		switch (sectionId) {
			case "open":
				return visible.filter((c) => c.status === "open");
			case "mine":
				return currentOperatorId
					? visible.filter(
							(c) =>
								c.assignees?.some(
									(operator) => operator.id === currentOperatorId,
								) || c.assignee?.id === currentOperatorId,
						)
					: visible.filter((c) => c.assignmentStatus === "assigned");
			case "awaiting":
				return visible.filter((c) => c.serviceWindowState === "open");
			case "resolved":
				return visible.filter((c) => c.status === "resolved");
			case "archived":
				return visible;
			default:
				return visible;
		}
	})();

	return sortConversationsByInboxPriority(filtered);
};

// ── Virtualization helpers (BORD-912) ──────────────────────────────────────

/**
 * Cap for the number of rows rendered before the client-side Virtuoso list
 * takes over (SSR/hydration) and for Virtuoso's `initialItemCount` so jsdom
 * and server renders still produce visible rows.
 */
export const CONVERSATION_LIST_INITIAL_RENDER_COUNT = 30;

/**
 * How many rows to render eagerly: pre-hydration plain list length and the
 * `initialItemCount` handed to Virtuoso. Clamped to the available items.
 */
export const resolveConversationListInitialItemCount = (
	itemCount: number,
): number =>
	Math.max(0, Math.min(itemCount, CONVERSATION_LIST_INITIAL_RENDER_COUNT));

/**
 * The sidebar list only switches to Virtuoso after hydration (mirrors
 * `shouldRenderVirtualizedThread` in inbox/scroll-helpers.ts) and when there
 * is at least one row — the empty state renders outside the scroller.
 */
export const shouldVirtualizeConversationList = ({
	hydrated,
	itemCount,
}: {
	readonly hydrated: boolean;
	readonly itemCount: number;
}): boolean => hydrated && itemCount > 0;

/**
 * Keep the operator's visible rows stable when new work arrives at list index
 * zero. At the actual top, the normal priority reorder remains immediate.
 */
export const resolveConversationListAnchorChange = ({
	currentIds,
	isAtTop,
	previousIds,
	previousScopeKey,
	scopeKey,
	anchorId,
}: {
	readonly currentIds: readonly string[];
	readonly isAtTop: boolean;
	readonly previousIds: readonly string[];
	readonly previousScopeKey: string;
	readonly scopeKey: string;
	readonly anchorId: string | null;
}) => {
	if (
		isAtTop ||
		anchorId === null ||
		previousScopeKey !== scopeKey ||
		previousIds.length === 0
	) {
		return { anchorIndex: -1, hasNewItemsAbove: false, shouldPreserve: false };
	}

	const previousAnchorIndex = previousIds.indexOf(anchorId);
	const anchorIndex = currentIds.indexOf(anchorId);
	if (previousAnchorIndex < 0 || anchorIndex < 0) {
		return { anchorIndex, hasNewItemsAbove: false, shouldPreserve: false };
	}

	const previousPrefix = previousIds.slice(0, previousAnchorIndex);
	const currentPrefix = currentIds.slice(0, anchorIndex);
	const prefixChanged =
		previousPrefix.length !== currentPrefix.length ||
		previousPrefix.some((id, index) => id !== currentPrefix[index]);
	// A newly arriving conversation or one promoted from below the anchor
	// deserves the return-to-newest affordance. Pure removals above still keep
	// the viewport anchored but do not claim that newer work is waiting above.
	const hasNewItemsAbove = currentPrefix.some(
		(id) => !previousPrefix.includes(id),
	);

	return {
		anchorIndex,
		hasNewItemsAbove,
		shouldPreserve: prefixChanged,
	};
};

export type ConversationListViewportAnchor = {
	readonly id: string;
	readonly offset: number;
};

/**
 * Read the first row intersecting the actual viewport. This deliberately uses
 * DOM geometry rather than Virtuoso's rendered range: overscan means the
 * rendered range can remain unchanged while an operator scrolls through it.
 */
export const getConversationListViewportAnchor = (
	scroller: HTMLElement,
): ConversationListViewportAnchor | null => {
	const viewport = scroller.getBoundingClientRect();
	const row = Array.from(
		scroller.querySelectorAll<HTMLElement>("[data-conversation-id]"),
	).find((candidate) => {
		const bounds = candidate.getBoundingClientRect();
		return bounds.bottom > viewport.top && bounds.top < viewport.bottom;
	});
	const id = row?.dataset.conversationId;
	if (!id || !row) return null;
	return {
		id,
		offset: row.getBoundingClientRect().top - viewport.top,
	};
};

/** Keep the anchor live for every native scroll event, not just range changes. */
export const observeConversationListViewportAnchor = (
	scroller: HTMLElement,
	onAnchor: (anchor: ConversationListViewportAnchor | null) => void,
) => {
	const capture = () => onAnchor(getConversationListViewportAnchor(scroller));
	scroller.addEventListener("scroll", capture, { passive: true });
	capture();
	return () => scroller.removeEventListener("scroll", capture);
};

type ConversationListFooterContext = {
	readonly isLoadingMore: boolean;
};

/** Virtuoso Footer: keeps the legacy "Loading…" pager indicator. */
const ConversationListFooter = ({
	context,
}: {
	context?: ConversationListFooterContext;
}) =>
	context?.isLoadingMore ? (
		<div className="flex justify-center py-3 text-xs text-muted-foreground">
			<span className="animate-pulse">Loading…</span>
		</div>
	) : null;

const LabelFilterMenu = ({
	labels,
	selectedLabelIds,
	onChange,
}: {
	readonly labels: readonly ConversationLabel[];
	readonly selectedLabelIds: readonly string[];
	onChange: (labelIds: readonly string[]) => void;
}) => {
	const t = useTranslations("inbox.sidebar.labelFilter");
	const [isOpen, setIsOpen] = useState(false);
	const [search, setSearch] = useState("");
	const searchInputRef = useRef<HTMLInputElement>(null);

	useEffect(() => {
		if (!isOpen) return;
		const handle = window.setTimeout(() => searchInputRef.current?.focus(), 50);
		return () => window.clearTimeout(handle);
	}, [isOpen]);

	const filteredLabels = useMemo(() => {
		// Only operator-defined labels are selectable as filters. System labels
		// (CTWA attribution, campaign tag_conversation actions) are kept out of
		// the filter pane — they still render as badges on conversations.
		const userLabels = labels.filter((label) => label.source !== "system");
		const needle = search.trim().toLowerCase();
		if (!needle) return userLabels;
		return userLabels.filter((label) =>
			label.name.toLowerCase().includes(needle),
		);
	}, [labels, search]);

	const selectedSet = new Set(selectedLabelIds);
	const allSelected = selectedLabelIds.length === 0;
	const label = allSelected
		? t("all")
		: t("selected", { count: selectedLabelIds.length });

	const selectAll = () => onChange([]);
	const toggleLabel = (labelId: string) => {
		const next = new Set(selectedLabelIds);
		if (next.has(labelId)) {
			next.delete(labelId);
		} else {
			next.add(labelId);
		}
		onChange([...next]);
	};

	return (
		<Popover open={isOpen} onOpenChange={setIsOpen}>
			<PopoverTrigger asChild>
				<button
					type="button"
					className={cn(
						"inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] transition-colors",
						allSelected
							? "border-sidebar-border text-sidebar-foreground/60 hover:text-sidebar-foreground"
							: "border-emerald-500/30 bg-emerald-50 text-emerald-700",
					)}
				>
					<TagIcon className="size-3" />
					{t("trigger", { label })}
				</button>
			</PopoverTrigger>
			<PopoverContent className="w-72 p-0" align="start" sideOffset={8}>
				<div className="border-b border-border p-2">
					<div className="flex h-9 items-center gap-2 rounded-md border border-border bg-background px-2">
						<SearchIcon className="size-3.5 text-muted-foreground" />
						<input
							ref={searchInputRef}
							type="text"
							value={search}
							onChange={(event) => setSearch(event.target.value)}
							placeholder={t("searchPlaceholder")}
							className="flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
						/>
					</div>
				</div>
				<div className="p-1">
					<button
						type="button"
						className={cn(
							"relative flex min-h-10 w-full items-center gap-2 rounded-md px-2 py-2 text-left text-xs transition-colors hover:bg-accent",
							allSelected &&
								"bg-emerald-50 text-emerald-900 before:absolute before:left-0 before:top-1.5 before:bottom-1.5 before:w-[3px] before:rounded-r before:bg-emerald-500 hover:bg-emerald-50 dark:bg-emerald-500/10 dark:text-emerald-100",
						)}
						onClick={selectAll}
					>
						<span className="font-medium">{t("all")}</span>
						{allSelected ? (
							<CheckIcon className="ml-auto size-3.5 text-emerald-600" />
						) : null}
					</button>
				</div>
				<div className="border-t border-border" />
				<ScrollArea
					className={filteredLabels.length > 12 ? "h-80" : "max-h-80"}
				>
					<div className="p-1">
						{filteredLabels.length === 0 ? (
							<div className="px-2 py-3 text-xs text-muted-foreground">
								{t("none")}
							</div>
						) : (
							filteredLabels.map((item) => {
								const selected = selectedSet.has(item.id);
								return (
									<button
										key={item.id}
										type="button"
										className={cn(
											"relative flex min-h-9 w-full items-center gap-2 rounded-md px-2 py-2 text-left text-xs transition-colors hover:bg-accent",
											selected &&
												"bg-emerald-50 text-emerald-900 before:absolute before:left-0 before:top-1.5 before:bottom-1.5 before:w-[3px] before:rounded-r before:bg-emerald-500 hover:bg-emerald-50 dark:bg-emerald-500/10 dark:text-emerald-100",
										)}
										onClick={() => toggleLabel(item.id)}
									>
										<span
											className="size-2 rounded-full border border-border"
											style={{ backgroundColor: item.color }}
										/>
										<span className="min-w-0 flex-1 truncate font-medium">
											{item.name}
										</span>
										{selected ? (
											<CheckIcon className="size-3.5 shrink-0 text-emerald-600" />
										) : null}
									</button>
								);
							})
						)}
					</div>
				</ScrollArea>
			</PopoverContent>
		</Popover>
	);
};

const AssigneeFilterMenu = ({
	selectedAssigneeIds,
	currentOperatorId,
	workspaceId,
	onChange,
}: {
	readonly selectedAssigneeIds: readonly string[];
	readonly currentOperatorId?: string;
	readonly workspaceId?: string | null;
	onChange: (assigneeIds: readonly string[]) => void;
}) => {
	const t = useTranslations("inbox.sidebar.assigneeFilter");
	const operatorCache = useOperatorCache({
		workspaceId: workspaceId ?? null,
		cacheOwnerId: currentOperatorId ?? null,
	});
	const [operators, setOperators] = useState<OperatorInfo[]>([]);
	const [authoritativeOperatorIds, setAuthoritativeOperatorIds] = useState<
		ReadonlySet<string>
	>(() => new Set());
	const [isOpen, setIsOpen] = useState(false);
	const [isRefreshingOperators, setIsRefreshingOperators] = useState(false);
	const [search, setSearch] = useState("");
	const searchInputRef = useRef<HTMLInputElement>(null);

	useEffect(() => {
		if (!isOpen) return;
		let cancelled = false;

		const fetchOperators = async () => {
			setIsRefreshingOperators(true);
			setAuthoritativeOperatorIds(new Set());
			try {
				const cached = await operatorCache
					?.readCachedOperators()
					.catch(() => []);
				if (!cancelled) {
					setOperators(cached ?? []);
				}

				const response = await fetch("/api/workspaces/operators", {
					cache: "no-store",
				});
				if (response.status === 401 || response.status === 403) {
					await operatorCache.clearCachedOperators();
					if (!cancelled) {
						setOperators([]);
						setAuthoritativeOperatorIds(new Set());
					}
					return;
				}
				if (!response.ok) throw new Error(`fetch_failed_${response.status}`);
				const payload = (await response.json()) as {
					operators?: OperatorInfo[];
				};
				const nextOperators = (payload.operators ?? []).map((operator) =>
					sanitizeOperatorInfo(operator),
				);
				if (!cancelled) {
					setOperators(nextOperators);
					setAuthoritativeOperatorIds(
						new Set(nextOperators.map((operator) => operator.id)),
					);
				}
				await operatorCache.replaceCachedOperators(nextOperators);
			} catch {
				// Preserve historical operators while the background refresh retries.
			} finally {
				if (!cancelled) {
					setIsRefreshingOperators(false);
				}
			}
		};

		void fetchOperators();
		return () => {
			cancelled = true;
		};
	}, [isOpen, operatorCache]);

	useEffect(() => {
		if (!isOpen) return;
		const handle = window.setTimeout(() => searchInputRef.current?.focus(), 50);
		return () => window.clearTimeout(handle);
	}, [isOpen]);

	const filteredOperators = useMemo(() => {
		const needle = search.trim().toLowerCase();
		if (!needle) return operators;
		return operators.filter(
			(operator) =>
				operator.name.toLowerCase().includes(needle) ||
				operator.email.toLowerCase().includes(needle),
		);
	}, [operators, search]);

	const selectedSet = new Set(selectedAssigneeIds);
	const canFilterByOperators = authoritativeOperatorIds.size > 0;
	const allSelected =
		selectedAssigneeIds.length === 0 ||
		(operators.length > 0 &&
			operators.every((operator) => selectedSet.has(operator.id)));
	const mineSelected =
		Boolean(currentOperatorId) &&
		selectedAssigneeIds.length === 1 &&
		selectedAssigneeIds[0] === currentOperatorId;
	const label = allSelected
		? t("all")
		: mineSelected
			? t("mine")
			: t("selected", { count: selectedAssigneeIds.length });

	const selectAll = () => onChange([]);
	const selectMine = () => {
		if (currentOperatorId) onChange([currentOperatorId]);
	};
	const toggleOperator = (operatorId: string) => {
		if (!authoritativeOperatorIds.has(operatorId)) return;
		const authoritativeOperatorList = operators.filter((operator) =>
			authoritativeOperatorIds.has(operator.id),
		);
		const base = allSelected
			? new Set(authoritativeOperatorList.map((operator) => operator.id))
			: new Set(
					selectedAssigneeIds.filter((id) => authoritativeOperatorIds.has(id)),
				);
		if (base.has(operatorId)) {
			base.delete(operatorId);
		} else {
			base.add(operatorId);
		}
		const next = [...base];
		onChange(
			next.length === authoritativeOperatorList.length || next.length === 0
				? []
				: next,
		);
	};

	return (
		<Popover open={isOpen} onOpenChange={setIsOpen}>
			<PopoverTrigger asChild>
				<button
					type="button"
					className={cn(
						"inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] transition-colors",
						allSelected
							? "border-sidebar-border text-sidebar-foreground/60 hover:text-sidebar-foreground"
							: "border-emerald-500/30 bg-emerald-50 text-emerald-700",
					)}
				>
					<ContactRoundIcon className="size-3" />
					{label}
				</button>
			</PopoverTrigger>
			<PopoverContent className="w-80 p-0" align="start" sideOffset={8}>
				<div className="border-b border-border p-2">
					<div className="flex h-9 items-center gap-2 rounded-md border border-border bg-background px-2">
						<SearchIcon className="size-3.5 text-muted-foreground" />
						<input
							ref={searchInputRef}
							type="text"
							value={search}
							onChange={(event) => setSearch(event.target.value)}
							placeholder={t("searchPlaceholder")}
							className="flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
						/>
					</div>
				</div>
				<div className="p-1">
					<button
						type="button"
						className={cn(
							"relative flex min-h-10 w-full items-center gap-2 rounded-md px-2 py-2 text-left text-xs transition-colors hover:bg-accent",
							allSelected &&
								"bg-emerald-50 text-emerald-900 before:absolute before:left-0 before:top-1.5 before:bottom-1.5 before:w-[3px] before:rounded-r before:bg-emerald-500 hover:bg-emerald-50 dark:bg-emerald-500/10 dark:text-emerald-100",
						)}
						onClick={selectAll}
					>
						<span className="font-medium">{t("all")}</span>
						{allSelected ? (
							<CheckIcon className="ml-auto size-3.5 text-emerald-600" />
						) : null}
					</button>
					<button
						type="button"
						className={cn(
							"relative flex min-h-10 w-full items-center gap-2 rounded-md px-2 py-2 text-left text-xs transition-colors hover:bg-accent",
							mineSelected &&
								"bg-emerald-50 text-emerald-900 before:absolute before:left-0 before:top-1.5 before:bottom-1.5 before:w-[3px] before:rounded-r before:bg-emerald-500 hover:bg-emerald-50 dark:bg-emerald-500/10 dark:text-emerald-100",
						)}
						disabled={!currentOperatorId}
						onClick={selectMine}
					>
						<span className="font-medium">{t("mine")}</span>
						{mineSelected ? (
							<CheckIcon className="ml-auto size-3.5 text-emerald-600" />
						) : null}
					</button>
				</div>
				<div className="border-t border-border" />
				<ScrollArea
					className={
						filteredOperators.length > 15 ? "h-[33rem]" : "max-h-[33rem]"
					}
				>
					<div className="p-1">
						{filteredOperators.length === 0 && isRefreshingOperators ? (
							<div className="px-2 py-3 text-xs text-muted-foreground">
								{t("loading")}
							</div>
						) : filteredOperators.length === 0 ? (
							<div className="px-2 py-3 text-xs text-muted-foreground">
								{t("none")}
							</div>
						) : (
							filteredOperators.map((operator) => {
								const isAuthoritative = authoritativeOperatorIds.has(
									operator.id,
								);
								const isSelected =
									isAuthoritative &&
									(allSelected || selectedSet.has(operator.id));
								return (
									<button
										key={operator.id}
										type="button"
										className={cn(
											"relative flex min-h-10 w-full items-center gap-2 rounded-md px-2 py-2 text-left text-xs transition-colors hover:bg-accent",
											isSelected &&
												"bg-emerald-50 text-emerald-900 before:absolute before:left-0 before:top-1.5 before:bottom-1.5 before:w-[3px] before:rounded-r before:bg-emerald-500 hover:bg-emerald-50 dark:bg-emerald-500/10 dark:text-emerald-100",
										)}
										disabled={!canFilterByOperators || !isAuthoritative}
										onClick={() => toggleOperator(operator.id)}
									>
										<Avatar className="size-6">
											<AvatarFallback className="text-[0.6rem]">
												{operator.name.slice(0, 2).toUpperCase()}
											</AvatarFallback>
										</Avatar>
										<span className="min-w-0 flex-1 truncate font-medium">
											{operator.name}
										</span>
										{isSelected ? (
											<CheckIcon className="size-3.5 shrink-0 text-emerald-600" />
										) : (
											<Badge
												variant="secondary"
												className="h-4 px-1.5 py-0 text-[0.6rem]"
											>
												{operator.openConversationCount}
											</Badge>
										)}
									</button>
								);
							})
						)}
					</div>
				</ScrollArea>
				{isRefreshingOperators && filteredOperators.length > 0 ? (
					<div className="flex items-center justify-center gap-1 border-t border-border px-2 py-1.5 text-[10px] text-muted-foreground">
						<span className="size-1 rounded-full bg-current animate-bounce [animation-delay:-0.2s]" />
						<span className="size-1 rounded-full bg-current animate-bounce [animation-delay:-0.1s]" />
						<span className="size-1 rounded-full bg-current animate-bounce" />
						<span className="sr-only">{t("refreshing")}</span>
					</div>
				) : null}
			</PopoverContent>
		</Popover>
	);
};

// ── Inner dual-panel sidebar (uses useSidebar from parent provider) ────────

interface InnerSidebarProps {
	conversations: Conversation[];
	selectedId: string | null;
	onSelect: (id: string) => void;
	unreadOnly: boolean;
	onUnreadToggle: (v: boolean) => void;
	unrespondedOnly: boolean;
	onUnrespondedToggle: (v: boolean) => void;
	groupsOnly: boolean;
	onGroupsToggle: (v: boolean) => void;
	activeSection: string;
	onSectionChange: (id: string) => void;
	searchInputRef?: React.RefObject<HTMLInputElement | null>;
	onSearchSelectConversation?: (id: string) => void;
	onSearchSelectHit?: (selection: SearchHitSelection) => void;
	conversationLabelsMap?: Record<string, ConversationLabel[]>;
	workspaceLabels: readonly ConversationLabel[];
	selectedLabelIds: readonly string[];
	onLabelFilterChange: (labelIds: readonly string[]) => void;
	currentOperatorId?: string;
	workspaceId?: string | null;
	selectedCampaignIds: readonly string[];
	// v0.18.50: per-tag campaign pills removed from the sidebar; the campaign filter still
	// applies when set via saved views or the API, but there is no in-sidebar toggle anymore.
	onAssignedToMeToggle: (value: boolean) => void;
	assignedToMeOnly: boolean;
	selectedAssigneeIds: readonly string[];
	onAssigneeFilterChange: (assigneeIds: readonly string[]) => void;
	onClearFilters: () => void;
	open: boolean;
	toggleSidebar: () => void;
	onLoadMore?: () => void;
	isLoadingMore?: boolean;
	// BORD-740: ids of conversations that currently hold a staged GB-Agent draft
	// (belt-and-suspenders "draft with me" / connector draft-run outcome). Rows
	// in this set are tinted ORANGE. Defaults to an empty set (no tint).
	pendingDraftConversationIds?: ReadonlySet<string>;
}

const InnerSidebar = ({
	conversations,
	selectedId,
	onSelect,
	unreadOnly,
	onUnreadToggle,
	unrespondedOnly,
	onUnrespondedToggle,
	groupsOnly,
	onGroupsToggle,
	activeSection,
	onSectionChange,
	searchInputRef,
	onSearchSelectConversation,
	onSearchSelectHit,
	conversationLabelsMap,
	workspaceLabels,
	selectedLabelIds,
	onLabelFilterChange,
	currentOperatorId,
	workspaceId,
	selectedCampaignIds,
	onAssignedToMeToggle,
	assignedToMeOnly,
	selectedAssigneeIds,
	onAssigneeFilterChange,
	onClearFilters,
	open,
	toggleSidebar,
	onLoadMore = undefined,
	isLoadingMore = false,
	pendingDraftConversationIds,
}: InnerSidebarProps) => {
	const t = useTranslations("inbox.sidebar");
	const locale = useLocale();
	// BORD-522: stable translator-bound closures so memoized list rows
	// don't see new prop identities on every parent render.
	const mutedLabel = t("muted");
	const mutedIndefinitelyLabel = t("mutedIndefinitely");
	const robotPausedLabel = t("robotPaused");
	const robotPausedIndefinitelyLabel = t("robotPausedIndefinitely");
	const inboundBlockedLabel = t("inboundBlocked");
	const metaAdLabel = t("metaAdLabel");
	const gbAgentDraftNeedsHumanLabel = t("gbAgentDraftNeedsHuman");
	const gbAgentDraftReadyLabel = t("gbAgentDraftReady");
	const assignedToLabel = useCallback(
		({ name }: { name: string }) => t("assignedTo", { name }),
		[t],
	);
	const unreadCountLabel = useCallback(
		({ count }: { count: string }) => t("unreadCount", { count }),
		[t],
	);
	const showMoreLabelsLabel = useCallback(
		({ count }: { count: string }) => t("showMoreLabels", { count }),
		[t],
	);
	const groupParticipantCountLabel = useCallback(
		({ count }: { count: number }) => t("groupParticipantCount", { count }),
		[t],
	);
	const [query, _setQuery] = useState("");

	// BORD-912: defer Virtuoso to after hydration — SSR/first client render
	// paints a plain (capped) list so markup matches, then the virtualized
	// scroller takes over. Mirrors the thread pane's `mounted` gate.
	const [hydrated, setHydrated] = useState(false);
	useEffect(() => setHydrated(true), []);
	const listVirtuosoRef = useRef<VirtuosoHandle | null>(null);
	const listScrollerRef = useRef<HTMLElement | null>(null);
	const stopObservingListScrollerRef = useRef<(() => void) | null>(null);
	const [isConversationListAtTop, setIsConversationListAtTop] = useState(true);
	const [hasNewConversationsAbove, setHasNewConversationsAbove] =
		useState(false);
	const anchorRef = useRef<{
		readonly id: string;
		readonly offset: number;
	} | null>(null);
	const previousListRef = useRef<{
		readonly ids: readonly string[];
		readonly scopeKey: string;
	} | null>(null);
	const captureConversationListAnchor = useCallback(() => {
		const scroller = listScrollerRef.current;
		if (!scroller || scroller.scrollTop <= 0) return;
		anchorRef.current = getConversationListViewportAnchor(scroller);
	}, []);
	// Keep this ref callback stable. React invokes a changed callback during DOM
	// commit before layout effects; a per-render callback would overwrite the
	// old scroll anchor with the newly reordered DOM before it can be restored.
	const handleListScrollerRef = useCallback(
		(element: HTMLElement | Window | null) => {
			stopObservingListScrollerRef.current?.();
			listScrollerRef.current = element instanceof HTMLElement ? element : null;
			if (!(element instanceof HTMLElement)) {
				stopObservingListScrollerRef.current = null;
				return;
			}
			stopObservingListScrollerRef.current =
				observeConversationListViewportAnchor(element, (anchor) => {
					anchorRef.current = anchor;
				});
			captureConversationListAnchor();
		},
		[captureConversationListAnchor],
	);

	const sectionConversations = useMemo(
		() => filterConversations(conversations, activeSection, currentOperatorId),
		[activeSection, conversations, currentOperatorId],
	);
	const hasActiveFilters =
		unreadOnly ||
		unrespondedOnly ||
		groupsOnly ||
		assignedToMeOnly ||
		selectedAssigneeIds.length > 0 ||
		selectedLabelIds.length > 0 ||
		selectedCampaignIds.length > 0 ||
		activeSection !== "all";
	const selectedLabelSet = useMemo(
		() => new Set(selectedLabelIds),
		[selectedLabelIds],
	);
	const filtered = useMemo(() => {
		const activeAssigneeIds = selectedAssigneeIds.length
			? selectedAssigneeIds
			: assignedToMeOnly && currentOperatorId
				? [currentOperatorId]
				: [];
		return sectionConversations.filter((c) => {
			if (
				unreadOnly &&
				(c.unreadCount === 0 || isLatestMessageGbAgentAutoOutbound(c))
			) {
				return false;
			}
			if (unrespondedOnly) {
				const lastMsg = getLatestConversationMessage(c);
				if (lastMsg?.direction !== "inbound") return false;
			}
			if (groupsOnly && !c.isGroup) return false;
			if (selectedLabelSet.size > 0) {
				const labelIds = new Set([
					...(conversationLabelsMap?.[c.id]?.map((label) => label.id) ?? []),
					...c.tags.map((tag) => tag.id),
				]);
				if (
					!Array.from(selectedLabelSet).every((labelId) =>
						labelIds.has(labelId),
					)
				) {
					return false;
				}
			}
			if (activeAssigneeIds.length > 0) {
				const assigned =
					c.assignees?.some((operator) =>
						activeAssigneeIds.includes(operator.id),
					) ||
					(c.assignee?.id ? activeAssigneeIds.includes(c.assignee.id) : false);
				if (!assigned) return false;
			}
			if (
				selectedCampaignIds.length > 0 &&
				(!c.campaign || !selectedCampaignIds.includes(c.campaign.id))
			) {
				return false;
			}
			if (!query) return true;
			const target = [
				c.contact.name,
				c.subject,
				c.queue,
				c.contact.phoneNumber,
				c.group?.name,
				c.group?.id,
			]
				.join(" ")
				.toLowerCase();
			return target.includes(query.toLowerCase());
		});
	}, [
		assignedToMeOnly,
		conversationLabelsMap,
		currentOperatorId,
		groupsOnly,
		query,
		sectionConversations,
		selectedAssigneeIds,
		selectedCampaignIds,
		selectedLabelSet,
		unreadOnly,
		unrespondedOnly,
	]);

	const listScopeKey = useMemo(
		() =>
			JSON.stringify({
				activeSection,
				assignedToMeOnly,
				groupsOnly,
				query,
				selectedAssigneeIds,
				selectedCampaignIds,
				selectedLabelIds,
				unreadOnly,
				unrespondedOnly,
			}),
		[
			activeSection,
			assignedToMeOnly,
			groupsOnly,
			query,
			selectedAssigneeIds,
			selectedCampaignIds,
			selectedLabelIds,
			unreadOnly,
			unrespondedOnly,
		],
	);
	const filteredIds = useMemo(
		() => filtered.map((conversation) => conversation.id),
		[filtered],
	);
	const isVirtualized = shouldVirtualizeConversationList({
		hydrated,
		itemCount: filtered.length,
	});
	const initialItemCount = resolveConversationListInitialItemCount(
		filtered.length,
	);
	useEffect(() => () => stopObservingListScrollerRef.current?.(), []);
	useLayoutEffect(() => {
		const previous = previousListRef.current;
		const anchor = anchorRef.current;
		const change = resolveConversationListAnchorChange({
			anchorId: anchor?.id ?? null,
			currentIds: filteredIds,
			isAtTop: isConversationListAtTop,
			previousIds: previous?.ids ?? [],
			previousScopeKey: previous?.scopeKey ?? listScopeKey,
			scopeKey: listScopeKey,
		});

		if (change.shouldPreserve && anchor) {
			listVirtuosoRef.current?.scrollToIndex({
				index: change.anchorIndex,
				align: "start",
				behavior: "auto",
			});
			// scrollToIndex aligns the anchor to the viewport top. Restore the
			// captured pixel offset on the next frame so the exact visible row
			// position remains unchanged, including partially visible rows.
			requestAnimationFrame(() => {
				if (anchorRef.current?.id !== anchor.id) return;
				listScrollerRef.current?.scrollBy({
					top: -anchor.offset,
					behavior: "auto",
				});
			});
		}
		if (change.hasNewItemsAbove) {
			setHasNewConversationsAbove(true);
		}
		if (previous && previous.scopeKey !== listScopeKey) {
			setHasNewConversationsAbove(false);
			anchorRef.current = null;
		}
		previousListRef.current = { ids: filteredIds, scopeKey: listScopeKey };
	}, [filteredIds, isConversationListAtTop, listScopeKey]);
	const returnConversationListToTop = useCallback(() => {
		setHasNewConversationsAbove(false);
		listVirtuosoRef.current?.scrollToIndex({
			index: 0,
			align: "start",
			behavior: "smooth",
		});
	}, []);
	// Shared row renderer so the pre-hydration plain list and the Virtuoso
	// itemContent produce byte-identical markup (incl. mb-[3px] spacing).
	const renderConversationRow = (conversation: Conversation) => (
		<div
			key={conversation.id}
			data-conversation-id={conversation.id}
			className="mb-[3px] last:mb-0"
		>
			<ConversationListRow
				conversation={conversation}
				isSelected={conversation.id === selectedId}
				hasPendingDraft={
					pendingDraftConversationIds?.has(conversation.id) ?? false
				}
				labels={conversationLabelsMap?.[conversation.id]}
				locale={locale}
				mutedLabel={mutedLabel}
				mutedIndefinitelyLabel={mutedIndefinitelyLabel}
				robotPausedLabel={robotPausedLabel}
				robotPausedIndefinitelyLabel={robotPausedIndefinitelyLabel}
				inboundBlockedLabel={inboundBlockedLabel}
				metaAdLabel={metaAdLabel}
				gbAgentDraftNeedsHumanLabel={gbAgentDraftNeedsHumanLabel}
				gbAgentDraftReadyLabel={gbAgentDraftReadyLabel}
				assignedToLabel={assignedToLabel}
				unreadCountLabel={unreadCountLabel}
				showMoreLabelsLabel={showMoreLabelsLabel}
				groupParticipantCountLabel={groupParticipantCountLabel}
				onSelect={onSelect}
			/>
		</div>
	);

	return (
		<div
			data-slot="inbox-sidebar"
			className={cn(
				"flex h-full shrink-0 flex-row overflow-hidden border-r border-sidebar-border bg-card transition-[width] duration-200 ease-linear",
				open ? "w-[var(--inbox-sidebar-width,340px)]" : "w-12",
			)}
		>
			{/* Left narrow icon-nav */}
			<div className="flex flex-col gap-1 border-r border-sidebar-border/60 bg-card p-2 w-12 shrink-0">
				{sections.map((section) => {
					const Icon = section.icon;
					const isActive = section.id === activeSection;
					const sectionTitle = t(sectionLabelKeys[section.id]);
					return (
						<button
							key={section.id}
							type="button"
							title={sectionTitle}
							onClick={() => onSectionChange(section.id)}
							className={cn(
								"flex items-center justify-center rounded-md p-2 transition-colors",
								isActive
									? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-400"
									: "text-sidebar-foreground/60 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground",
							)}
						>
							<Icon className="size-4 shrink-0" />
							<span className="sr-only">{sectionTitle}</span>
						</button>
					);
				})}

				{/* Toggle button */}
				<div className="mt-auto">
					<button
						type="button"
						onClick={toggleSidebar}
						title={open ? t("collapseSidebar") : t("expandSidebar")}
						className={cn(
							"flex items-center justify-center rounded-md p-2 transition-colors",
							"text-sidebar-foreground/60 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground",
						)}
					>
						<PanelLeftIcon className="size-4 shrink-0" />
						<span className="sr-only">
							{open ? t("collapseSidebar") : t("expandSidebar")}
						</span>
					</button>
				</div>
			</div>

			{/* Right conversation list — visible only when expanded */}
			{open ? (
				<SidebarContent className="flex min-w-0 flex-1 flex-col overflow-hidden !p-0 !gap-0">
					{/* Search — full-text message search */}
					<div className="flex-none p-3 border-b border-sidebar-border/60">
						<div className="flex items-center justify-between gap-2 mb-2">
							<span className="text-sm font-semibold text-sidebar-foreground leading-none">
								{t(
									sectionLabelKeys[activeSection as SectionId] ??
										"titleFallback",
								)}
							</span>
							<div className="flex items-center gap-1">
								<button
									type="button"
									onClick={() => {
										const next = !unreadOnly;
										onUnreadToggle(next);
										if (next && unrespondedOnly) onUnrespondedToggle(false);
									}}
									className={cn(
										"rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors",
										unreadOnly
											? "bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-800"
											: "text-sidebar-foreground/50 hover:text-sidebar-foreground",
									)}
									title={
										unreadOnly ? t("showingUnreadOnly") : t("showUnreadOnly")
									}
								>
									{t("unread")}
								</button>
								<button
									type="button"
									onClick={() => onGroupsToggle(!groupsOnly)}
									className={cn(
										"inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors",
										groupsOnly
											? "bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-800"
											: "text-sidebar-foreground/50 hover:text-sidebar-foreground",
									)}
									title={
										groupsOnly ? t("showingGroupsOnly") : t("showGroupsOnly")
									}
								>
									<UsersRoundIcon className="size-3" />
									{t("groupsOnly")}
								</button>
								<button
									type="button"
									onClick={() => {
										const next = !unrespondedOnly;
										onUnrespondedToggle(next);
										if (next && unreadOnly) onUnreadToggle(false);
									}}
									className={cn(
										"rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors",
										unrespondedOnly
											? "bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-800"
											: "text-sidebar-foreground/50 hover:text-sidebar-foreground",
									)}
									title={
										unrespondedOnly
											? t("showingUnrespondedOnly")
											: t("showUnrespondedOnly")
									}
								>
									{t("unresponded")}
								</button>
							</div>
						</div>
						<div className="mb-2 flex flex-wrap gap-1.5">
							<AssigneeFilterMenu
								selectedAssigneeIds={selectedAssigneeIds}
								currentOperatorId={currentOperatorId}
								workspaceId={workspaceId}
								onChange={(assigneeIds) => {
									onAssignedToMeToggle(false);
									onAssigneeFilterChange(assigneeIds);
								}}
							/>
							<LabelFilterMenu
								labels={workspaceLabels}
								selectedLabelIds={selectedLabelIds}
								onChange={onLabelFilterChange}
							/>
							{/* v0.18.50: per-tag campaign pills removed — only the consolidated Users + Labels popovers remain. The campaign filter state and logic are still wired (saved views and the API can still set selectedCampaignIds) so existing campaign-filtered saved views continue to apply, but the sidebar no longer surfaces a per-campaign toggle. */}
						</div>
						<MessageSearch
							searchInputRef={searchInputRef}
							onSelectSearchHit={(selection) => {
								onSelect(selection.conversationId);
								onSearchSelectConversation?.(selection.conversationId);
								onSearchSelectHit?.(selection);
							}}
						/>
						<p className="mt-1.5 text-[10px] text-sidebar-foreground/40">
							{t.rich("shortcutsHint", {
								kbd: (chunks) => (
									<Kbd className="inline px-0.5 py-0 text-[9px]">{chunks}</Kbd>
								),
							})}
						</p>
					</div>

					{/* Conversation list */}
					<SidebarGroup className="relative flex-1 min-h-0 overflow-hidden !p-0">
						<SidebarGroupContent
							className={cn(
								"h-full bg-card px-[3px] py-[3px]",
								// BORD-912: once Virtuoso owns the scroll, the group content
								// becomes a fixed-height flex host; before hydration the plain
								// list keeps the legacy overflow behavior.
								isVirtualized
									? "flex min-h-0 flex-col overflow-hidden"
									: "overflow-y-auto",
							)}
						>
							{filtered.length === 0 ? (
								<EmptyState
									icon={MessageSquareIcon}
									title={t("empty.title")}
									description={t("empty.description")}
									action={
										hasActiveFilters
											? { label: t("empty.action"), onClick: onClearFilters }
											: undefined
									}
									className="px-6 py-12"
								/>
							) : null}
							{isVirtualized ? (
								<Virtuoso
									ref={listVirtuosoRef}
									style={{ height: "100%" }}
									className="min-h-0 flex-1"
									data={filtered}
									computeItemKey={(_index, conversation) => conversation.id}
									initialItemCount={initialItemCount}
									increaseViewportBy={{ top: 400, bottom: 400 }}
									scrollerRef={handleListScrollerRef}
									atTopStateChange={(atTop) => {
										setIsConversationListAtTop(atTop);
										if (atTop) {
											setHasNewConversationsAbove(false);
											anchorRef.current = null;
										}
									}}
									endReached={() => onLoadMore?.()}
									context={{ isLoadingMore }}
									components={{ Footer: ConversationListFooter }}
									itemContent={(_index, conversation) =>
										renderConversationRow(conversation)
									}
								/>
							) : (
								<>
									{filtered
										.slice(0, initialItemCount)
										.map((conversation) => renderConversationRow(conversation))}
									{isLoadingMore && (
										<div className="flex justify-center py-3 text-xs text-muted-foreground">
											<span className="animate-pulse">Loading…</span>
										</div>
									)}
								</>
							)}
						</SidebarGroupContent>
						{hasNewConversationsAbove ? (
							<button
								type="button"
								onClick={returnConversationListToTop}
								className="absolute top-2 right-3 z-10 inline-flex size-[30px] items-center justify-center rounded-full bg-emerald-500 text-white shadow-lg ring-2 ring-background transition-transform hover:scale-105 focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2"
								aria-label="Return to newest conversations"
								title="Return to newest conversations"
							>
								<CircleArrowUpIcon className="size-5 stroke-[2.75]" />
							</button>
						) : null}
					</SidebarGroup>
				</SidebarContent>
			) : null}
		</div>
	);
};

// ── Public component ───────────────────────────────────────────────────────

export interface InboxSidebarProps {
	conversations: Conversation[];
	selectedId: string | null;
	onSelect: (id: string) => void;
	unreadOnly: boolean;
	onUnreadToggle: (v: boolean) => void;
	unrespondedOnly: boolean;
	onUnrespondedToggle: (v: boolean) => void;
	groupsOnly?: boolean;
	onGroupsToggle?: (v: boolean) => void;
	searchInputRef?: React.RefObject<HTMLInputElement | null>;
	onSearchSelectConversation?: (id: string) => void;
	onSearchSelectHit?: (selection: SearchHitSelection) => void;
	conversationLabelsMap?: Record<string, ConversationLabel[]>;
	workspaceLabels?: readonly ConversationLabel[];
	selectedLabelIds?: readonly string[];
	onLabelFilterChange?: (labelIds: readonly string[]) => void;
	currentOperatorId?: string;
	workspaceId?: string | null;
	selectedCampaignIds?: readonly string[];
	// v0.18.50: per-tag campaign pills removed from the sidebar; the campaign filter still
	// applies when set via saved views or the API, but there is no in-sidebar toggle anymore.
	onAssignedToMeToggle?: (value: boolean) => void;
	assignedToMeOnly?: boolean;
	selectedAssigneeIds?: readonly string[];
	onAssigneeFilterChange?: (assigneeIds: readonly string[]) => void;
	onClearFilters?: () => void;
	onLoadMore?: () => void;
	isLoadingMore?: boolean;
	/** Called when the active section changes to/from "archived" */
	onShowArchivedChange?: (showArchived: boolean) => void;
	// BORD-740: ids of conversations with a staged GB-Agent draft awaiting
	// review; their rows are tinted ORANGE. Optional — omit for no tint.
	pendingDraftConversationIds?: ReadonlySet<string>;
	children: React.ReactNode;
}

export const InboxSidebar = ({
	conversations,
	selectedId,
	onSelect,
	unreadOnly,
	onUnreadToggle,
	unrespondedOnly,
	onUnrespondedToggle,
	groupsOnly = false,
	onGroupsToggle = () => undefined,
	searchInputRef,
	onSearchSelectConversation,
	onSearchSelectHit,
	conversationLabelsMap,
	workspaceLabels = [],
	selectedLabelIds = [],
	onLabelFilterChange = () => undefined,
	currentOperatorId,
	workspaceId,
	selectedCampaignIds = [],
	onAssignedToMeToggle = () => undefined,
	assignedToMeOnly = false,
	selectedAssigneeIds = [],
	onAssigneeFilterChange = () => undefined,
	onClearFilters = () => undefined,
	onLoadMore = undefined,
	isLoadingMore = false,
	onShowArchivedChange = () => undefined,
	pendingDraftConversationIds,
	children,
}: InboxSidebarProps) => {
	const [activeSection, setActiveSection] = useState("all");
	const [open, setOpen] = useState(true);
	const toggleSidebar = () => setOpen((v) => !v);
	const handleSectionChange = (sectionId: string) => {
		setActiveSection(sectionId);
		onShowArchivedChange(sectionId === "archived");
	};
	const handleClearFilters = () => {
		setActiveSection("all");
		onUnreadToggle(false);
		onUnrespondedToggle(false);
		onGroupsToggle(false);
		onAssignedToMeToggle(false);
		onAssigneeFilterChange([]);
		onLabelFilterChange([]);
		onShowArchivedChange(false);
		onClearFilters();
	};

	return (
		<div className="flex flex-1 min-h-0 w-full overflow-hidden">
			<InnerSidebar
				conversations={conversations}
				selectedId={selectedId}
				onSelect={onSelect}
				unreadOnly={unreadOnly}
				onUnreadToggle={onUnreadToggle}
				unrespondedOnly={unrespondedOnly}
				onUnrespondedToggle={onUnrespondedToggle}
				groupsOnly={groupsOnly}
				onGroupsToggle={onGroupsToggle}
				activeSection={activeSection}
				onSectionChange={handleSectionChange}
				searchInputRef={searchInputRef}
				onSearchSelectConversation={onSearchSelectConversation}
				onSearchSelectHit={onSearchSelectHit}
				conversationLabelsMap={conversationLabelsMap}
				workspaceLabels={workspaceLabels}
				selectedLabelIds={selectedLabelIds}
				onLabelFilterChange={onLabelFilterChange}
				currentOperatorId={currentOperatorId}
				workspaceId={workspaceId}
				selectedCampaignIds={selectedCampaignIds}
				onAssignedToMeToggle={onAssignedToMeToggle}
				assignedToMeOnly={assignedToMeOnly}
				selectedAssigneeIds={selectedAssigneeIds}
				onAssigneeFilterChange={onAssigneeFilterChange}
				onClearFilters={handleClearFilters}
				open={open}
				toggleSidebar={toggleSidebar}
				onLoadMore={onLoadMore}
				isLoadingMore={isLoadingMore}
				pendingDraftConversationIds={pendingDraftConversationIds}
			/>
			<div className="flex flex-1 flex-col min-w-0 overflow-hidden bg-background">
				{children}
			</div>
		</div>
	);
};
