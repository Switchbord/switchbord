"use client";

import { EmptyState } from "@repo/design-system/components/empty-state";
import { Button } from "@repo/design-system/components/ui/button";
import { RelativeTime } from "@repo/design-system/components/ui/relative-time";
import { ScrollArea } from "@repo/design-system/components/ui/scroll-area";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@repo/design-system/components/ui/select";
import { Separator } from "@repo/design-system/components/ui/separator";
import { Textarea } from "@repo/design-system/components/ui/textarea";
import { ConversationStatusBadge } from "@repo/design-system/components/whatsapp/conversation-status-badge";
import { cn } from "@repo/design-system/lib/utils";
import type { Conversation, Message, Template } from "@repo/domain";
import { isRobotPausedAt } from "@repo/domain";
import {
	ArchiveIcon,
	ArrowLeftIcon,
	BellOff,
	ChevronRightIcon,
	Clock,
	Inbox,
	InboxIcon,
	MessageSquare,
	MessageSquareIcon,
	PaperclipIcon,
	Pause,
	SendIcon,
	ShieldCheckIcon,
	SmileIcon,
	User,
} from "lucide-react";
import dynamic from "next/dynamic";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Virtuoso } from "react-virtuoso";
import { cancelGbAgentDraftRun } from "@/hooks/use-gb-agent-draft-stream";
import { formatDateTime } from "@/lib/format-date";
import { useGbAgentDraftRunsStore } from "@/stores/gb-agent-draft-runs-store";
import { flushPendingInboxDraftWrites } from "@/stores/inbox-store";
import {
	extractFilesFromClipboard,
	gateAttachmentFiles,
	type PendingAttachment,
} from "./inbox/attachment-adapter";
import { AttachmentStrip } from "./inbox/attachment-strip";
import {
	type AttachmentSendStatus,
	runBatchSend,
	type UploadedAttachmentMeta,
} from "./inbox/batch-send";
import { CampaignClientContextCard } from "./inbox/campaign-client-context-card";
import { ContactContextRowsCard } from "./inbox/contact-context-rows-card";
import {
	ConversationActionsMenu,
	isLatestMessageGbAgentAutoOutbound,
	isMutedAt,
	sortConversationsByInboxPriority,
} from "./inbox/conversation-actions-menu";
import { CtwaAttributionCard } from "./inbox/ctwa-attribution-card";
import { CtwaInlineAttributionCard } from "./inbox/ctwa-inline-attribution";
import { NeedsReplyBadge } from "./inbox/needs-reply-badge";
import { PauseRobotControl } from "./inbox/pause-robot-control";
import { resolveNeedsReplyIndicator } from "./inbox/reply-triage-indicator";
import { useComposerAutoPause } from "./inbox/use-composer-auto-pause";

// BORD-FCP phase 1: keep the emoji-data table and lightbox out of the eager
// /inbox bundle (this file is statically imported by inbox-workspace.tsx, so a
// static import here would defeat the code-split there). ssr: false is safe —
// neither renders in the server shell. The loading placeholder mirrors the
// picker's real trigger button (size-8 via className below) to avoid layout
// shift while the chunk loads.
const EmojiPicker = dynamic(
	() => import("./inbox/emoji-picker").then((m) => m.EmojiPicker),
	{
		ssr: false,
		loading: () => (
			<Button
				variant="ghost"
				size="icon"
				type="button"
				disabled
				className="size-8 shrink-0 text-muted-foreground"
			>
				<SmileIcon className="size-4" />
			</Button>
		),
	},
);
// Only visible once a user opens media; renders nothing until `open` flips.
const ImageLightbox = dynamic(
	() => import("./inbox/image-lightbox").then((m) => m.ImageLightbox),
	{ ssr: false },
);

import { isInboxMobileVirtualListEnabled } from "./inbox/inbox-perf-flags";
import {
	INBOX_MOBILE_COMPOSER_CLASS,
	INBOX_MOBILE_MESSAGE_SCROLL_CLASS,
	INBOX_MOBILE_SCROLL_TO_BOTTOM_BUTTON_CLASS,
	INBOX_VIRTUALIZED_DATE_SEPARATOR_CLASS,
} from "./inbox/layout-classes";
import {
	buildMessageRenderModel,
	type MessageRenderItem,
} from "./inbox/media-grouping";
import {
	FlowResponseBubble,
	MessageBubble,
	sameRun,
} from "./inbox/message-bubble";
import { MediaGrid } from "./inbox/message-media";
import { PresenceIndicator } from "./inbox/presence-indicator";
import { SendModeHint } from "./inbox/send-mode-hint";
import {
	buildOptimisticMessage,
	getVisiblePendingSendErrors,
	type PendingSendError,
	type PendingSendPayload,
	type PendingSendRequest,
	sendPendingMessage,
} from "./inbox/send-queue";
import { InboxThreadMessageList } from "./inbox/thread-message-list";
import {
	type ConversationFlagTone,
	type ConversationThreadHachureTone,
	mobileConversationThreadRowClassName,
} from "./inbox/thread-row-styles";
import {
	OperatorTypingIndicator,
	useOperatorTyping,
} from "./inbox/use-operator-typing";
import { resolveComposerKeyAction, useSendMode } from "./inbox/use-send-mode";
import { getLatestConversationMessage } from "./inbox-sidebar";
import type { PendingDraft } from "./inbox-workspace-helpers";
import { MessageSearch } from "./message-search";
import { WildixClickToCallPhoneNumber } from "./wildix-click-to-call-phone-number";

// ── Types ─────────────────────────────────────────────────────────────

type Pane = "list" | "detail" | "contact";

const NO_TEMPLATE_VALUE = "__none__";

// ── Helpers ───────────────────────────────────────────────────────────

type SectionId = "all" | "open" | "mine" | "awaiting" | "archived";

type Section = {
	id: SectionId;
	icon: typeof MessageSquare;
};

const sectionLabelKeys: Record<SectionId, string> = {
	all: "sections.all",
	open: "sections.open",
	mine: "sections.mine",
	awaiting: "sections.awaiting",
	archived: "sections.archived",
};

const sections: Section[] = [
	{ id: "all", icon: MessageSquare },
	{ id: "open", icon: Inbox },
	{ id: "mine", icon: User },
	{ id: "awaiting", icon: Clock },
	// BORD-349: Archive tab mirrors desktop sidebar.
	{ id: "archived", icon: ArchiveIcon },
];

const filterConversations = (
	conversations: Conversation[],
	sectionId: string,
): Conversation[] => {
	const isClosedTab = sectionId === "archived";
	const visible = conversations.filter((c) =>
		isClosedTab ? c.closedAt != null : c.closedAt == null,
	);
	const filtered = (() => {
		switch (sectionId) {
			case "open":
				return visible.filter((c) => c.status === "open");
			case "mine":
				return visible.filter((c) => c.assignmentStatus === "assigned");
			case "awaiting":
				return visible.filter((c) => c.serviceWindowState === "open");
			case "archived":
				return visible;
			default:
				return visible;
		}
	})();
	return sortConversationsByInboxPriority(filtered);
};

export const resolveMobileConversationRowVisualState = (
	conversation: Pick<Conversation, "gbAgentDraft" | "messages" | "unreadCount">,
	run?: {
		readonly status: string;
		readonly phase: string;
		readonly handoffReason: string | null;
		readonly terminalDisposition?: string | null;
	} | null,
): {
	readonly effectiveHasUnread: boolean;
	readonly hachureTone: ConversationThreadHachureTone | null;
} => {
	const hasLatestGbAgentAutoOutbound =
		isLatestMessageGbAgentAutoOutbound(conversation);
	// Soft-end (PR B): a `no_reply` run must not paint the amber "needs human"
	// tone. It is a quiet terminal success, so fall straight through to the
	// server-side draft status / auto-outbound signals.
	const softEnded =
		run?.status === "final" &&
		(run.terminalDisposition === "no_reply" || run.phase === "no_reply");
	const hachureTone: ConversationThreadHachureTone | null =
		run?.status === "streaming"
			? "violet"
			: run?.status === "error"
				? "red"
				: !softEnded &&
						run?.status === "final" &&
						(run.handoffReason || run.phase === "failed")
					? "amber"
					: conversation.gbAgentDraft?.status === "human_review"
						? "amber"
						: hasLatestGbAgentAutoOutbound
							? "green"
							: null;
	return {
		effectiveHasUnread:
			conversation.unreadCount > 0 && !hasLatestGbAgentAutoOutbound,
		hachureTone,
	};
};

// ── Sub-components ────────────────────────────────────────────────────

const ConversationListPane = ({
	conversations,
	selectedId,
	onSelect,
	onSearchSelectConversation,
	unreadOnly,
	onUnreadToggle,
	unrespondedOnly,
	onUnrespondedToggle,
}: {
	conversations: Conversation[];
	selectedId: string | null;
	onSelect: (id: string) => void;
	onSearchSelectConversation?: (id: string) => void;
	unreadOnly: boolean;
	onUnreadToggle: (v: boolean) => void;
	unrespondedOnly: boolean;
	onUnrespondedToggle: (v: boolean) => void;
}) => {
	const t = useTranslations("inbox.mobile");
	const [activeSection, setActiveSection] = useState<SectionId>("all");
	const gbAgentRuns = useGbAgentDraftRunsStore((state) => state.runs);

	const sectionConversations = filterConversations(
		conversations,
		activeSection,
	);
	const filtered = sectionConversations.filter((c) => {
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
		return true;
	});

	// BORD-1101: one row renderer shared by the plain and the virtualized list.
	const virtualizeList = isInboxMobileVirtualListEnabled();
	const renderConversationRow = (conversation: Conversation) => {
		const isSelected = conversation.id === selectedId;
		const lastMsg = conversation.messages[conversation.messages.length - 1];
		const preview = lastMsg?.body ?? conversation.subject;
		const { effectiveHasUnread, hachureTone } =
			resolveMobileConversationRowVisualState(
				conversation,
				gbAgentRuns[conversation.id],
			);
		const hasReview = Boolean(
			conversation.review && !conversation.review.closedAt,
		);
		const muted = isMutedAt(conversation.mutedUntil);
		const robotPaused = isRobotPausedAt(conversation.robotPausedUntil);
		const needsReply = resolveNeedsReplyIndicator(conversation);
		const flagTone = conversation.activeFlags?.[0]?.color as
			| ConversationFlagTone
			| undefined;

		return (
			<button
				key={conversation.id}
				type="button"
				onClick={() => onSelect(conversation.id)}
				className={mobileConversationThreadRowClassName({
					hachureTone,
					flagTone,
					hasReview,
					hasUnread: effectiveHasUnread,
					isSelected,
				})}
			>
				<div className="flex min-w-0 flex-1 flex-col gap-0.5">
					<div className="flex min-w-0 items-center gap-1.5">
						<span
							className={cn(
								"truncate text-sm leading-tight",
								effectiveHasUnread
									? "font-semibold text-foreground"
									: "text-foreground/80",
							)}
						>
							{conversation.contact.name}
						</span>
						{needsReply.show ? (
							<NeedsReplyBadge
								label={t("needsReply")}
								reason={needsReply.reason}
							/>
						) : null}
						{muted ? (
							<span
								className="shrink-0 text-muted-foreground/70"
								aria-label={t("muted")}
								title={t("muted")}
								role="img"
							>
								<BellOff className="size-3" />
							</span>
						) : null}
						{robotPaused ? (
							<span
								className="shrink-0 text-amber-700/80 dark:text-amber-300/80"
								aria-label={t("robotPaused")}
								title={t("robotPaused")}
								role="img"
							>
								<Pause className="size-3" />
							</span>
						) : null}
					</div>
					<span className="line-clamp-1 text-xs text-muted-foreground">
						{preview}
					</span>
				</div>
				<div className="flex shrink-0 flex-col items-end gap-1">
					<RelativeTime
						value={conversation.lastMessageAt}
						title="Last message activity"
						className="text-[10px] text-muted-foreground/60"
					/>
					{effectiveHasUnread ? (
						<span className="size-2 rounded-full bg-emerald-500 dark:bg-emerald-400" />
					) : null}
				</div>
			</button>
		);
	};

	return (
		<div className="flex h-full flex-col">
			{/* Section tabs */}
			<div className="flex items-center gap-1 border-b border-border px-3 py-2 overflow-x-auto shrink-0">
				{sections.map((section) => {
					const Icon = section.icon;
					const isActive = section.id === activeSection;
					return (
						<button
							key={section.id}
							type="button"
							onClick={() => setActiveSection(section.id)}
							className={cn(
								"flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap",
								isActive
									? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-400"
									: "text-muted-foreground hover:bg-muted hover:text-foreground",
							)}
						>
							<Icon className="size-3.5" />
							{t(sectionLabelKeys[section.id])}
						</button>
					);
				})}
				<button
					type="button"
					onClick={() => {
						const next = !unreadOnly;
						onUnreadToggle(next);
						if (next && unrespondedOnly) onUnrespondedToggle(false);
					}}
					className={cn(
						"ml-auto rounded-full px-2 py-1 text-[10px] font-medium transition-colors whitespace-nowrap",
						unreadOnly
							? "bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-800"
							: "text-muted-foreground hover:text-foreground",
					)}
				>
					{t("unread")}
				</button>
				<button
					type="button"
					onClick={() => {
						const next = !unrespondedOnly;
						onUnrespondedToggle(next);
						if (next && unreadOnly) onUnreadToggle(false);
					}}
					className={cn(
						"rounded-full px-2 py-1 text-[10px] font-medium transition-colors whitespace-nowrap",
						unrespondedOnly
							? "bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-800"
							: "text-muted-foreground hover:text-foreground",
					)}
				>
					{t("unresponded")}
				</button>
			</div>

			{/* Server-backed global search (same path as desktop). */}
			<div className="px-3 py-2 border-b border-border/60 shrink-0">
				<MessageSearch
					onSelectConversation={(conversationId) => {
						onSearchSelectConversation?.(conversationId);
						onSelect(conversationId);
					}}
				/>
			</div>

			{/* Conversation list */}
			{virtualizeList && filtered.length > 0 ? (
				// BORD-1101 (FE-06, flag): window the rows like the desktop list.
				<Virtuoso
					className="flex-1"
					style={{ height: "auto", flex: "1 1 0%", minHeight: 0 }}
					data={filtered}
					computeItemKey={(_index, conversation) => conversation.id}
					increaseViewportBy={400}
					itemContent={(_index, conversation) =>
						renderConversationRow(conversation)
					}
				/>
			) : (
				<div className="flex-1 overflow-y-auto">
					{filtered.length === 0 ? (
						<EmptyState
							icon={MessageSquareIcon}
							title={t("empty.title")}
							description={t("empty.description")}
							className="px-6 py-12"
						/>
					) : null}
					{filtered.map(renderConversationRow)}
				</div>
			)}
		</div>
	);
};

const MobileMessageList = ({
	conversation,
	flowResponseBubbleEnabled,
}: {
	conversation: Conversation;
	flowResponseBubbleEnabled: boolean;
}) => {
	const [lightboxMessageId, setLightboxMessageId] = useState<string | null>(
		null,
	);
	const openLightboxMessage = useCallback((messageId: string) => {
		setLightboxMessageId(messageId);
	}, []);
	const renderModel = useMemo(
		() =>
			buildMessageRenderModel(conversation.messages, {
				sameRun,
				attributionCard:
					conversation.attribution?.provider === "meta_whatsapp_cloud"
						? {
								attribution: conversation.attribution,
								conversationId: conversation.id,
							}
						: null,
			}),
		[conversation.id, conversation.messages, conversation.attribution],
	);
	const renderItems = renderModel.items;
	const lightboxItems = renderModel.lightboxItems;
	const lightboxIndex = lightboxMessageId
		? lightboxItems.findIndex((m) => m.id === lightboxMessageId)
		: -1;
	const renderItem = useCallback(
		(item: MessageRenderItem) => {
			if (item.kind === "ctwa-attribution-card") {
				return (
					<div className="px-3 py-0.5">
						<CtwaAttributionCard
							attribution={item.attribution}
							conversationId={item.conversationId}
						/>
					</div>
				);
			}
			if (item.kind === "ctwa-inline-attribution") {
				return (
					<div className="px-3 py-1.5">
						<CtwaInlineAttributionCard referral={item.referral} />
					</div>
				);
			}
			if (item.kind === "date-separator") {
				return (
					<div className="px-3">
						<div className={INBOX_VIRTUALIZED_DATE_SEPARATOR_CLASS}>
							{item.label}
						</div>
					</div>
				);
			}
			if (item.kind === "group") {
				const group = item.group;
				const last = group.messages[group.messages.length - 1];
				return (
					<div className="px-3 py-0.5">
						<MessageBubble
							message={last}
							isRunStart
							isRunEnd
							mediaOverride={
								<MediaGrid
									messages={group.messages}
									onOpenMessage={openLightboxMessage}
								/>
							}
						/>
					</div>
				);
			}
			const msg = item.message;
			const { isRunEnd, isRunStart } = item;
			return (
				<div className="space-y-1 px-3 py-0.5">
					<MessageBubble
						message={msg}
						isRunStart={isRunStart}
						isRunEnd={isRunEnd}
						onOpenLightbox={
							msg.media?.url &&
							(msg.media.type === "image" ||
								msg.media.type === "sticker" ||
								msg.media.type === "video" ||
								msg.media.type === "audio")
								? openLightboxMessage
								: undefined
						}
					/>
					{flowResponseBubbleEnabled ? (
						<FlowResponseBubble
							message={msg}
							isRunStart={false}
							isRunEnd={isRunEnd}
						/>
					) : null}
				</div>
			);
		},
		[flowResponseBubbleEnabled, openLightboxMessage],
	);
	return (
		<>
			{renderItems.length > 0 ? (
				// Same thread list as desktop, one per conversation: opens on the
				// latest (or remembered) message, follows new messages at the
				// bottom, and shows the scroll-to-bottom button when scrolled up.
				<InboxThreadMessageList
					key={conversation.id}
					conversationId={conversation.id}
					items={renderItems}
					renderItem={renderItem}
					edgeSpacerClassName="h-3"
					scrollButtonClassName={INBOX_MOBILE_SCROLL_TO_BOTTOM_BUTTON_CLASS}
				/>
			) : null}
			<ImageLightbox
				open={lightboxIndex >= 0}
				items={lightboxItems}
				index={lightboxIndex < 0 ? 0 : lightboxIndex}
				onOpenChange={(open) => {
					if (!open) setLightboxMessageId(null);
				}}
				onIndexChange={(i) =>
					setLightboxMessageId(lightboxItems[i]?.id ?? null)
				}
			/>
		</>
	);
};

// BORD-349: client-side helpers for the mobile composer batch-send path.

const uploadAttachmentFor = async (
	conversationId: string,
	file: File,
): Promise<UploadedAttachmentMeta> => {
	const formData = new FormData();
	formData.append("file", file);
	const res = await fetch(
		`/api/inbox/conversations/${conversationId}/attachments`,
		{ method: "POST", body: formData },
	);
	if (!res.ok) {
		const err = (await res.json().catch(() => ({}))) as { error?: string };
		throw new Error(err.error ?? `upload_failed_${res.status}`);
	}
	const data = (await res.json()) as {
		publicUrl: string;
		mediaType: "image" | "document" | "video" | "audio" | null;
		filename: string;
	};
	return {
		publicUrl: data.publicUrl,
		mediaType: data.mediaType,
		filename: data.filename,
	};
};

const sendMediaFor = async (
	conversationId: string,
	meta: UploadedAttachmentMeta,
	caption: string | null,
): Promise<void> => {
	const res = await fetch(
		`/api/inbox/conversations/${conversationId}/messages`,
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				body: caption ?? "",
				sendMode: "media",
				mediaUrl: meta.publicUrl,
				mediaType: meta.mediaType,
				mediaFilename: meta.filename,
				...(caption ? { mediaCaption: caption } : {}),
			}),
		},
	);
	if (!res.ok) {
		const err = (await res.json().catch(() => ({}))) as {
			error?: string;
			reason?: string;
			hint?: string;
		};
		throw new Error(
			err.hint ?? err.reason ?? err.error ?? `send_failed_${res.status}`,
		);
	}
};

const ConversationDetailPane = ({
	conversation,
	draft,
	onDraftChange,
	pendingDraft,
	onSent,
	onBack,
	onOpenContact,
	templates,
	currentOperator,
	onOptimisticMessage,
	onAcceptedMessage,
	onFailedMessage,
	onConversationAction,
	onRobotPauseChange,
	gbAgentAccessAllowed = false,
	flowResponseBubbleEnabled,
}: {
	conversation: Conversation;
	draft: string;
	onDraftChange: (text: string) => void;
	pendingDraft?: PendingDraft;
	onSent: () => void;
	onBack: () => void;
	onOpenContact: () => void;
	templates: Template[];
	currentOperator: { id: string; name: string } | null;
	onOptimisticMessage: (
		conversationId: string,
		message: Message,
		replaceMessageId?: string,
	) => void;
	onAcceptedMessage: (
		conversationId: string,
		localMessageId: string,
		serverMessage: Message,
	) => void;
	onFailedMessage: (conversationId: string, localMessageId: string) => void;
	onConversationAction: (
		conversationId: string,
		next: import("./inbox/conversation-actions-menu").ConversationActionsState,
	) => void;
	onRobotPauseChange?: (
		conversationId: string,
		next: string | null,
		meta?: {
			readonly source?: "optimistic" | "confirmed" | "rollback";
			readonly preserveComposer?: boolean;
		},
	) => void;
	gbAgentAccessAllowed?: boolean;
	flowResponseBubbleEnabled: boolean;
}) => {
	const t = useTranslations("inbox.mobile.detail");
	const tDrafts = useTranslations("inbox.workspace.drafts");
	const [selectedTemplateId, setSelectedTemplateId] =
		useState(NO_TEMPLATE_VALUE);
	const [pendingSends, setPendingSends] = useState<
		readonly PendingSendRequest[]
	>([]);
	const [failedSends, setFailedSends] = useState<readonly PendingSendError[]>(
		[],
	);
	const [sendError, setSendError] = useState<string | null>(null);
	const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
	const [attachmentStatus, setAttachmentStatus] = useState<
		Record<string, AttachmentSendStatus>
	>({});
	const [warnOverLimit, setWarnOverLimit] = useState(false);
	const fileInputRef = useRef<HTMLInputElement | null>(null);
	const { mode: sendMode, toggle: toggleSendMode } = useSendMode();
	const isWebsiteWidgetConversation =
		conversation.channel.provider === "website_widget";
	const { typersStore, notifyTyping } = useOperatorTyping({
		conversationId: conversation.id,
		self: currentOperator,
	});
	// BORD-1001: mobile parity — typing in the composer auto-pauses the robot
	// (Full STOP) exactly as tapping Pause Robot does, preserving composer text.
	const { notifyComposerTyping, resetComposerAutoPause } = useComposerAutoPause(
		{
			enabled: gbAgentAccessAllowed,
			onChange: (conversationId, next, meta) =>
				onRobotPauseChange?.(conversationId, next, meta),
			isPaused: () => isRobotPausedAt(conversation.robotPausedUntil),
		},
	);
	useEffect(() => {
		if (draft.trim()) return;
		resetComposerAutoPause(conversation.id);
	}, [conversation.id, draft, resetComposerAutoPause]);

	// Clean up object URLs on unmount / attachment change.
	useEffect(() => {
		return () => {
			for (const att of attachments) {
				if (att.previewUrl) URL.revokeObjectURL(att.previewUrl);
			}
		};
	}, [attachments]);

	const addFiles = useCallback(
		(files: readonly File[]) => {
			if (isWebsiteWidgetConversation) {
				setSendError("Attachments are WhatsApp-only for now.");
				return;
			}
			const gated = gateAttachmentFiles(files, attachments.length);
			setWarnOverLimit(gated.rejected.length > 0);
			if (gated.accepted.length === 0) return;
			setAttachments((prev) => [
				...prev,
				...gated.accepted.map((file) => ({
					id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
					file,
					previewUrl:
						file.type.startsWith("image/") || file.type.startsWith("video/")
							? URL.createObjectURL(file)
							: null,
				})),
			]);
		},
		[attachments.length, isWebsiteWidgetConversation],
	);

	const removeAttachment = useCallback((id: string) => {
		setAttachments((prev) => {
			const target = prev.find((a) => a.id === id);
			if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
			return prev.filter((a) => a.id !== id);
		});
		setAttachmentStatus((prev) => {
			const next = { ...prev };
			delete next[id];
			return next;
		});
	}, []);

	const enqueuePendingSend = useCallback(
		(request: PendingSendRequest, replaceMessageId?: string) => {
			setPendingSends((current) => [...current, request]);
			setFailedSends((current) =>
				current.filter(
					(failed) => failed.request.localMessageId !== request.localMessageId,
				),
			);
			setSendError(null);
			onOptimisticMessage(
				request.conversationId,
				request.message,
				replaceMessageId ??
					(request.localMessageId === request.message.id
						? undefined
						: request.localMessageId),
			);
			void (async () => {
				try {
					const serverMessage = await sendPendingMessage(request);
					onAcceptedMessage(
						request.conversationId,
						request.localMessageId,
						serverMessage,
					);
					onSent();
				} catch (error) {
					const message =
						error instanceof Error ? error.message : "Failed to send message";
					onFailedMessage(request.conversationId, request.localMessageId);
					setFailedSends((current) => [...current, { request, message }]);
					setSendError(message);
				} finally {
					setPendingSends((current) =>
						current.filter(
							(pending) => pending.localMessageId !== request.localMessageId,
						),
					);
				}
			})();
		},
		[onAcceptedMessage, onFailedMessage, onOptimisticMessage, onSent],
	);

	const queueTextSend = useCallback(
		({
			body,
			payload,
			templateName,
		}: {
			readonly body: string;
			readonly payload: PendingSendPayload;
			readonly templateName?: string;
		}) => {
			const optimisticTemplateHeaderMedia =
				payload.sendMode === "template" && payload.headerImageUrl
					? {
							type: "image" as const,
							url: payload.headerImageUrl,
						}
					: undefined;
			const optimisticMessage = buildOptimisticMessage({
				body,
				sendMode: payload.sendMode,
				templateName,
				media: optimisticTemplateHeaderMedia,
			});
			const payloadWithClientId: PendingSendPayload = {
				...payload,
				clientMessageId: optimisticMessage.id,
			};
			enqueuePendingSend({
				conversationId: conversation.id,
				localMessageId: optimisticMessage.id,
				message: optimisticMessage,
				payload: payloadWithClientId,
			});
		},
		[conversation.id, enqueuePendingSend],
	);

	const retryPendingSend = useCallback(
		(request: PendingSendRequest) => {
			setFailedSends((current) =>
				current.filter(
					(failed) => failed.request.localMessageId !== request.localMessageId,
				),
			);
			const retryMessage = buildOptimisticMessage({
				body: request.message.body,
				sendMode: request.payload.sendMode,
				templateName: request.message.templateName,
				media: request.message.media,
			});
			const retryPayload: PendingSendPayload = request.payload;
			enqueuePendingSend(
				{
					...request,
					localMessageId: retryMessage.id,
					message: retryMessage,
					payload: retryPayload,
				},
				request.localMessageId,
			);
		},
		[enqueuePendingSend],
	);

	const handleSend = useCallback(
		async (mode: "freeform" | "template") => {
			const trimmed = draft.trim();
			if (!trimmed && attachments.length === 0) return;

			if (mode === "template") {
				if (isWebsiteWidgetConversation) {
					setSendError("Templates are WhatsApp-only for now.");
					return;
				}
				// Template mode has no attachment support yet; match desktop.
				if (selectedTemplateId === NO_TEMPLATE_VALUE) {
					setSendError("Select a template before sending.");
					return;
				}
				const template = templates.find((t) => t.id === selectedTemplateId);
				if (!template) {
					setSendError("Select a template before sending.");
					return;
				}
				queueTextSend({
					body: trimmed,
					templateName: template.name,
					payload: {
						body: trimmed,
						sendMode: "template",
						clientMessageId: "",
						templateName: template.name,
					},
				});
				onDraftChange("");
				setSelectedTemplateId(NO_TEMPLATE_VALUE);
				return;
			}

			if (attachments.length === 0) {
				queueTextSend({
					body: trimmed,
					payload: { body: trimmed, sendMode: "freeform", clientMessageId: "" },
				});
				onDraftChange("");
				return;
			}

			if (isWebsiteWidgetConversation) {
				setSendError("Attachments are WhatsApp-only for now.");
				return;
			}

			setSendError(null);
			try {
				const result = await runBatchSend({
					trimmedText: trimmed,
					attachments,
					deps: {
						uploadAttachment: (file) =>
							uploadAttachmentFor(conversation.id, file),
						sendMediaMessage: (meta, caption) =>
							sendMediaFor(conversation.id, meta, caption),
						sendFreeformMessage: async (text) => {
							const optimisticMessage = buildOptimisticMessage({
								body: text,
								sendMode: "freeform",
							});
							await sendPendingMessage({
								conversationId: conversation.id,
								localMessageId: optimisticMessage.id,
								message: optimisticMessage,
								payload: {
									body: text,
									sendMode: "freeform",
									clientMessageId: optimisticMessage.id,
								},
							});
						},
						onProgress: (p) => {
							setAttachmentStatus((prev) => ({ ...prev, [p.id]: p.status }));
						},
					},
				});
				if (result.failedCount === 0) {
					onDraftChange("");
					for (const att of attachments) {
						if (att.previewUrl) URL.revokeObjectURL(att.previewUrl);
					}
					setAttachments([]);
					setAttachmentStatus({});
					setWarnOverLimit(false);
				} else {
					// Keep failed chips for retry; drop the successful ones.
					setAttachments((prev) =>
						prev.filter((a) => result.failedIds.includes(a.id)),
					);
					setSendError(
						`${result.failedCount} attachment${result.failedCount === 1 ? "" : "s"} failed — tap to retry.`,
					);
				}
				onSent();
			} catch (err) {
				setSendError(
					err instanceof Error ? err.message : "Failed to send message",
				);
			}
		},
		[
			draft,
			attachments,
			selectedTemplateId,
			templates,
			conversation.id,
			onDraftChange,
			onSent,
			isWebsiteWidgetConversation,
			queueTextSend,
		],
	);

	const retryAttachment = useCallback(
		async (id: string) => {
			if (isWebsiteWidgetConversation) {
				setSendError("Attachments are WhatsApp-only for now.");
				return;
			}
			const att = attachments.find((a) => a.id === id);
			if (!att) return;
			setAttachmentStatus((prev) => ({ ...prev, [id]: "uploading" }));
			try {
				const uploaded = await uploadAttachmentFor(conversation.id, att.file);
				setAttachmentStatus((prev) => ({ ...prev, [id]: "sending" }));
				await sendMediaFor(conversation.id, uploaded, null);
				setAttachmentStatus((prev) => ({ ...prev, [id]: "sent" }));
				removeAttachment(id);
				onSent();
			} catch (err) {
				setAttachmentStatus((prev) => ({ ...prev, [id]: "failed" }));
				setSendError(
					err instanceof Error ? err.message : "Retry failed — try again.",
				);
			}
		},
		[
			attachments,
			conversation.id,
			isWebsiteWidgetConversation,
			removeAttachment,
			onSent,
		],
	);

	const visibleSendErrors = getVisiblePendingSendErrors({
		failedSends,
		statusError: conversation.draftError ?? sendError,
	});
	const hasPendingSends = pendingSends.length > 0;

	return (
		<div className="flex h-full flex-col">
			{/* Header */}
			<div className="flex items-center gap-2 border-b border-border px-3 py-2 shrink-0">
				<button
					type="button"
					onClick={onBack}
					className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
					aria-label={t("backToList")}
				>
					<ArrowLeftIcon className="size-5" />
				</button>
				<div className="flex min-w-0 flex-1 flex-col">
					<div className="flex items-center gap-2">
						<span className="truncate text-sm font-semibold">
							{conversation.contact.name}
						</span>
						<ConversationStatusBadge status={conversation.status} />
					</div>
					<div className="flex items-center gap-2">
						<span className="truncate text-xs text-muted-foreground">
							{conversation.subject}
						</span>
						{/* BORD-347 / BORD-349: presence indicator on mobile too */}
						<PresenceIndicator lastSeenAt={conversation.contact.lastSeenAt} />
					</div>
				</div>
				{/* Pause Robot (GBCA) */}
				<PauseRobotControl
					conversationId={conversation.id}
					robotPausedUntil={conversation.robotPausedUntil ?? null}
					enabled={gbAgentAccessAllowed}
					onChange={(next, meta) =>
						onRobotPauseChange?.(conversation.id, next, meta)
					}
				/>
				{/* BORD-346 / BORD-349: pin/mute/close menu */}
				<ConversationActionsMenu
					conversationId={conversation.id}
					state={{
						pinned: Boolean(conversation.pinnedAt),
						archived: Boolean(conversation.archivedAt),
						mutedUntil: conversation.mutedUntil ?? null,
						flagged: Boolean(conversation.activeFlags?.length),
					}}
					contactConsentState={
						conversation.contact.subscriberStatus === "unsubscribed" ||
						conversation.contact.subscriberStatus === "blocked"
							? "opted_out"
							: null
					}
					onChange={(next) => onConversationAction(conversation.id, next)}
				/>
				<button
					type="button"
					onClick={onOpenContact}
					className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
					aria-label={t("viewContactInfo")}
				>
					<ChevronRightIcon className="size-5" />
				</button>
			</div>

			{/* Messages */}
			<div className={INBOX_MOBILE_MESSAGE_SCROLL_CLASS}>
				<MobileMessageList
					conversation={conversation}
					flowResponseBubbleEnabled={flowResponseBubbleEnabled}
				/>
			</div>

			{/* Compose — stays flex-none, sibling of the scroll region */}
			<div className={INBOX_MOBILE_COMPOSER_CLASS}>
				<OperatorTypingIndicator className="mb-2" store={typersStore} />
				{pendingDraft?.conversation_id === conversation.id &&
				pendingDraft.status === "pending" &&
				pendingDraft.content ? (
					<aside className="mb-2 max-h-24 overflow-y-auto rounded-lg border px-3 py-2 text-xs">
						<div className="font-medium text-muted-foreground">
							{tDrafts("gbAgentDraftPending")}
						</div>
						<p className="whitespace-pre-wrap break-words">
							{pendingDraft.content}
						</p>
					</aside>
				) : null}
				{hasPendingSends ? (
					<div className="mb-2 text-xs text-muted-foreground">
						{t("sendingMessages", { count: pendingSends.length })}
					</div>
				) : null}
				{visibleSendErrors.failedSends.length > 0 ? (
					<div className="mb-2 space-y-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
						{visibleSendErrors.failedSends.map((failed) => (
							<div
								className="flex items-center gap-2"
								key={failed.request.localMessageId}
							>
								<span className="min-w-0 flex-1 truncate">
									{failed.message}
								</span>
								<Button
									className="h-7 px-2 text-xs"
									onClick={() => retryPendingSend(failed.request)}
									type="button"
									variant="outline"
								>
									{t("retry")}
								</Button>
							</div>
						))}
					</div>
				) : null}
				{visibleSendErrors.statusError ? (
					<div className="mb-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
						{visibleSendErrors.statusError}
					</div>
				) : null}
				{!isWebsiteWidgetConversation ? (
					<>
						<input
							id="inbox-mobile-attachment-upload"
							name="inbox-mobile-attachment-upload"
							ref={fileInputRef}
							type="file"
							multiple
							accept="image/jpeg,image/png,image/webp,image/gif,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,video/mp4"
							className="hidden"
							onChange={(e) => {
								const picked = Array.from(e.target.files ?? []);
								if (picked.length > 0) addFiles(picked);
								e.target.value = "";
							}}
						/>
						<AttachmentStrip
							attachments={attachments}
							onRemove={removeAttachment}
							onRetry={retryAttachment}
							disabled={false}
							warnOverLimit={warnOverLimit}
							statusById={attachmentStatus}
							className="mb-2"
						/>
					</>
				) : null}
				<div className="flex items-start gap-2">
					{!isWebsiteWidgetConversation ? (
						<Button
							variant="ghost"
							size="icon"
							type="button"
							className="size-8 shrink-0 text-muted-foreground hover:text-foreground"
							title={t("attach")}
							aria-label={t("attach")}
							onClick={() => fileInputRef.current?.click()}
						>
							<PaperclipIcon className="size-4" />
						</Button>
					) : null}
					<EmojiPicker
						className="size-8"
						onSelect={(emoji) => {
							// BORD-1001: inserting an emoji is composing a reply just as much
							// as typing a letter — route it through the same auto-pause path so
							// an emoji-only reply still silences the robot.
							const nextValue = draft + emoji;
							onDraftChange(nextValue);
							notifyComposerTyping(conversation.id, nextValue);
						}}
					/>
					<Textarea
						id="inbox-mobile-message-composer"
						name="inbox-mobile-message-composer"
						onChange={(event) => {
							const nextValue = event.target.value;
							onDraftChange(nextValue);
							// BORD-1001: mobile parity with the desktop composer — stop any
							// in-flight GBCA draft generation on the operator's keystroke
							// (this ran only via the pause path before, so it was skipped
							// whenever the conversation was already paused or latched), then
							// persist Pause Robot.
							if (nextValue.trim()) {
								cancelGbAgentDraftRun(conversation.id);
							}
							notifyComposerTyping(conversation.id, nextValue);
							notifyTyping();
						}}
						onKeyDown={(e) => {
							const action = resolveComposerKeyAction(
								{
									key: e.key,
									shiftKey: e.shiftKey,
									ctrlKey: e.ctrlKey,
									metaKey: e.metaKey,
								},
								sendMode,
							);
							if (action === "send") {
								e.preventDefault();
								void handleSend("freeform");
							}
						}}
						onPaste={(e) => {
							// BORD-349: accept pasted files (primarily iOS/Android
							// share-sheet → clipboard flows). Drag-drop is skipped
							// on mobile as it's inconsistent across browsers.
							const items = e.clipboardData?.items;
							if (!items) return;
							const files = extractFilesFromClipboard(items);
							if (files.length === 0) return;
							if (isWebsiteWidgetConversation) return;
							e.preventDefault();
							addFiles(files);
						}}
						placeholder={
							attachments.length > 0
								? t("optionalCaptionPlaceholder")
								: t("composePlaceholder")
						}
						value={draft}
						onBlur={flushPendingInboxDraftWrites}
						className="flex-1 resize-none text-sm"
						rows={2}
					/>
				</div>
				<div className="mt-2 flex items-center gap-2">
					{!isWebsiteWidgetConversation ? (
						<SendModeHint mode={sendMode} onToggle={toggleSendMode} />
					) : null}
					<div className="ml-auto flex items-center gap-2">
						{!isWebsiteWidgetConversation ? (
							<Select
								onValueChange={setSelectedTemplateId}
								value={selectedTemplateId}
							>
								<SelectTrigger className="h-8 w-[130px] bg-background text-xs">
									<SelectValue placeholder={t("noTemplate")} />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value={NO_TEMPLATE_VALUE}>
										{t("noTemplate")}
									</SelectItem>
									{templates.map((template) => (
										<SelectItem key={template.id} value={template.id}>
											{template.name} · {template.locale}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						) : null}
						<Button
							size="sm"
							variant="outline"
							disabled={!draft.trim() && attachments.length === 0}
							onClick={() => void handleSend("freeform")}
							className="gap-1"
						>
							<SendIcon className="size-3.5" />
							{t("send")}
						</Button>
						{!isWebsiteWidgetConversation ? (
							<Button
								size="sm"
								disabled={
									!draft.trim() || selectedTemplateId === NO_TEMPLATE_VALUE
								}
								onClick={() => void handleSend("template")}
								className="gap-1"
							>
								<ShieldCheckIcon className="size-3.5" />
								{t("template")}
							</Button>
						) : null}
					</div>
				</div>
			</div>
		</div>
	);
};

export const ContactInfoPane = ({
	conversation,
	gbTravioClientContextEnabled,
	onBack,
	wildixClickToCallEnabled = false,
}: {
	conversation: Conversation;
	gbTravioClientContextEnabled: boolean;
	onBack: () => void;
	wildixClickToCallEnabled?: boolean;
}) => {
	const t = useTranslations("inbox.mobile.contact");
	const locale = useLocale();
	const isGroupConversation = conversation.isGroup === true;
	const currencyFormatter = useMemo(
		() =>
			new Intl.NumberFormat(locale, {
				style: "currency",
				currency: "USD",
				maximumFractionDigits: 0,
			}),
		[locale],
	);

	return (
		<div className="flex h-full flex-col">
			{/* Header */}
			<div className="flex items-center gap-2 border-b border-border px-3 py-2 shrink-0">
				<button
					type="button"
					onClick={onBack}
					className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
					aria-label={t("backToConversation")}
				>
					<ArrowLeftIcon className="size-5" />
				</button>
				<span className="text-sm font-semibold">{t("title")}</span>
			</div>

			<ScrollArea className="flex-1">
				<div className="space-y-4 p-4">
					<section className="space-y-1">
						<div className="text-sm font-medium">{t("profile")}</div>
						<div className="text-sm text-muted-foreground">
							{conversation.contact.name}
						</div>
						{wildixClickToCallEnabled &&
						!isGroupConversation &&
						conversation.contact.phoneNumber ? (
							<WildixClickToCallPhoneNumber
								className="h-auto gap-1 px-0 py-0 text-sm text-muted-foreground hover:bg-transparent hover:text-foreground"
								conversationId={conversation.id}
								displayName={conversation.contact.name}
								enabled={wildixClickToCallEnabled}
								phoneNumber={conversation.contact.phoneNumber}
							/>
						) : (
							<div className="text-sm text-muted-foreground">
								{conversation.contact.phoneNumber}
							</div>
						)}
						<div className="text-sm text-muted-foreground">
							{conversation.contact.email ?? t("noEmail")}
						</div>
						<div className="text-sm text-muted-foreground">
							{t("subscriberStatus", {
								status: conversation.contact.subscriberStatus,
							})}
						</div>
					</section>

					{conversation.contactContextRows &&
					conversation.contactContextRows.length > 0 ? (
						<>
							<Separator />
							<ContactContextRowsCard
								rows={conversation.contactContextRows}
								title={t("attributes")}
							/>
						</>
					) : null}

					{gbTravioClientContextEnabled &&
					!isGroupConversation &&
					conversation.clientContext ? (
						<>
							<Separator />
							<CampaignClientContextCard context={conversation.clientContext} />
						</>
					) : null}

					<Separator />

					<section className="grid grid-cols-2 gap-3">
						<div className="rounded-lg border border-border/70 p-3">
							<div className="text-xs text-muted-foreground">{t("orders")}</div>
							<div className="text-xl font-semibold">
								{conversation.contact.totalOrders}
							</div>
						</div>
						<div className="rounded-lg border border-border/70 p-3">
							<div className="text-xs text-muted-foreground">{t("ltv")}</div>
							<div className="text-xl font-semibold">
								{currencyFormatter.format(conversation.contact.lifetimeValue)}
							</div>
						</div>
					</section>

					<Separator />

					<section className="space-y-2">
						<div className="text-sm font-medium">{t("tags")}</div>
						<div className="flex flex-wrap gap-2">
							{conversation.tags.map((tag) => (
								<span
									key={tag.id}
									className="rounded-full border border-border/70 px-2 py-1 text-xs text-muted-foreground"
								>
									{tag.label}
								</span>
							))}
						</div>
					</section>

					<Separator />

					<section className="space-y-3">
						<div className="text-sm font-medium">{t("notes")}</div>
						{conversation.notes.map((note) => (
							<div
								key={note.id}
								className="rounded-xl border border-border/70 p-3"
							>
								<div className="text-xs text-muted-foreground">
									{note.authorName} · {formatDateTime(note.createdAt)}
								</div>
								<div className="mt-2 text-sm leading-6">{note.body}</div>
							</div>
						))}
					</section>
				</div>
			</ScrollArea>
		</div>
	);
};

// ── Main mobile layout ────────────────────────────────────────────────

export const InboxMobileLayout = ({
	conversations,
	workspaceSelection,
	pendingDraft,
	templates,
	currentOperator,
	flowResponseBubbleEnabled = true,
	gbTravioClientContextEnabled = false,
	wildixClickToCallEnabled = false,
	onSearchSelectConversation,
	onHydrateConversationDetail,
	onConversationAction,
	onRobotPauseChange,
	gbAgentAccessAllowed = false,
}: {
	conversations: Conversation[];
	// An exact handoff shares selection (and draft reads) with the workspace,
	// even when the thread is absent from the filtered mobile list.
	workspaceSelection?: {
		conversation: Conversation | null;
		onSelect: (id: string) => void;
	};
	pendingDraft?: PendingDraft;
	templates: Template[];
	currentOperator?: { id: string; name: string } | null;
	flowResponseBubbleEnabled?: boolean;
	gbTravioClientContextEnabled?: boolean;
	wildixClickToCallEnabled?: boolean;
	onSearchSelectConversation?: (id: string) => void;
	onHydrateConversationDetail?: (id: string) => void;
	onConversationAction?: (
		conversationId: string,
		next: import("./inbox/conversation-actions-menu").ConversationActionsState,
	) => void;
	onRobotPauseChange?: (
		conversationId: string,
		next: string | null,
		meta?: {
			readonly source?: "optimistic" | "confirmed" | "rollback";
			readonly preserveComposer?: boolean;
		},
	) => void;
	gbAgentAccessAllowed?: boolean;
}) => {
	const t = useTranslations("inbox.mobile");
	const [localSelectedId, setSelectedId] = useState(conversations[0]?.id ?? "");
	const selectedId = workspaceSelection
		? (workspaceSelection.conversation?.id ?? "")
		: localSelectedId;
	const [activePane, setActivePane] = useState<Pane>(
		workspaceSelection?.conversation ? "detail" : "list",
	);
	// Only operator text survives a thread switch. The keyed detail owns files,
	// template selection, errors and retries, never the next recipient's state.
	const [drafts, setDrafts] = useState(
		() => new Map<string, { text: string }>(),
	);
	const [unreadOnly, setUnreadOnly] = useState(false);
	const [unrespondedOnly, setUnrespondedOnly] = useState(false);
	const [localMessagesByConversation, setLocalMessagesByConversation] =
		useState<Record<string, readonly Message[]>>({});

	const conversation = workspaceSelection
		? workspaceSelection.conversation
		: (conversations.find((c) => c.id === selectedId) ?? conversations[0]);
	const conversationId = conversation?.id;
	const draft = conversationId ? drafts.get(conversationId) : undefined;
	const handleDraftChange = useCallback(
		(text: string) => {
			if (!conversationId) return;
			setDrafts((current) => {
				// A batch can finish after switching away and back. Only clear the
				// submitted revision, not a later edit (even one with identical text).
				if (!text && current.get(conversationId) !== draft) return current;
				const next = new Map(current);
				if (text) next.set(conversationId, { text });
				else next.delete(conversationId);
				return next;
			});
		},
		[conversationId, draft],
	);
	const selectedConversation = useMemo(() => {
		if (!conversation) return null;
		const serverMessageIds = new Set(
			conversation.messages.map((message) => message.id),
		);
		const localMessages = (
			localMessagesByConversation[conversation.id] ?? []
		).filter((message) => !serverMessageIds.has(message.id));
		return {
			...conversation,
			messages:
				localMessages.length > 0
					? [...conversation.messages, ...localMessages].sort(
							(a, b) =>
								new Date(a.createdAt).getTime() -
								new Date(b.createdAt).getTime(),
						)
					: conversation.messages,
		};
	}, [conversation, localMessagesByConversation]);

	const handleSelect = useCallback(
		(id: string) => {
			if (workspaceSelection) workspaceSelection.onSelect(id);
			else setSelectedId(id);
			setActivePane("detail");
		},
		[workspaceSelection],
	);

	const handleOpenContact = useCallback(() => {
		if (selectedConversation) {
			void onHydrateConversationDetail?.(selectedConversation.id);
		}
		setActivePane("contact");
	}, [onHydrateConversationDetail, selectedConversation]);

	const handleBack = useCallback(() => {
		setActivePane((prev) => {
			if (prev === "contact") return "detail";
			return "list";
		});
	}, []);

	const handleOptimisticMessage = useCallback(
		(conversationId: string, message: Message, replaceMessageId?: string) => {
			setLocalMessagesByConversation((current) => ({
				...current,
				[conversationId]: [
					...(current[conversationId] ?? []).filter(
						(existing) =>
							existing.id !== message.id && existing.id !== replaceMessageId,
					),
					message,
				],
			}));
		},
		[],
	);

	const handleAcceptedMessage = useCallback(
		(
			conversationId: string,
			localMessageId: string,
			serverMessage: Message,
		) => {
			setLocalMessagesByConversation((current) => ({
				...current,
				[conversationId]: [
					...(current[conversationId] ?? []).filter(
						(message) =>
							message.id !== localMessageId && message.id !== serverMessage.id,
					),
					serverMessage,
				],
			}));
		},
		[],
	);

	const handleFailedMessage = useCallback(
		(conversationId: string, localMessageId: string) => {
			setLocalMessagesByConversation((current) => ({
				...current,
				[conversationId]: (current[conversationId] ?? []).map((message) =>
					message.id === localMessageId
						? { ...message, deliveryStatus: "failed" as const }
						: message,
				),
			}));
		},
		[],
	);

	const handleSent = useCallback(() => {
		// Parent (InboxWorkspace) owns realtime refresh; we rely on that.
	}, []);

	return (
		<div className="flex h-full w-full overflow-hidden relative">
			{/* Conversation List Pane */}
			<div
				className={cn(
					"absolute inset-0 transition-transform duration-300 ease-in-out bg-background",
					activePane === "list" ? "translate-x-0" : "-translate-x-full",
				)}
			>
				<ConversationListPane
					conversations={conversations}
					selectedId={selectedId}
					onSelect={handleSelect}
					onSearchSelectConversation={onSearchSelectConversation}
					unreadOnly={unreadOnly}
					onUnreadToggle={setUnreadOnly}
					unrespondedOnly={unrespondedOnly}
					onUnrespondedToggle={setUnrespondedOnly}
				/>
			</div>

			{/* Conversation Detail Pane */}
			<div
				className={cn(
					"absolute inset-0 transition-transform duration-300 ease-in-out bg-background",
					activePane === "detail"
						? "translate-x-0"
						: activePane === "list"
							? "translate-x-full"
							: "-translate-x-full",
				)}
			>
				{selectedConversation ? (
					<ConversationDetailPane
						key={selectedConversation.id}
						conversation={selectedConversation}
						draft={draft?.text ?? ""}
						onDraftChange={handleDraftChange}
						pendingDraft={pendingDraft}
						onSent={handleSent}
						onBack={handleBack}
						onOpenContact={handleOpenContact}
						templates={templates}
						currentOperator={currentOperator ?? null}
						onAcceptedMessage={handleAcceptedMessage}
						onFailedMessage={handleFailedMessage}
						onConversationAction={onConversationAction ?? (() => undefined)}
						onRobotPauseChange={onRobotPauseChange}
						gbAgentAccessAllowed={gbAgentAccessAllowed}
						onOptimisticMessage={handleOptimisticMessage}
						flowResponseBubbleEnabled={flowResponseBubbleEnabled}
					/>
				) : (
					<EmptyState
						icon={InboxIcon}
						title={t("emptyDetail.title")}
						description={t("emptyDetail.description")}
						className="flex-1"
					/>
				)}
			</div>

			{/* Contact Info Pane */}
			<div
				className={cn(
					"absolute inset-0 transition-transform duration-300 ease-in-out bg-background",
					activePane === "contact" ? "translate-x-0" : "translate-x-full",
				)}
			>
				{selectedConversation ? (
					<ContactInfoPane
						conversation={selectedConversation}
						gbTravioClientContextEnabled={gbTravioClientContextEnabled}
						onBack={handleBack}
						wildixClickToCallEnabled={wildixClickToCallEnabled}
					/>
				) : null}
			</div>
		</div>
	);
};
