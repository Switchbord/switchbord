"use client";

import type { ConversationLabel } from "@repo/database";
import { EmptyState } from "@repo/design-system/components/empty-state";
import { Kbd } from "@repo/design-system/components/ui/kbd";
import { RelativeTime } from "@repo/design-system/components/ui/relative-time";
import {
	SidebarContent,
	SidebarGroup,
	SidebarGroupContent,
} from "@repo/design-system/components/ui/sidebar";
import { cn } from "@repo/design-system/lib/utils";
import type { Conversation, Message } from "@repo/domain";
import {
	ArchiveIcon,
	BellOff,
	CheckCheck,
	Clock,
	Inbox,
	MessageSquare,
	MessageSquareIcon,
	PanelLeftIcon,
	User,
} from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState } from "react";
import {
	isMutedAt,
	sortConversationsByInboxPriority,
} from "./inbox/conversation-actions-menu";
import { desktopConversationThreadRowClassName } from "./inbox/thread-row-styles";
import { LabelBadge } from "./label-badge";
import { MessageSearch } from "./message-search";
import { SLAIndicator } from "./sla-indicator";

// ── Types ──────────────────────────────────────────────────────────────────

type SectionId = "all" | "open" | "mine" | "awaiting" | "resolved" | "archived";

type Section = {
	id: SectionId;
	url: string;
	icon: typeof MessageSquare;
	isActive?: boolean;
};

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

// ── Inner dual-panel sidebar (uses useSidebar from parent provider) ────────

interface InnerSidebarProps {
	conversations: Conversation[];
	selectedId: string | null;
	onSelect: (id: string) => void;
	unreadOnly: boolean;
	onUnreadToggle: (v: boolean) => void;
	activeSection: string;
	onSectionChange: (id: string) => void;
	searchInputRef?: React.RefObject<HTMLInputElement | null>;
	onSearchSelectConversation?: (id: string) => void;
	conversationLabelsMap?: Record<string, ConversationLabel[]>;
	currentOperatorId?: string;
	selectedCampaignIds: readonly string[];
	onToggleCampaign: (campaignId: string) => void;
	onAssignedToMeToggle: (value: boolean) => void;
	assignedToMeOnly: boolean;
	open: boolean;
	toggleSidebar: () => void;
	onLoadMore?: () => void;
	isLoadingMore?: boolean;
}

const InnerSidebar = ({
	conversations,
	selectedId,
	onSelect,
	unreadOnly,
	onUnreadToggle,
	activeSection,
	onSectionChange,
	searchInputRef,
	onSearchSelectConversation,
	conversationLabelsMap,
	currentOperatorId,
	selectedCampaignIds,
	onToggleCampaign,
	onAssignedToMeToggle,
	assignedToMeOnly,
	open,
	toggleSidebar,
	onLoadMore = undefined,
	isLoadingMore = false,
}: InnerSidebarProps) => {
	const t = useTranslations("inbox.sidebar");
	const locale = useLocale();
	const numberFormatter = useMemo(
		() => new Intl.NumberFormat(locale),
		[locale],
	);
	const [query, _setQuery] = useState("");

	const sentinelRef = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (!sentinelRef.current || !onLoadMore) return;
		const observer = new IntersectionObserver(
			([entry]) => {
				if (entry?.isIntersecting) {
					onLoadMore();
				}
			},
			{ threshold: 0.1 },
		);
		observer.observe(sentinelRef.current);
		return () => observer.disconnect();
	}, [onLoadMore]);

	const campaignOptions = useMemo(
		() =>
			Array.from(
				new Map(
					conversations
						.map((conversation) => conversation.campaign)
						.filter((campaign): campaign is NonNullable<typeof campaign> =>
							Boolean(campaign),
						)
						.map((campaign) => [campaign.id, campaign]),
				).values(),
			),
		[conversations],
	);
	const sectionConversations = filterConversations(
		conversations,
		activeSection,
		currentOperatorId,
	);
	const filtered = sectionConversations.filter((c) => {
		if (unreadOnly && c.unreadCount === 0) return false;
		if (assignedToMeOnly && currentOperatorId) {
			const assigned =
				c.assignees?.some((operator) => operator.id === currentOperatorId) ||
				c.assignee?.id === currentOperatorId;
			if (!assigned) return false;
		}
		if (
			selectedCampaignIds.length > 0 &&
			(!c.campaign || !selectedCampaignIds.includes(c.campaign.id))
		) {
			return false;
		}
		if (!query) return true;
		const target = [c.contact.name, c.subject, c.queue, c.contact.phoneNumber]
			.join(" ")
			.toLowerCase();
		return target.includes(query.toLowerCase());
	});

	return (
		<div
			data-slot="inbox-sidebar"
			className={cn(
				"flex h-full shrink-0 flex-row overflow-hidden border-r border-sidebar-border bg-sidebar transition-[width] duration-200 ease-linear",
				open ? "w-[340px]" : "w-12",
			)}
		>
			{/* Left narrow icon-nav */}
			<div className="flex flex-col gap-1 border-r border-sidebar-border/60 p-2 w-12 shrink-0">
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
							<button
								type="button"
								onClick={() => onUnreadToggle(!unreadOnly)}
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
						</div>
						<div className="mb-2 flex flex-wrap gap-1.5">
							<button
								type="button"
								onClick={() => onAssignedToMeToggle(!assignedToMeOnly)}
								className={cn(
									"rounded-full border px-2 py-0.5 text-[10px] transition-colors",
									assignedToMeOnly
										? "border-emerald-500/30 bg-emerald-50 text-emerald-700"
										: "border-sidebar-border text-sidebar-foreground/60 hover:text-sidebar-foreground",
								)}
							>
								{t("mineFilter")}
							</button>
							{campaignOptions.slice(0, 6).map((campaign) => {
								const selected = selectedCampaignIds.includes(campaign.id);
								return (
									<button
										key={campaign.id}
										type="button"
										onClick={() => onToggleCampaign(campaign.id)}
										className={cn(
											"max-w-[120px] truncate rounded-full border px-2 py-0.5 text-[10px] transition-colors",
											selected
												? "border-emerald-500/30 bg-emerald-50 text-emerald-700"
												: "border-sidebar-border text-sidebar-foreground/60 hover:text-sidebar-foreground",
										)}
										title={campaign.name}
									>
										{campaign.name}
									</button>
								);
							})}
						</div>
						<MessageSearch
							searchInputRef={searchInputRef}
							onSelectConversation={(id) => {
								onSelect(id);
								onSearchSelectConversation?.(id);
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
					<SidebarGroup className="flex-1 min-h-0 overflow-hidden !p-0">
						<SidebarGroupContent className="h-full overflow-y-auto">
							{filtered.length === 0 ? (
								<EmptyState
									icon={MessageSquareIcon}
									title={t("empty.title")}
									description={t("empty.description")}
									action={{ label: t("empty.action"), href: "/setup" }}
									className="px-6 py-12"
								/>
							) : null}
							{filtered.map((conversation) => {
								const isSelected = conversation.id === selectedId;
								const preview = resolveConversationPreview(conversation);
								const previewAlignmentClass =
									preview.direction === "outbound" ? "text-right" : "text-left";
								const hasUnread = conversation.unreadCount > 0;
								// BORD-349: bell-off icon next to title when muted.
								// BORD-351: keep tooltip text stable (no relative-time) to avoid
								// hydration mismatch on the `title` attribute. An absolute-time
								// tooltip would also work; "Muted" is sufficient for operators.
								const muted = isMutedAt(conversation.mutedUntil);
								const mutedTitle = conversation.mutedUntil
									? conversation.mutedUntil === "infinity"
										? t("mutedIndefinitely")
										: t("muted")
									: undefined;

								return (
									<button
										key={conversation.id}
										type="button"
										onClick={() => onSelect(conversation.id)}
										data-selected={isSelected}
										data-unread={hasUnread ? "true" : undefined}
										className={desktopConversationThreadRowClassName({
											hasUnread,
											isSelected,
										})}
									>
										<div className="flex min-w-0 flex-1 flex-col gap-0.5">
											<div className="flex min-w-0 items-center gap-1.5">
												<span
													className={cn(
														"truncate text-sm leading-tight",
														hasUnread
															? "font-medium text-sidebar-foreground"
															: "text-sidebar-foreground/80",
													)}
												>
													{conversation.contact.name}
												</span>
												{muted ? (
													<span
														className="shrink-0 text-sidebar-foreground/55"
														title={mutedTitle ?? t("muted")}
														aria-label={mutedTitle ?? t("muted")}
														role="img"
													>
														<BellOff className="size-3" />
													</span>
												) : null}
											</div>
											<span
												className={cn(
													"line-clamp-1 truncate text-xs text-sidebar-foreground/55",
													previewAlignmentClass,
												)}
											>
												{preview.text}
											</span>
											{conversation.assignees?.length ? (
												<span className="line-clamp-1 truncate text-[10px] text-sidebar-foreground/45">
													{t("assignedTo", {
														name: conversation.assignees
															.map((operator) => operator.name)
															.join(", "),
													})}
												</span>
											) : null}
											{conversationLabelsMap?.[conversation.id]?.length ? (
												<div className="flex flex-wrap gap-1 mt-0.5">
													{conversationLabelsMap[conversation.id]
														.slice(0, 3)
														.map((label) => (
															<LabelBadge
																key={label.id}
																label={label}
																size="sm"
															/>
														))}
													{conversationLabelsMap[conversation.id].length > 3 ? (
														<span className="text-[10px] text-muted-foreground">
															{t("moreLabels", {
																count: numberFormatter.format(
																	conversationLabelsMap[conversation.id]
																		.length - 3,
																),
															})}
														</span>
													) : null}
												</div>
											) : null}
										</div>
										<div className="flex shrink-0 flex-col items-end gap-1">
											<RelativeTime
												value={conversation.lastMessageAt}
												className="text-xs text-sidebar-foreground/45"
											/>
											<SLAIndicator
												slaDeadline={conversation.slaDeadline}
												slaBreached={conversation.slaBreached}
												slaFirstResponseAt={conversation.slaFirstResponseAt}
												size="sm"
											/>
											{hasUnread ? (
												<span
													role="img"
													className="size-1.5 rounded-full bg-emerald-500 dark:bg-emerald-400"
													aria-label={t("unreadCount", {
														count: numberFormatter.format(
															conversation.unreadCount,
														),
													})}
												/>
											) : (
												<span className="size-1.5" aria-hidden="true" />
											)}
										</div>
									</button>
								);
							})}
							<div ref={sentinelRef} className="h-1" aria-hidden="true" />
							{isLoadingMore && (
								<div className="flex justify-center py-3 text-xs text-muted-foreground">
									<span className="animate-pulse">Loading…</span>
								</div>
							)}
						</SidebarGroupContent>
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
	searchInputRef?: React.RefObject<HTMLInputElement | null>;
	onSearchSelectConversation?: (id: string) => void;
	conversationLabelsMap?: Record<string, ConversationLabel[]>;
	currentOperatorId?: string;
	selectedCampaignIds?: readonly string[];
	onToggleCampaign?: (campaignId: string) => void;
	onAssignedToMeToggle?: (value: boolean) => void;
	assignedToMeOnly?: boolean;
	onLoadMore?: () => void;
	isLoadingMore?: boolean;
	/** Called when the active section changes to/from "archived" */
	onShowArchivedChange?: (showArchived: boolean) => void;
	children: React.ReactNode;
}

export const InboxSidebar = ({
	conversations,
	selectedId,
	onSelect,
	unreadOnly,
	onUnreadToggle,
	searchInputRef,
	onSearchSelectConversation,
	conversationLabelsMap,
	currentOperatorId,
	selectedCampaignIds = [],
	onToggleCampaign = () => undefined,
	onAssignedToMeToggle = () => undefined,
	assignedToMeOnly = false,
	onLoadMore = undefined,
	isLoadingMore = false,
	onShowArchivedChange = () => undefined,
	children,
}: InboxSidebarProps) => {
	const [activeSection, setActiveSection] = useState("all");
	const [open, setOpen] = useState(true);
	const toggleSidebar = () => setOpen((v) => !v);
	const handleSectionChange = (sectionId: string) => {
		setActiveSection(sectionId);
		onShowArchivedChange(sectionId === "archived");
	};

	return (
		<div className="flex flex-1 min-h-0 w-full overflow-hidden">
			<InnerSidebar
				conversations={conversations}
				selectedId={selectedId}
				onSelect={onSelect}
				unreadOnly={unreadOnly}
				onUnreadToggle={onUnreadToggle}
				activeSection={activeSection}
				onSectionChange={handleSectionChange}
				searchInputRef={searchInputRef}
				onSearchSelectConversation={onSearchSelectConversation}
				conversationLabelsMap={conversationLabelsMap}
				currentOperatorId={currentOperatorId}
				selectedCampaignIds={selectedCampaignIds}
				onToggleCampaign={onToggleCampaign}
				onAssignedToMeToggle={onAssignedToMeToggle}
				assignedToMeOnly={assignedToMeOnly}
				open={open}
				toggleSidebar={toggleSidebar}
				onLoadMore={onLoadMore}
				isLoadingMore={isLoadingMore}
			/>
			<div className="flex flex-1 flex-col min-w-0 overflow-hidden bg-background">
				{children}
			</div>
		</div>
	);
};
