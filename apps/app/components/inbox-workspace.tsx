"use client";

// NOTE: AI draft banner (PendingDraft) in this component requires PR #307
// (feat/bord-192-agent-inbound) to be merged for the
// /api/conversations/[conversationId]/drafts, .../accept, .../reject
// routes to exist. Until merged the component fails gracefully (404 → no
// banner rendered) and realtime subscription simply stays empty.

import { createBrowserSupabaseClient } from "@repo/auth/client";
import type { ConversationLabel } from "@repo/database";
import { EmptyState } from "@repo/design-system/components/empty-state";
import { Button } from "@repo/design-system/components/ui/button";
import {
	ButtonGroup,
	ButtonGroupSeparator,
} from "@repo/design-system/components/ui/button-group";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@repo/design-system/components/ui/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@repo/design-system/components/ui/dropdown-menu";
import { useFeatureFlag } from "@repo/design-system/components/ui/feature-flags";
import { ScrollArea } from "@repo/design-system/components/ui/scroll-area";
import { Separator } from "@repo/design-system/components/ui/separator";
import { Textarea } from "@repo/design-system/components/ui/textarea";
import { ConversationStatusBadge } from "@repo/design-system/components/whatsapp/conversation-status-badge";
import { LinkifiedText } from "@repo/design-system/components/whatsapp/linkified-text";
import { ServiceWindowBadge } from "@repo/design-system/components/whatsapp/service-window-badge";
import { cn } from "@repo/design-system/lib/utils";
import type {
	ChannelSettingsSummary,
	Conversation,
	Message,
	Template,
} from "@repo/domain";
import { isRobotPausedAt } from "@repo/domain";
import {
	type InboxRealtimeMessageEnvelope,
	subscribeToWorkspace as subscribeToWorkspaceBroadcast,
	workspaceChannelNames,
} from "@repo/realtime";
import {
	ArchiveIcon,
	CheckIcon,
	ChevronDownIcon,
	ClipboardIcon,
	ContactRoundIcon,
	CornerUpLeftIcon,
	EraserIcon,
	FileIcon,
	FileTextIcon,
	ImageIcon,
	InboxIcon,
	Info,
	KeyboardIcon,
	MessageSquarePlusIcon,
	PaperclipIcon,
	PencilIcon,
	SendIcon,
	SmileIcon,
	SparklesIcon,
	StickyNoteIcon,
	UsersRoundIcon,
	Volume1Icon,
	VolumeXIcon,
	XIcon,
} from "lucide-react";
import dynamic from "next/dynamic";
import { useTranslations } from "next-intl";
import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { useShallow } from "zustand/react/shallow";
import { useConversationCacheEffect } from "@/components/inbox/use-conversation-cache-effect";
import { useInboxIdleRefresh } from "@/components/inbox/use-inbox-idle-refresh";
import { cancelGbAgentDraftRun } from "@/hooks/use-gb-agent-draft-stream";
import { useInboxNotifications } from "@/hooks/use-inbox-notifications";
import { usePublishMargaretContext } from "@/hooks/use-publish-margaret-context";
import {
	type RealtimeConnectionStatus,
	useRealtimeKeepalive,
} from "@/hooks/use-realtime-keepalive";
import {
	extractConnectorDraftPreview,
	shouldRenderHandoffPreview,
} from "@/lib/connector-draft-preview";
import { formatDateTime } from "@/lib/format-date";
import { resolveGbAgentDraftGateMode } from "@/lib/gb-agent-draft-gates";
import {
	markInboxBootOnce,
	markInboxConversationOpenOncePerId,
	markInboxSelectionOncePerId,
	markInboxShellRenderedOnce,
	shouldReportInboxRenderModel,
} from "@/lib/inbox-boot-marks";
import {
	bridgeRealtimeBroadcastsToCache,
	captureBridgeDispatch,
	captureBridgeLruEvict,
	captureBridgeQueueDrop,
	getInboxCacheFlags,
	getInboxCacheLifecycleGeneration,
	getInboxCacheStore,
	isIndexedDBAvailable,
	type RealtimeCacheBridge,
	useLiveConversationMessages,
} from "@/lib/inbox-cache";
import { buildInboxChatClipboardJson } from "@/lib/inbox-copy-chat-export";
import { useInboxShortcuts } from "@/lib/inbox-keyboard-shortcuts";
import {
	bucketInboxPerformanceCount,
	captureInboxPerformance,
	getInboxPerformanceNow,
} from "@/lib/inbox-performance";
import {
	buildMsnPopupNotification,
	buildNotificationConversationForRealtimeCandidate,
	canNotifyOperatorForConversation,
	getInboundNotificationCandidateFromRealtimePayload,
} from "@/lib/msn-popup-notifications";
import { syncNotificationPrefsFromUserSettings } from "@/lib/notification-prefs";
import {
	groupTemplatesByCategory,
	isTemplateVisibleInInbox,
	templateSort,
} from "@/lib/template-organization";
import { useIsMobile } from "@/lib/use-media-query";
import { flushPendingInboxDraftWrites, useInboxStore } from "@/stores";
import {
	IDLE_RUN,
	useGbAgentDraftRunsStore,
} from "@/stores/gb-agent-draft-runs-store";
import type { InboxFilters } from "@/stores/inbox-store";
import {
	extractFilesFromClipboard,
	gateAttachmentFiles,
} from "./inbox/attachment-adapter";
import { scheduleIdleAudioWarmup } from "./inbox/audio-warmup-scheduler";
import { runBatchSend } from "./inbox/batch-send";
import type { ConversationActionsState } from "./inbox/conversation-actions-menu";
import {
	type InboxConversationTab,
	readPersistedInboxTabs,
	removeInboxConversationTab,
	upsertInboxConversationTab,
	writePersistedInboxTabs,
} from "./inbox/conversation-tabs";
import { DropZoneOverlay } from "./inbox/drop-zone-overlay";
import {
	chunkConversationIds,
	isInboxRealtimeDeltaApplyEnabled,
	isInboxRefreshChunkingEnabled,
	isInboxWakeSkipWhenHealthyEnabled,
	REALTIME_REFRESH_DEBOUNCE_MS,
	resolveRefreshQueueDelay,
} from "./inbox/inbox-perf-flags";
import {
	applyBroadRefreshKeepingNewerRows,
	createDraftsResyncScheduler,
	type DraftsResyncScheduler,
} from "./inbox/inbox-refresh-sync";

// BORD-FCP phase 1: code-split heavy, conditionally-visible leaves out of the
// eager /inbox bundle. EmojiPicker drags in the full emoji-data table (~1.4k
// lines); the lightbox and new-conversation dialog only matter after a user
// interaction. `ssr: false` is safe — none of them contribute to the
// server-rendered shell. The loading placeholder mirrors the picker's real
// trigger button so there is no layout shift while the chunk loads.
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
				className="size-7 shrink-0 text-muted-foreground"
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

// Only visible after the "new conversation" action; kept out of first paint.
const NewConversationDialog = dynamic(
	() =>
		import("./inbox/new-conversation-dialog").then(
			(m) => m.NewConversationDialog,
		),
	{ ssr: false },
);

// BORD-995 shell-first: keep list/shell on the critical path; defer selected-
// thread chrome, bio/contact cards, template dialog, pickers, and GBCA leaves
// so the first JS parse/commit does not pay for panels that paint after
// selection (or never, for empty inbox). Types stay static where needed.
const ContactAvatarEditor = dynamic(
	() => import("./contact-avatar-editor").then((m) => m.ContactAvatarEditor),
	{ ssr: false },
);
const ConversationAssign = dynamic(
	() => import("./conversation-assign").then((m) => m.ConversationAssign),
	{ ssr: false },
);
const ConversationNotes = dynamic(
	() => import("./conversation-notes").then((m) => m.ConversationNotes),
	{ ssr: false },
);
const ConversationActionsMenu = dynamic(
	() =>
		import("./inbox/conversation-actions-menu").then(
			(m) => m.ConversationActionsMenu,
		),
	{ ssr: false },
);
const ConversationTabs = dynamic(
	() => import("./inbox/conversation-tabs").then((m) => m.ConversationTabs),
	{ ssr: false },
);
const CampaignClientContextCard = dynamic(
	() =>
		import("./inbox/campaign-client-context-card").then(
			(m) => m.CampaignClientContextCard,
		),
	{ ssr: false },
);
const ContactContextRowsCard = dynamic(
	() =>
		import("./inbox/contact-context-rows-card").then(
			(m) => m.ContactContextRowsCard,
		),
	{ ssr: false },
);
const CtwaAttributionCard = dynamic(
	() =>
		import("./inbox/ctwa-attribution-card").then((m) => m.CtwaAttributionCard),
	{ ssr: false },
);
const CtwaInlineAttributionCard = dynamic(
	() =>
		import("./inbox/ctwa-inline-attribution").then(
			(m) => m.CtwaInlineAttributionCard,
		),
	{ ssr: false },
);
const PauseRobotControl = dynamic(
	() => import("./inbox/pause-robot-control").then((m) => m.PauseRobotControl),
	{ ssr: false },
);
const GbAgentDraftStatusIndicator = dynamic(
	() =>
		import("./inbox/gb-agent-draft-status-indicator").then(
			(m) => m.GbAgentDraftStatusIndicator,
		),
	{ ssr: false },
);
const GbAgentDraftWithMeAction = dynamic(
	() =>
		import("./inbox/gb-agent-draft-with-me-action").then(
			(m) => m.GbAgentDraftWithMeAction,
		),
	{ ssr: false },
);
const GbAgentHandoffPreviewCard = dynamic(
	() =>
		import("./inbox/gb-agent-handoff-preview-card").then(
			(m) => m.GbAgentHandoffPreviewCard,
		),
	{ ssr: false },
);
const MsnPopupNotificationCard = dynamic(
	() =>
		import("./inbox/msn-popup-notification").then(
			(m) => m.MsnPopupNotificationCard,
		),
	{ ssr: false },
);
const LabelPicker = dynamic(
	() => import("./label-picker").then((m) => m.LabelPicker),
	{ ssr: false },
);
const ReplyPicker = dynamic(
	() => import("./reply-picker").then((m) => m.ReplyPicker),
	{ ssr: false },
);
const ShortcutHelp = dynamic(
	() => import("./shortcut-help").then((m) => m.ShortcutHelp),
	{ ssr: false },
);
const SLAIndicator = dynamic(
	() => import("./sla-indicator").then((m) => m.SLAIndicator),
	{ ssr: false },
);
const TemplateVariablesDialog = dynamic(
	() =>
		import("./template-variables-dialog").then(
			(m) => m.TemplateVariablesDialog,
		),
	{ ssr: false },
);
const WildixClickToCallPhoneNumber = dynamic(
	() =>
		import("./wildix-click-to-call-phone-number").then(
			(m) => m.WildixClickToCallPhoneNumber,
		),
	{ ssr: false },
);

import type { GbAgentInboxAccess } from "@/lib/gb-agent-inbox-access";
import { InboxConnectionBanner } from "./inbox/inbox-connection-banner";
import {
	INBOX_COMPOSER_CLASS,
	INBOX_CONTACT_PANE_CLASS,
	INBOX_CONTACT_SCROLL_REGION_CLASS,
	INBOX_MESSAGE_DATE_SEPARATOR_CLASS,
	INBOX_MESSAGES_SCROLL_REGION_CLASS,
	INBOX_PANE_RESIZER_CLASS,
	INBOX_THREAD_COLUMN_CLASS,
	INBOX_VIEWPORT_SHELL_CLASS,
	INBOX_WORKSPACE_BODY_CLASS,
} from "./inbox/layout-classes";
import { buildMessageRenderModel } from "./inbox/media-grouping";
import {
	FlowResponseBubble,
	MessageBubble,
	sameRun,
} from "./inbox/message-bubble";
import { MediaGrid } from "./inbox/message-media";
import { PresenceIndicator } from "./inbox/presence-indicator";
import {
	getThreadItemKey,
	shouldRenderVirtualizedThread,
} from "./inbox/scroll-helpers";
import {
	buildOptimisticMessage,
	createLocalMessageId,
	getVisiblePendingSendErrors,
	markPendingSendAccepted,
	markPendingSendFailed,
	type PendingSendError,
	type PendingSendPayload,
	type PendingSendRequest,
	sendPendingMessage,
} from "./inbox/send-queue";
import { InboxThreadMessageList } from "./inbox/thread-message-list";
import { useComposerAmber } from "./inbox/use-composer-amber";
import { useComposerAutoPause } from "./inbox/use-composer-auto-pause";
import {
	OperatorTypingIndicator,
	useOperatorTyping,
} from "./inbox/use-operator-typing";
import { resolveComposerKeyAction, useSendMode } from "./inbox/use-send-mode";
import { InboxMobileLayout } from "./inbox-mobile-layout";
import { InboxSidebar } from "./inbox-sidebar";
import {
	applyRealtimeMessageToConversations,
	applyRealtimeStatusToConversations,
	buildInboxConversationTab,
	buildMessageFromRealtimeRecord,
	DEFAULT_INBOX_PAGE_SIZE,
	deriveConversationCursorFrontier,
	deriveInboxTitleUnreadCount,
	dropMessagesBefore,
	formatCurrency,
	getConversationIdFromMessageRecord,
	getInboxVisibleConversations,
	getSelectedPendingDrafts,
	hasDuplicateOutboundMessageBody,
	hasMoreInitialInboxConversations,
	INBOX_KEYSET_PAGE_SIZE,
	type InboxConversationCursor,
	MAX_KEYSET_LOAD_MORE_CHAIN,
	mergeConversations,
	mergeMessagesPreservingLocal,
	NO_TEMPLATE_VALUE,
	notifyForInboundMessageRecord,
	type PendingDraft,
	pageContainsUnseenConversation,
	resolveInboxSelectedConversation,
	resolveSelectedConversationAfterFilterChange,
	resolveSelectedThreadMessages,
	shouldClearComposerOnRobotPause,
	shouldClearDisappearedSeededDraft,
	shouldClearStaleComposerSeed,
	shouldRefreshSelectedConversation,
	withLocalInboxActivity,
} from "./inbox-workspace-helpers";
import type { SearchHitSelection } from "./message-search";
import type { SavedReplyContext } from "./reply-picker";
import {
	DEFAULT_TRAVEL_SLASH_SHORTCUTS,
	filterSlashShortcuts,
	getSlashShortcutQuery,
	renderSlashShortcutBody,
	resolveSlashShortcutKeyAction,
	type SlashShortcut,
	shouldOpenSlashShortcutMenu,
} from "./slash-shortcuts";

// ── Pure helpers extracted to inbox-workspace-helpers.ts (phase 1) ────────
// Backward-compat re-export: tests and sibling components import these
// symbols from "./inbox-workspace"; keep that contract intact.
export * from "./inbox-workspace-helpers";

/** The parts of the saved user settings the inbox reads on mount. */
export interface InboxInitialPreferences {
	readonly inbox?: InboxFilters;
	readonly notifications?: {
		readonly popupEnabled?: boolean;
		readonly soundEnabled?: boolean;
		readonly soundVariant?: string;
		readonly visualEnabled?: boolean;
	};
}

// Frontend audit #2: how long the mount catch-up waits for the realtime
// list channels to report SUBSCRIBED before it runs anyway.
const MOUNT_CATCH_UP_FALLBACK_MS = 5_000;

export const InboxWorkspace = ({
	initialConversations,
	templates,
	workspaceId,
	channels = [],
	currentOperator,
	initialConversationId,
	initialContactId,
	shouldStartContactConversation = false,
	flowResponseBubbleEnabled = true,
	gbTravioClientContextEnabled = false,
	wildixClickToCallEnabled = false,
	initialGbAgentAccess,
	initialPreferences,
}: {
	initialConversations: Conversation[];
	templates: Template[];
	workspaceId?: string;
	channels?: readonly ChannelSettingsSummary[];
	currentOperator?: { id: string; name: string };
	initialConversationId?: string;
	initialContactId?: string;
	shouldStartContactConversation?: boolean;
	flowResponseBubbleEnabled?: boolean;
	gbTravioClientContextEnabled?: boolean;
	wildixClickToCallEnabled?: boolean;
	// BORD-PERF (a2): GB-Agent UI gate resolved in the inbox page SSR. When
	// provided, the mount-effect refetch of /api/inbox/gb-agent/access is
	// skipped — the control paints on first commit with no client waterfall.
	initialGbAgentAccess?: GbAgentInboxAccess;
	// Frontend audit #8: the operator's saved preferences, read by the page in
	// the same request as AppShell's profile. When provided, the mount-time
	// GET /api/user/settings is skipped.
	initialPreferences?: InboxInitialPreferences;
}) => {
	// BORD-626 / BORD-628: useIsMobile() returns false during SSR and resolves
	// to the real value only after the first useEffect fires on the client.
	// If we branch the JSX tree on isMobile before hydration completes, React
	// compares the server-rendered desktop DOM against a mobile tree and throws
	// a hydration mismatch (BORD-626) which in turn causes removeChild crashes
	// (BORD-628). Fix: treat isMobile as false until the component has mounted
	// so the first client paint always matches the SSR output.
	const isMobileRaw = useIsMobile();
	const [mounted, setMounted] = useState(false);
	// BORD-995: once-per-page-view / once-per-selection RUM boot marks.
	const shellRenderedRef = useRef(false);
	const listRenderedRef = useRef(false);
	const conversationOpenIdRef = useRef<string | null>(null);
	const threadShellRenderedIdRef = useRef<string | null>(null);
	useEffect(() => {
		setMounted(true);
		// DIAGNOSTIC (BORD-FCP): emit time-from-navigation-start to inbox
		// hydration/first-commit. performance.now() in a mount effect is measured
		// from navigationStart, so this is the client-side "time to interactive
		// shell". Compared against the Web-Vitals FCP for the same page view, it
		// disambiguates a REAL ~30s main-thread block (this mark is also ~30s)
		// from a backgrounded-tab FCP inflation artifact (this mark is small
		// while FCP reads tens of seconds). Forwarded to RUM via total_ms.
		captureInboxPerformance("inbox_mount", {
			total_ms: Math.round(getInboxPerformanceNow()),
		});
		// First commit of workplace shell + visibility/longtask companions.
		markInboxShellRenderedOnce(shellRenderedRef);
	}, []);
	const isMobile = mounted && isMobileRaw;
	const [inboxSidebarWidth, setInboxSidebarWidth] = useState(340);
	const t = useTranslations("inbox.workspace");
	const buildConversationTab = useCallback(
		(conversation: Conversation) =>
			buildInboxConversationTab(conversation, {
				conversationFallbackName: t("conversationTabs.fallbackName"),
				groupFallbackName: t("groups.fallbackName"),
				participantCount: (count) => t("groups.participantCount", { count }),
			}),
		[t],
	);
	const handoffPreviewFeatureFlagEnabled = useFeatureFlag(
		"inbox.gbAgentHandoffPreview",
	);
	const draftReviewCardFeatureFlagEnabled = useFeatureFlag(
		"inbox.gbAgentDraftReviewCard",
	);
	const [
		gbAgentHumanReviewPreviewAllowed,
		setGbAgentHumanReviewPreviewAllowed,
	] = useState(initialGbAgentAccess?.humanReview ?? false);
	const [gbAgentAccessAllowed, setGbAgentAccessAllowed] = useState(
		initialGbAgentAccess?.anyAllowed ?? false,
	);
	const [selectedId, setSelectedId] = useState(
		initialConversationId &&
			initialConversations.some(
				(conversation) => conversation.id === initialConversationId,
			)
			? initialConversationId
			: (initialConversations[0]?.id ?? ""),
	);
	const [conversationTabs, setConversationTabs] = useState<
		readonly InboxConversationTab[]
	>(() => {
		const initialSelected = initialConversationId
			? initialConversations.find(
					(conversation) => conversation.id === initialConversationId,
				)
			: initialConversations[0];
		return initialSelected ? [buildConversationTab(initialSelected)] : [];
	});

	// BORD: persist open tabs per-workspace so they survive the inbox's frequent
	// self-refreshes / remounts (server-component refreshes, realtime re-renders,
	// plain F5). Hydrate once on mount: merge persisted tabs UNDER the current
	// initial tab, keeping order and capping length, then drop any tab whose
	// conversation isn't actually loaded (deleted/archived → no dead tabs).
	const tabsHydratedRef = useRef(false);
	useEffect(() => {
		if (tabsHydratedRef.current) return;
		tabsHydratedRef.current = true;
		if (!workspaceId) return;
		const persisted = readPersistedInboxTabs(workspaceId);
		if (persisted.length === 0) return;
		setConversationTabs((current) => {
			// Start from persisted order, then fold in any current tab (the
			// just-opened conversation) so it stays present and up to date.
			let merged: readonly InboxConversationTab[] = persisted;
			for (const tab of current) {
				merged = upsertInboxConversationTab(merged, tab);
			}
			return merged;
		});
	}, [workspaceId]);

	// Persist on every change (post-hydration). Cheap JSON write to localStorage.
	useEffect(() => {
		if (!workspaceId || !tabsHydratedRef.current) return;
		writePersistedInboxTabs(workspaceId, conversationTabs);
	}, [workspaceId, conversationTabs]);

	useEffect(() => {
		// BORD-PERF (a2): when the inbox page SSR already resolved the GB-Agent
		// gate (initialGbAgentAccess), state was initialized from it and there is
		// nothing to fetch — skip the mount waterfall entirely. The server still
		// re-validates robot_paused_until on every pause/action, so UI visibility
		// from the SSR value is safe for the lifetime of this page view. Only
		// fall back to the client fetch when the prop was not provided (legacy /
		// non-SSR mounts).
		if (initialGbAgentAccess) return;
		let cancelled = false;
		setGbAgentHumanReviewPreviewAllowed(false);
		setGbAgentAccessAllowed(false);
		void fetch("/api/inbox/gb-agent/access")
			.then(async (response) => {
				if (!response.ok) {
					return {
						humanReview: false,
						anyAllowed: false,
					};
				}
				const body = (await response.json().catch(() => ({}))) as {
					readonly modes?: {
						readonly draft_reply?: { readonly allowed?: boolean };
						readonly draft_with_me?: { readonly allowed?: boolean };
						readonly human_review_preview?: { readonly allowed?: boolean };
					};
				};
				const draftReply = body.modes?.draft_reply?.allowed === true;
				const draftWithMe = body.modes?.draft_with_me?.allowed === true;
				const humanReview = body.modes?.human_review_preview?.allowed === true;
				return {
					humanReview,
					anyAllowed: draftReply || draftWithMe || humanReview,
				};
			})
			.then((access) => {
				if (!cancelled) {
					setGbAgentHumanReviewPreviewAllowed(access.humanReview);
					setGbAgentAccessAllowed(access.anyAllowed);
				}
			})
			.catch(() => {
				if (!cancelled) {
					setGbAgentHumanReviewPreviewAllowed(false);
					setGbAgentAccessAllowed(false);
				}
			});
		return () => {
			cancelled = true;
		};
		// initialGbAgentAccess presence is decided once per page load (SSR);
		// when present we return early before any fetch.
	}, [initialGbAgentAccess]);
	const {
		dismissPopupNotification,
		onInboundMessage,
		popupNotification,
		prefs,
		setPrefs,
		warmAudio,
	} = useInboxNotifications(selectedId || null);
	const selectedConversationIdRef = useRef(selectedId);
	const searchSelectedConversationIdRef = useRef<string | null>(null);
	const [pendingSearchAnchor, setPendingSearchAnchor] =
		useState<SearchHitSelection | null>(null);
	// Tracks the previously selected conversation id so we can fire
	// mark-read when the operator moves away from a conversation.
	const prevSelectedIdRef = useRef<string>(selectedId);
	// Set by handleMarkUnread: leaving that chat must not mark it read again.
	const skipMarkReadOnLeaveRef = useRef<string | null>(null);
	// Slice 4 (B2): tracks the server-side draft id whose content was seeded into
	// each conversation's composer. Only when accept is invoked for that same
	// conversation+draft AND the composer text differs do we forward finalContent;
	// otherwise the composer may hold unrelated text and we let the RPC send the
	// stored draft body (sent_unmodified). Key by conversation so switching chats
	// cannot make a stale draft id affect an unrelated send.
	const editSeededDraftIdRef = useRef<Record<string, string | null>>({});
	const editSeededDraftContentRef = useRef<Record<string, string | null>>({});
	// BORD-1001: per-conversation "the operator typed while a Draft-with-me run
	// was in flight". Guards the ready-effect from overwriting operator text when
	// the run had already settled to `final` before the first keystroke (which
	// makes cancelGbAgentDraftRun a no-op, since it only cancels STREAMING runs).
	const typedSinceDraftStartRef = useRef<Record<string, boolean>>({});
	// The green pending-draft review card is now feature-flagged off by default,
	// so the normal composer Send button must still be able to accept the hidden
	// server-side draft. sendDraft is declared before acceptPendingDraft; bridge
	// them with a ref instead of moving a large block of hooks.
	const acceptSeededDraftRef = useRef<
		((draft: PendingDraft) => boolean | Promise<boolean>) | null
	>(null);
	const {
		getDraft,
		setDraft: storeDraft,
		clearDraft,
		setDraftSeed,
		clearDraftSeed,
		getDraftSeed,
		filters,
		setFilters,
		softDeletedMessageIds,
		softDeleteMessage,
	} = useInboxStore(
		// Frontend audit #7: only these fields (actions are stable), so a
		// write to another slice (drafts of other chats, pending assignments,
		// template picks) no longer re-renders the whole workspace. The open
		// conversation's draft has its own selector below.
		useShallow((state) => ({
			getDraft: state.getDraft,
			setDraft: state.setDraft,
			clearDraft: state.clearDraft,
			setDraftSeed: state.setDraftSeed,
			clearDraftSeed: state.clearDraftSeed,
			getDraftSeed: state.getDraftSeed,
			filters: state.filters,
			setFilters: state.setFilters,
			softDeletedMessageIds: state.softDeletedMessageIds,
			softDeleteMessage: state.softDeleteMessage,
		})),
	);
	// Per-conversation composer draft. MUST be a reactive Zustand selector keyed
	// on the reactive `selectedId` (not `selectedConversationIdRef.current`):
	// reading via the imperative `getDraft(ref)` does NOT subscribe to the
	// store, so switching conversations left the textarea showing the PREVIOUS
	// chat's text until an unrelated re-render recomputed it ("dragging"). The
	// selector re-renders both on conversation switch (selectedId changes) and
	// when this conversation's stored draft changes.
	const draft = useInboxStore((state) =>
		selectedId ? (state.drafts[selectedId] ?? "") : "",
	);
	// A row click changes the ref before the old textarea unmounts. Events
	// from that render must never be redirected to the incoming chat.
	const isRenderedChat = useCallback(
		() =>
			Boolean(selectedId) && selectedConversationIdRef.current === selectedId,
		[selectedId],
	);
	const setDraft = (text: string) => {
		if (!isRenderedChat()) return;
		const cid = selectedId;
		const seed = getDraftSeed(cid);
		if (!text.trim() || (seed && text !== seed.body)) {
			clearDraftSeed(cid);
		}
		storeDraft(cid, text);
	};
	// Staged threaded reply: the message the operator is replying to. Rendered
	// as a chip above the composer and sent to Meta as `context.message_id` on
	// the next freeform send. Cleared on send or when switching conversations.
	const [stagedReply, setStagedReply] = useState<Message | null>(null);
	// BORD-737 (Mode A): the composer turns amber when a GB-Agent draft_reply is
	// safely seeded into it (via the never-overwrite pending-draft seed path).
	// Keyed by conversation id; the first operator edit clears it. See
	// useComposerAmber for the full model + invariants.
	const {
		isAmber: composerAmber,
		markAmber: markComposerAmber,
		clearAmber: clearComposerAmber,
	} = useComposerAmber({
		conversationId: selectedConversationIdRef.current,
		draftText: draft,
	});
	const [draftWithMeInlineError, setDraftWithMeInlineError] = useState<
		string | null
	>(null);
	useEffect(() => {
		setDraftWithMeInlineError(null);
	}, [selectedId]);
	const handleDraftWithMeStart = useCallback(() => {
		const cid = selectedConversationIdRef.current;
		if (cid) {
			// BORD-1001: a fresh explicit Draft-with-me request re-opens the
			// composer to this run's result. Typing guidance BEFORE clicking is the
			// normal flow and must not block the result; only typing AFTER the run
			// started counts as the operator taking over.
			typedSinceDraftStartRef.current[cid] = false;
		}
		setDraftWithMeInlineError(null);
	}, []);
	const handleDraftWithMeReady = useCallback(
		(body: string) => {
			const cid = selectedConversationIdRef.current;
			if (!cid || !body.trim()) return;
			// BORD-1001: the operator started typing while this run was in flight —
			// they are writing their own reply, so the generated body must NOT
			// overwrite their text. cancelGbAgentDraftRun already stops a STREAMING
			// run, but a run that had already settled to `final` before the first
			// keystroke slips past it and this ready-effect would still fire. Drop
			// the body instead (it stays available in the run's trace/panel).
			if (typedSinceDraftStartRef.current[cid]) {
				return;
			}
			editSeededDraftIdRef.current[cid] = null;
			editSeededDraftContentRef.current[cid] = null;
			setDraftSeed(cid, {
				body,
				inboundMessageId:
					useGbAgentDraftRunsStore.getState().runs[cid]?.inboundMessageId ??
					null,
			});
			storeDraft(cid, body);
			markComposerAmber(cid);
			setDraftWithMeInlineError(null);
		},
		[storeDraft, setDraftSeed, markComposerAmber],
	);
	const handleDraftWithMeError = useCallback((message: string) => {
		setDraftWithMeInlineError(message);
	}, []);
	const withLocalMessageMetadata = useCallback(
		(message: Message): Message => {
			const deletedAt = softDeletedMessageIds[message.id];
			return deletedAt
				? { ...message, meta: { ...message.meta, deletedAt } }
				: message;
		},
		[softDeletedMessageIds],
	);
	const handleCopyMessage = useCallback(async (message: Message) => {
		if (!message.body.trim() || !navigator.clipboard?.writeText) return;
		await navigator.clipboard.writeText(message.body).catch(() => undefined);
	}, []);
	const handleReplyToMessage = useCallback((message: Message) => {
		const cid = selectedConversationIdRef.current;
		if (!cid) return;
		// Stage a real threaded reply; the composer shows a quote chip and the
		// next freeform send carries `context.message_id` to Meta.
		setStagedReply(message);
		const el = document.getElementById(
			"inbox-message-composer",
		) as HTMLTextAreaElement | null;
		el?.focus();
	}, []);
	const handleForwardMessage = useCallback(
		(message: Message) => {
			const cid = selectedConversationIdRef.current;
			if (!cid) return;
			editSeededDraftIdRef.current[cid] = null;
			editSeededDraftContentRef.current[cid] = null;
			clearDraftSeed(cid);
			storeDraft(cid, message.body);
		},
		[clearDraftSeed, storeDraft],
	);
	const handleReactToMessage = useCallback(
		(message: Message, reactionEmoji: string) => {
			const cid = selectedConversationIdRef.current;
			if (
				!cid ||
				message.direction !== "inbound" ||
				!message.providerMessageId
			) {
				return;
			}
			const localMessageId = createLocalMessageId();
			const optimisticReaction = buildOptimisticMessage({
				body: reactionEmoji,
				sendMode: "freeform",
				authorLabel: currentOperator?.name ?? "Operator",
				localMessageId,
			});
			setLocalConversations((current) =>
				current.map((conversation) =>
					conversation.id === cid
						? {
								...conversation,
								messages: [
									...conversation.messages,
									{
										...optimisticReaction,
										meta: {
											...optimisticReaction.meta,
											reactionEmoji,
											reactionTargetMessageId: message.id,
											reactionTargetProviderMessageId:
												message.providerMessageId,
											reactionTargetPreview: message.body,
										},
									},
								],
							}
						: conversation,
				),
			);
			void fetch(
				`/api/inbox/conversations/${encodeURIComponent(cid)}/messages`,
				{
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						body: reactionEmoji,
						sendMode: "reaction",
						clientMessageId: localMessageId,
						reactionTargetMessageId: message.id,
						reactionTargetProviderMessageId: message.providerMessageId,
						reactionEmoji,
					}),
				},
			).catch(() => undefined);
		},
		[currentOperator?.name],
	);
	const handleSoftDeleteMessage = useCallback(
		(message: Message) => {
			const cid = selectedConversationIdRef.current;
			softDeleteMessage(message.id);
			if (!cid) return;
			void fetch(
				`/api/inbox/conversations/${encodeURIComponent(cid)}/messages/${encodeURIComponent(message.id)}`,
				{ method: "DELETE" },
			).catch(() => undefined);
		},
		[softDeleteMessage],
	);
	const [selectedTemplateId, setSelectedTemplateId] =
		useState<string>(NO_TEMPLATE_VALUE);
	// BORD-PERF (BORD-995): SSR ships a slim template menu without `components`.
	// Cache the lazily-fetched components per template id so the dialog can
	// render variables without the heavy field in the boot payload, and so
	// re-opening the same template does not refetch.
	const [templateComponentsCache, setTemplateComponentsCache] = useState<
		Readonly<Record<string, readonly Record<string, unknown>[]>>
	>({});
	const [slashShortcuts, setSlashShortcuts] = useState<
		readonly SlashShortcut[]
	>(DEFAULT_TRAVEL_SLASH_SHORTCUTS);
	const [slashActiveIndex, setSlashActiveIndex] = useState(0);
	const [localConversations, setLocalConversations] =
		useState(initialConversations);
	const [hasMoreConversations, setHasMoreConversations] = useState(
		hasMoreInitialInboxConversations(initialConversations.length),
	);
	// Monotonic server-provided keyset cursor for the next "load more" page.
	// null means "no server page fetched yet" — the first keyset request seeds
	// its cursor from the loaded-rows frontier (so it continues after the SSR
	// snapshot). After that we page strictly by the server's nextCursor, which
	// only ever advances, so concurrent realtime inserts of older rows can't
	// rewind paging into an all-duplicate page. Reset to null on filter change.
	// v0.18.205: `tier` names the server order the cursor belongs to
	// ("main" / "unsorted" with INBOX_SORT_KEY=inbox_sort_at).
	const conversationCursorRef = useRef<InboxConversationCursor | null>(null);
	const [isLoadingMore, setIsLoadingMore] = useState(false);
	const [pendingSends, setPendingSends] = useState<
		readonly PendingSendRequest[]
	>([]);
	const [failedSends, setFailedSends] = useState<readonly PendingSendError[]>(
		[],
	);
	const [newConversationOpen, setNewConversationOpen] = useState(false);
	const [templateDialogOpen, setTemplateDialogOpen] = useState(false);
	const [reviewCloseDialogOpen, setReviewCloseDialogOpen] = useState(false);
	const [reviewCloseNote, setReviewCloseNote] = useState("");
	const [isReviewActionSubmitting, setIsReviewActionSubmitting] =
		useState(false);
	const [reviewActionError, setReviewActionError] = useState<string | null>(
		null,
	);
	const [sendError, setSendError] = useState<string | null>(null);
	const [_isRefreshingConversation, setIsRefreshingConversation] =
		useState(false);
	const [unreadOnly, setUnreadOnly] = useState(false);
	const [unrespondedOnly, setUnrespondedOnly] = useState(false);
	const groupsOnly = filters.groupsOnly;
	const setGroupsOnly = useCallback(
		(value: boolean) => setFilters({ groupsOnly: value }),
		[setFilters],
	);
	const [pendingDrafts, setPendingDrafts] = useState<readonly PendingDraft[]>(
		[],
	);
	const selectedPendingDrafts = useMemo(
		() => getSelectedPendingDrafts(pendingDrafts, selectedId),
		[pendingDrafts, selectedId],
	);
	// The row-level orange pending-draft tint is intentionally disabled until the
	// conversation list has a durable server-backed flag. The previous implementation
	// derived it from selectedPendingDrafts, so it only turned orange AFTER an
	// operator clicked/opened the chat — too late to be a useful list signal, and
	// visually confusing next to the real unread green state. Keep passing an empty
	// set so ConversationListRow remains ready for a future list-level signal.
	const pendingDraftConversationIds = useMemo(() => new Set<string>(), []);
	const visiblePendingDrafts = useMemo(
		() => (draftReviewCardFeatureFlagEnabled ? selectedPendingDrafts : []),
		[draftReviewCardFeatureFlagEnabled, selectedPendingDrafts],
	);
	// Conversations with unread inbound messages, used to green-highlight their
	// open tabs. The ACTIVE conversation is excluded — viewing it clears unread,
	// so its tab should never show the unread highlight. This keeps an unread
	// chat top-of-mind via its tab even after it sorts out of view in the list.
	const unreadTabConversationIds = useMemo(() => {
		const ids = new Set<string>();
		for (const conversation of localConversations) {
			if (
				conversation.id !== selectedId &&
				(conversation.unreadCount ?? 0) > 0
			) {
				ids.add(conversation.id);
			}
		}
		return ids;
	}, [localConversations, selectedId]);
	const [copyChatStatus, setCopyChatStatus] = useState<
		"copied" | "failed" | null
	>(null);
	const [workspaceLabels, setWorkspaceLabels] = useState<
		readonly ConversationLabel[]
	>([]);
	const [draftsEndpointMissing, setDraftsEndpointMissing] = useState(false);
	const [draftActionError, setDraftActionError] = useState<string | null>(null);
	const [rejectingDraftId, setRejectingDraftId] = useState<string | null>(null);
	const [rejectReason, setRejectReason] = useState<string>("");
	const [shortcutsHelpOpen, setShortcutsHelpOpen] = useState(false);
	const [detailTab, setDetailTab] = useState<"contact" | "notes">("contact");
	// v0.18.49: bio/contact details pane is hidden by default — operator opens it with the Info button in the conversation header.
	const [isContactPaneOpen, setIsContactPaneOpen] = useState(false);
	const isMountedRef = useRef(true);
	const refreshDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const pendingConversationRefreshIdsRef = useRef<Set<string>>(new Set());
	// BORD-1101: when the oldest id entered the refresh queue (chunking flag).
	const refreshQueueFirstAtRef = useRef<number | null>(null);
	// BORD-1101 (PR #1616 review B1): bounded resync of the open
	// conversation's pending drafts from realtime events and wake. Server-side
	// drafts are not broadcast and message_drafts is not in the realtime
	// publication. Created once; reads everything through refs.
	const draftsResyncRef = useRef<DraftsResyncScheduler | null>(null);
	draftsResyncRef.current ??= createDraftsResyncScheduler({
		getConversationId: () => selectedConversationIdRef.current || null,
		fetchDrafts: (conversationId) => {
			void fetchPendingDraftsRef.current(conversationId);
		},
	});
	const refreshInFlightCountRef = useRef(0);
	const latestRefreshRequestRef = useRef(0);
	const targetedRefreshSequenceRef = useRef(0);
	const latestTargetedRefreshStartedSeqRef = useRef<Map<string, number>>(
		new Map(),
	);
	const latestTargetedRefreshAppliedSeqRef = useRef<Map<string, number>>(
		new Map(),
	);
	const initialContactStartAttemptedRef = useRef(false);
	const preferencesLoadedRef = useRef(false);
	const lastSavedFiltersRef = useRef(JSON.stringify(filters));
	// Track when each conversation was last hydrated from SSR or a full
	// getConversationById fetch so we can skip the redundant mount-time refresh
	// for conversations that were already freshly loaded.
	const lastHydratedAtRef = useRef<Map<string, number>>(new Map());
	const composeRef = useRef<HTMLTextAreaElement | null>(null);
	const searchInputRef = useRef<HTMLInputElement | null>(null);
	const fileInputRef = useRef<HTMLInputElement | null>(null);
	const draftWithMeShortcutButtonRef = useRef<HTMLButtonElement | null>(null);

	// Mark the conversation the operator just left as read.
	// This fires AFTER selectedId has already changed so the operator is
	// on the new conversation — safe to update the previous one without
	// risking a filter-induced disappearance of the active conversation.
	useEffect(() => {
		const prev = prevSelectedIdRef.current;
		prevSelectedIdRef.current = selectedId;
		if (!prev || prev === selectedId) return;
		// Frontend audit #7: write the draft of the chat just left now instead
		// of after the debounce.
		flushPendingInboxDraftWrites();
		// Discard any staged reply when leaving a conversation — it belongs to
		// the message thread the operator just left.
		setStagedReply(null);
		if (skipMarkReadOnLeaveRef.current === prev) {
			skipMarkReadOnLeaveRef.current = null;
			return;
		}
		// Fire-and-forget: mark the conversation we just left as read.
		void fetch(
			`/api/inbox/conversations?ids=${prev}&markReadId=${prev}&envelopeOnly=1`,
			{ cache: "no-store" },
		)
			.then(async (res) => {
				if (!res.ok) return;
				const payload = (await res.json()) as {
					conversations?: Conversation[];
				};
				const updated = payload.conversations?.[0];
				if (!updated || !isMountedRef.current) return;
				setLocalConversations((current) =>
					mergeConversations(current, [updated]),
				);
			})
			.catch(() => {
				// Non-fatal — worst case conversation stays unread in local state.
			});
	}, [selectedId]);

	useEffect(() => {
		void fetch("/api/labels", { cache: "no-store" })
			.then(async (response) => {
				if (!response.ok) return;
				const payload = (await response.json()) as {
					labels?: ConversationLabel[];
				};
				setWorkspaceLabels(payload.labels ?? []);
			})
			.catch(() => setWorkspaceLabels([]));
	}, []);

	// Saved preferences win over the filters persisted in this browser. The
	// persisted filters are rehydrated asynchronously, so apply the saved ones
	// only after that, or the rehydration would overwrite them.
	const initialPreferencesRef = useRef(initialPreferences);
	useEffect(() => {
		let cancelled = false;
		let stopWaitingForHydration: (() => void) | undefined;
		const applyAfterHydration = (
			preferences: InboxInitialPreferences | undefined,
		) => {
			const apply = () => {
				if (cancelled) return;
				if (preferences) {
					setPrefs(syncNotificationPrefsFromUserSettings(preferences));
					if (preferences.inbox) {
						// Unchanged content keeps the same filters object
						// (frontend audit #2), so nothing refetches.
						setFilters(preferences.inbox);
						lastSavedFiltersRef.current = JSON.stringify(
							useInboxStore.getState().filters,
						);
					}
				}
				preferencesLoadedRef.current = true;
			};
			if (useInboxStore.persist.hasHydrated()) {
				apply();
				return;
			}
			stopWaitingForHydration = useInboxStore.persist.onFinishHydration(() =>
				apply(),
			);
		};
		// Frontend audit #8: AppShell already reads the profile (preferences
		// included) in this request, so the page passes them down.
		if (initialPreferencesRef.current) {
			applyAfterHydration(initialPreferencesRef.current);
			return () => {
				cancelled = true;
				stopWaitingForHydration?.();
			};
		}
		void fetch("/api/user/settings", { cache: "no-store" })
			.then(async (response) => {
				if (!response.ok) return undefined;
				const payload = (await response.json()) as {
					profile?: { preferences?: InboxInitialPreferences };
				};
				return payload.profile?.preferences;
			})
			.catch(() => undefined)
			.then((preferences) => applyAfterHydration(preferences));
		return () => {
			cancelled = true;
			stopWaitingForHydration?.();
		};
	}, [setFilters, setPrefs]);

	useEffect(() => {
		if (!preferencesLoadedRef.current) return;
		// Applying the saved preferences in a mount effect leaves this commit
		// with the filters from before them: skip that stale value, or the
		// saved preferences would be PATCHed straight back.
		if (filters !== useInboxStore.getState().filters) return;
		const serialized = JSON.stringify(filters);
		if (serialized === lastSavedFiltersRef.current) return;
		lastSavedFiltersRef.current = serialized;
		const handle = window.setTimeout(() => {
			void fetch("/api/user/settings", {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ preferences: { inbox: filters } }),
			});
		}, 500);
		return () => window.clearTimeout(handle);
	}, [filters]);

	// ── Attachment state ───────────────────────────────────────────────────
	const inboxTemplates = useMemo(
		() => templates.filter(isTemplateVisibleInInbox).sort(templateSort),
		[templates],
	);
	const inboxTemplateGroups = useMemo(
		() => groupTemplatesByCategory(inboxTemplates),
		[inboxTemplates],
	);
	// BORD-PERF (BORD-995): the SSR template menu is slim (no `components`).
	// When the template dialog opens for a selected template, lazily fetch its
	// components once and cache them. The dialog only renders variables from
	// components, so we never need the field until this point.
	useEffect(() => {
		if (!templateDialogOpen) return;
		if (selectedTemplateId === NO_TEMPLATE_VALUE) return;
		if (templateComponentsCache[selectedTemplateId]) return;
		const selected = inboxTemplates.find((t) => t.id === selectedTemplateId);
		if (!selected) return;
		let cancelled = false;
		void fetch(
			`/api/inbox/templates/${encodeURIComponent(selectedTemplateId)}/components`,
		)
			.then(async (res) => {
				if (!res.ok) return { components: [] };
				return (await res.json().catch(() => ({ components: [] }))) as {
					components?: readonly Record<string, unknown>[];
				};
			})
			.then((body) => {
				if (cancelled) return;
				setTemplateComponentsCache((prev) =>
					prev[selectedTemplateId]
						? prev
						: { ...prev, [selectedTemplateId]: body.components ?? [] },
				);
			})
			.catch(() => {
				// Best-effort: a components fetch failure leaves the dialog with the
				// menu-cached (empty) components — operator can retry by re-opening.
			});
		return () => {
			cancelled = true;
		};
	}, [
		templateDialogOpen,
		selectedTemplateId,
		templateComponentsCache,
		inboxTemplates,
	]);
	// The full template handed to the dialog: the slim menu entry merged with
	// its lazily-fetched components (when present). undefined when the selected
	// id is not in the visible menu (mirrors the previous `.find()` guard).
	const selectedTemplateWithComponents = useMemo(() => {
		if (selectedTemplateId === NO_TEMPLATE_VALUE) return undefined;
		const base = inboxTemplates.find((t) => t.id === selectedTemplateId);
		if (!base) return undefined;
		const components = templateComponentsCache[selectedTemplateId];
		return components ? { ...base, components } : base;
	}, [selectedTemplateId, inboxTemplates, templateComponentsCache]);
	// BORD-1163: the file, busy state and retry error belong to one selection
	// in one chat. Never persist File objects in the text draft store.
	type ComposerAttachment = {
		readonly selection: { readonly file: File; readonly key: number } | null;
		readonly uploading?: boolean;
		readonly error?: string;
	};
	const [attachmentsByChat, setAttachmentsByChat] = useState(
		() => new Map<string, ComposerAttachment>(),
	);
	const attachmentsRef = useRef(attachmentsByChat);
	const attachmentSequence = useRef(0);
	const updateAttachment = useCallback(
		(conversationId: string, value: ComposerAttachment | null) => {
			const next = new Map(attachmentsRef.current);
			if (value) next.set(conversationId, value);
			else next.delete(conversationId);
			// Invalidate stale callbacks synchronously, before React commits.
			attachmentsRef.current = next;
			setAttachmentsByChat(next);
		},
		[],
	);
	const attachment = attachmentsByChat.get(selectedId);
	const selection = attachment?.selection ?? null; // batches have no staged file
	const attachedFile = selection?.file ?? null;
	// Retire the native picker and buttons even when reselecting the same File.
	const attachmentKey = `${selectedId}:${selection?.key ?? ""}`;
	const isUploading = attachment?.uploading ?? false;
	// The live conversation ref is a veto, never the recipient of a captured file.
	const isCurrentSelection = useCallback(
		() =>
			isRenderedChat() && attachmentsRef.current.get(selectedId) === attachment,
		[selectedId, attachment, isRenderedChat],
	);
	const setAttachedFile = (file: File | null) => {
		if (!isCurrentSelection()) return;
		attachmentSequence.current += 1;
		updateAttachment(
			selectedId,
			file && { selection: { file, key: attachmentSequence.current } },
		);
	};
	// BORD-345: drag-drop overlay visibility
	const [isDragOver, setIsDragOver] = useState(false);
	const [_attachmentWarning, setAttachmentWarning] = useState<string | null>(
		null,
	);

	// BORD-348: composer send-mode (Enter vs Ctrl+Enter) — persisted in localStorage
	const { mode: sendMode, toggle: toggleSendMode } = useSendMode();

	// BORD-347 / BORD-349: operator-typing broadcast — scoped to the
	// currently-open conversation only. No DB writes; no per-contact
	// subscriptions. The operator identity comes from Supabase auth
	// (see apps/app/app/inbox/page.tsx) and falls back to a workspace
	// placeholder only if the page somehow renders outside of an auth'd
	// session (shouldn't happen in production but keeps the component
	// self-contained for storybook / tests).
	const { typersStore, notifyTyping, notifyAgentThinking } = useOperatorTyping({
		conversationId: selectedId || null,
		self: currentOperator
			? currentOperator
			: workspaceId
				? { id: `op-${workspaceId.slice(0, 8)}`, name: t("operatorFallback") }
				: null,
	});

	// ── Lightbox state (BORD-344) ─────────────────────────────────────────
	const [lightboxMessageId, setLightboxMessageId] = useState<string | null>(
		null,
	);
	const openLightboxMessage = useCallback((messageId: string) => {
		setLightboxMessageId(messageId);
	}, []);

	const visibleConversations = useMemo(
		() => getInboxVisibleConversations(localConversations, { groupsOnly }),
		[localConversations, groupsOnly],
	);

	useEffect(() => {
		if (!groupsOnly) return;
		if (searchSelectedConversationIdRef.current === selectedId) return;
		const nextSelectedId = resolveSelectedConversationAfterFilterChange({
			selectedId,
			visibleConversations,
		});
		if (nextSelectedId !== selectedId) {
			searchSelectedConversationIdRef.current = null;
			selectedConversationIdRef.current = nextSelectedId;
			setSelectedId(nextSelectedId);
		}
	}, [groupsOnly, selectedId, visibleConversations]);
	const appendConversationFilterParams = useCallback(
		(
			params: URLSearchParams,
			options: { readonly includeArchived?: boolean } = {},
		) => {
			const assigneeIds = filters.assigneeIds ?? [];
			const activeAssigneeIds = assigneeIds.length
				? assigneeIds
				: filters.assignedToMe && currentOperator?.id
					? [currentOperator.id]
					: [];
			for (const assigneeId of activeAssigneeIds) {
				params.append("assigneeId", assigneeId);
			}
			for (const labelId of filters.labelIds ?? []) {
				params.append("labelId", labelId);
			}
			if (filters.showArchived && options.includeArchived) {
				params.set("includeArchived", "1");
			}
			if (filters.groupsOnly) {
				params.set("groupsOnly", "1");
			}
		},
		[
			currentOperator?.id,
			filters.assignedToMe,
			filters.assigneeIds,
			filters.groupsOnly,
			filters.labelIds,
			filters.showArchived,
		],
	);

	const serverFilterKey = useMemo(() => {
		const assigneeIds = filters.assigneeIds ?? [];
		const activeAssigneeIds = assigneeIds.length
			? assigneeIds
			: filters.assignedToMe && currentOperator?.id
				? [currentOperator.id]
				: [];
		return JSON.stringify({
			assigneeIds: [...activeAssigneeIds].sort(),
			groupsOnly: filters.groupsOnly,
			labelIds: [...(filters.labelIds ?? [])].sort(),
			showArchived: filters.showArchived,
		});
	}, [
		currentOperator?.id,
		filters.assignedToMe,
		filters.assigneeIds,
		filters.groupsOnly,
		filters.labelIds,
		filters.showArchived,
	]);
	const lastServerFilterKeyRef = useRef(serverFilterKey);

	const loadMoreConversations = useCallback(async () => {
		if (isLoadingMore || !hasMoreConversations) return;
		setIsLoadingMore(true);
		try {
			// Chain pages until one delivers an unseen row (or the cursor is
			// exhausted / the chain fuse trips). Needed because page-1 unread
			// overlay rows (BORD-914) already occupy id-space below the keyset
			// frontier, so a single keyset page can be 100% duplicates — and
			// Virtuoso's endReached (BORD-912) won't re-fire unless the list
			// visibly grows, which would strand load-more.
			const loadedIds = new Set(
				localConversations.map((conversation) => conversation.id),
			);
			for (let hop = 0; hop < MAX_KEYSET_LOAD_MORE_CHAIN; hop++) {
				const params = new URLSearchParams({
					limit: String(INBOX_KEYSET_PAGE_SIZE),
				});
				// Keyset cursor: page by (last_message_at, id) instead of a numeric
				// offset. Offset paging re-fetched already-seen rows whenever realtime
				// reordered the list, so "load more" merged duplicates and appeared to
				// do nothing (worst under the "Mine" assignee filter). We page by the
				// monotonic server cursor once we have one; for the first keyset page
				// (no server cursor yet) we seed from the oldest loaded frontier so it
				// continues strictly after the SSR snapshot.
				const cursor =
					conversationCursorRef.current ??
					deriveConversationCursorFrontier(localConversations);
				if (cursor) {
					params.set("cursorLastMessageAt", cursor.lastMessageAt);
					params.set("cursorId", cursor.id);
					if (cursor.tier) {
						params.set("cursorTier", cursor.tier);
					}
				}
				appendConversationFilterParams(params, { includeArchived: true });
				const response = await fetch(
					`/api/inbox/conversations?${params.toString()}`,
					{ cache: "no-store" },
				);
				if (!response.ok) return;
				const payload = (await response.json()) as {
					conversations?: Conversation[];
					nextCursor?: InboxConversationCursor | null;
				};
				const incoming = payload.conversations ?? [];
				const nextCursor = payload.nextCursor ?? null;
				conversationCursorRef.current = nextCursor;
				setHasMoreConversations(nextCursor !== null);
				setLocalConversations((current) =>
					mergeConversations(current, incoming),
				);
				if (
					nextCursor === null ||
					pageContainsUnseenConversation(loadedIds, incoming)
				) {
					break;
				}
				for (const conversation of incoming) {
					loadedIds.add(conversation.id);
				}
			}
		} finally {
			setIsLoadingMore(false);
		}
	}, [
		appendConversationFilterParams,
		hasMoreConversations,
		isLoadingMore,
		localConversations,
	]);

	// ── Keyboard shortcuts ────────────────────────────────────────────────

	const selectConversation = useCallback((conversationId: string) => {
		searchSelectedConversationIdRef.current = null;
		selectedConversationIdRef.current = conversationId;
		setSelectedId(conversationId);
	}, []);

	const navigateDown = useCallback(() => {
		const currentIndex = visibleConversations.findIndex(
			(c) => c.id === selectedId,
		);
		const nextIndex = Math.min(
			currentIndex + 1,
			visibleConversations.length - 1,
		);
		if (nextIndex >= 0 && nextIndex !== currentIndex) {
			selectConversation(visibleConversations[nextIndex].id);
		}
	}, [selectConversation, visibleConversations, selectedId]);

	const navigateUp = useCallback(() => {
		const currentIndex = visibleConversations.findIndex(
			(c) => c.id === selectedId,
		);
		const prevIndex = Math.max(currentIndex - 1, 0);
		if (prevIndex !== currentIndex) {
			selectConversation(visibleConversations[prevIndex].id);
		}
	}, [selectConversation, visibleConversations, selectedId]);

	const openSelected = useCallback(() => {
		// Selected conversation is already displayed; this is a no-op
		// placeholder for future deep-open behavior.
	}, []);

	const archiveConversation = useCallback(async () => {
		const cid = selectedConversationIdRef.current;
		if (!cid) return;
		try {
			const res = await fetch(`/api/inbox/conversations/${cid}/actions`, {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "close" }),
			});
			if (!res.ok) throw new Error("Archive failed");
			const archivedAt = new Date().toISOString();
			setLocalConversations((prev) =>
				prev.map((c) => (c.id === cid ? { ...c, closedAt: archivedAt } : c)),
			);
		} catch (err) {
			console.error("Archive conversation error:", err);
		}
	}, []);

	const focusCompose = useCallback(() => {
		composeRef.current?.focus();
	}, []);

	const toggleStar = useCallback(async () => {
		const cid = selectedConversationIdRef.current;
		if (!cid) return;
		const conversation = localConversations.find((c) => c.id === cid);
		if (!conversation) return;
		const isStarred = conversation.tags.some((t) => t.label === "starred");
		try {
			const res = await fetch(`/api/inbox/conversations/${cid}`, {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					tagAction: isStarred ? "unstar" : "star",
				}),
			});
			if (!res.ok) throw new Error("Star toggle failed");
			// Optimistic: remove from local list; realtime will confirm
			setLocalConversations((prev) => prev.filter((c) => c.id !== cid));
		} catch (err) {
			console.error("Star toggle error:", err);
		}
	}, [localConversations]);

	const handleConversationReady = useCallback(
		(conversation: Conversation) => {
			setLocalConversations((current) =>
				mergeConversations(current, [conversation]),
			);
			selectConversation(conversation.id);
			setDetailTab("contact");
			setNewConversationOpen(false);
			composeRef.current?.focus();
		},
		[selectConversation],
	);

	const selectedConversation = useMemo(
		() =>
			resolveInboxSelectedConversation(
				localConversations,
				visibleConversations,
				selectedId,
				{
					requireVisible:
						groupsOnly &&
						searchSelectedConversationIdRef.current !== selectedId,
				},
			),
		[groupsOnly, localConversations, visibleConversations, selectedId],
	);

	// BORD-995: conversation LIST first paint (SSR / local snapshot length known).
	useEffect(() => {
		if (!mounted) return;
		// Fire once after we know the initial list length (empty still counts as
		// painted — operators can land on a filtered-empty inbox).
		markInboxBootOnce(listRenderedRef, "list_rendered", {
			message_count_bucket: bucketInboxPerformanceCount(
				localConversations.length,
			),
		});
	}, [mounted, localConversations.length]);

	// BORD-995: operator selects a real conversation — total_ms from nav start
	// + selection clock for *_delta companions (open→event ms).
	useEffect(() => {
		if (!selectedId) return;
		markInboxConversationOpenOncePerId(conversationOpenIdRef, selectedId);
	}, [selectedId]);

	// BORD-995: selected-thread shell (header/composer frame) first paint per id.
	useEffect(() => {
		if (!selectedConversation?.id) return;
		markInboxSelectionOncePerId(
			threadShellRenderedIdRef,
			selectedConversation.id,
			"thread_shell_rendered",
		);
	}, [selectedConversation?.id]);

	useEffect(() => {
		if (!selectedConversation) return;
		const nextTab = buildConversationTab(selectedConversation);
		setConversationTabs((current) =>
			upsertInboxConversationTab(current, nextTab),
		);
	}, [buildConversationTab, selectedConversation]);

	// BORD-780 P2-A: thread pane subscribes directly to the Dexie cache
	// via liveQuery (or memory-store notifier in tests). Behind the
	// `liveQuery` kill switch — when OFF, falls back to
	// `selectedConversation.messages` (the React-state copy maintained
	// by setLocalConversations + applyOptimisticMessages). When ON, the
	// hook supplies the message list and the selection-effect's
	// re-read-after-write apply dance is gated out (see Task 8 in the
	// P2-A plan / use-conversation-cache-effect.ts).
	//
	// Declared BEFORE `selectedMessageRenderModel` and
	// `usePublishMargaretContext` because both consume `threadMessages`
	// — moving the derivation to the end of the body would create a
	// TDZ error.
	const inboxCacheFlags = getInboxCacheFlags();
	const liveQueryEnabled = inboxCacheFlags.liveQuery;
	// BORD-812: keep the live cache subscription mounted whenever the
	// Dexie cache is enabled (not just when `liveQuery` is on). This makes
	// the IndexedDB-backed, always-ordered message array available as an
	// *instant* warm-cache paint source for any conversation the operator
	// has opened before — removing the 5–10s network wait on re-open.
	const liveConversation = useLiveConversationMessages({
		workspaceId,
		cacheOwnerId: currentOperator?.id,
		conversationId: selectedConversation?.id ?? null,
		// Skip the subscription entirely when the cache is off — saves the
		// initial query + the rAF coalesce wiring.
		enabled: inboxCacheFlags.enabled && Boolean(selectedConversation),
	});
	// BORD-812 Step 1 + cache-staleness hardening: use the live/cache array as
	// the warm history source only when it is scoped to the current selection,
	// then overlay the React-state selected conversation rows. Realtime and
	// optimistic send paths update React state immediately while the
	// realtime→cache bridge is off/lagging; a hard preference for non-empty
	// Dexie rows can otherwise hide the newest message after switching away and
	// back to a chat.
	const threadMessages: readonly Message[] = resolveSelectedThreadMessages({
		cacheEnabled: inboxCacheFlags.enabled,
		liveQueryEnabled,
		liveConversationId: liveConversation.conversationId,
		selectedConversationId: selectedConversation?.id ?? null,
		liveMessages: liveConversation.messages,
		selectedMessages: selectedConversation?.messages ?? [],
	});
	// BORD-812 Step 3/5 still hold: first paint comes from `threadMessages`
	// (live cache when warm; otherwise the 0–1 row list preview), and the
	// thread list (InboxThreadMessageList) keeps the 0/1 → N materialization
	// on the latest message (or the remembered row) in a single snap, so we
	// never stick the 1-row DESC preview as a permanent thread.
	// The intermediate pulse skeleton was removed: on modern paths the ordered
	// window resolves in tens of ms, so 12–24 animate-pulse bars looked like a
	// UI glitch rather than a wait state. Warm re-open paints full history from
	// IndexedDB with no intermediate frame; cold open shows the real preview
	// bubble (or an empty pane) until the ordered window replaces it in one
	// commit.
	const selectedMessageRenderModel = useMemo(() => {
		if (!selectedConversation) return null;
		const startedAt = getInboxPerformanceNow();
		const model = buildMessageRenderModel(
			threadMessages.map(withLocalMessageMetadata),
			{
				sameRun,
				attributionCard:
					selectedConversation.attribution?.provider === "meta_whatsapp_cloud"
						? {
								attribution: selectedConversation.attribution,
								conversationId: selectedConversation.id,
							}
						: null,
			},
		);
		// inbox_render_model floods RUM (~0ms median, ~99% of rows). Gate to
		// duration_ms >= 8 (interesting work) or ~1% sample of the fast path so
		// we keep a baseline without drowning client_performance_events.
		const durationMs = Math.round(getInboxPerformanceNow() - startedAt);
		if (shouldReportInboxRenderModel(durationMs)) {
			captureInboxPerformance("inbox_render_model", {
				phase: "selected_thread",
				duration_ms: durationMs,
				message_count_bucket: bucketInboxPerformanceCount(
					threadMessages.length,
				),
			});
		}
		return model;
	}, [
		selectedConversation?.id,
		// BORD-780 P2-A: dep MUST be threadMessages, NOT
		// selectedConversation?.messages. When liveQuery is ON,
		// selectedConversation.messages is empty (or stale) — the live data
		// flows through threadMessages. Forgetting this dep freezes the
		// render model at initial render. Test suite cannot catch this;
		// only React Profiler in dogfood can.
		threadMessages,
		selectedConversation?.attribution,
		withLocalMessageMetadata,
	]);
	const shouldVirtualizeSelectedThread = shouldRenderVirtualizedThread({
		mounted,
		renderItemCount: selectedMessageRenderModel?.items.length ?? 0,
	});

	const clearPendingSearchAnchor = useCallback(() => {
		setPendingSearchAnchor(null);
	}, []);
	const pendingSearchAnchorItemIndex = useMemo(() => {
		const anchor = pendingSearchAnchor;
		if (
			!anchor?.messageId ||
			anchor.conversationId !== selectedConversation?.id
		) {
			return null;
		}
		const items = selectedMessageRenderModel?.items ?? [];
		const index = items.findIndex((item) => {
			if (item.kind === "message") return item.message.id === anchor.messageId;
			if (item.kind === "group") {
				return item.group.messages.some(
					(message) => message.id === anchor.messageId,
				);
			}
			if (item.kind === "ctwa-inline-attribution") {
				return item.messageId === anchor.messageId;
			}
			return false;
		});
		return index >= 0 ? index : null;
	}, [
		pendingSearchAnchor,
		selectedConversation?.id,
		selectedMessageRenderModel,
	]);

	const selectedConversationAssigneeIds = useMemo(
		() =>
			selectedConversation?.assignees?.map((operator) => operator.id) ??
			(selectedConversation?.assignee?.id
				? [selectedConversation.assignee.id]
				: []),
		[selectedConversation],
	);
	const selectedConversationAssigneesForAssign = useMemo(() => {
		if (!selectedConversation) return [];
		const names =
			selectedConversation.assignees
				?.map((operator) => operator.name?.trim())
				.filter((name): name is string => Boolean(name)) ?? [];
		const fallbackSingleName = selectedConversation.assignee?.name?.trim();
		return selectedConversationAssigneeIds.map((assigneeId, index) => ({
			id: assigneeId,
			name: names[index] ?? fallbackSingleName ?? t("operatorFallback"),
			email: "",
			avatar: undefined,
			role: "agent" as const,
		}));
	}, [selectedConversation, selectedConversationAssigneeIds, t]);
	const isWebsiteWidgetConversation =
		selectedConversation?.channel.provider === "website_widget";
	const selectedConversationHasActiveReview = Boolean(
		selectedConversation?.review && !selectedConversation.review.closedAt,
	);
	const selectedConversationAssignedToCurrentOperator = Boolean(
		currentOperator?.id &&
			selectedConversation &&
			(selectedConversation.assignees?.some(
				(operator) => operator.id === currentOperator.id,
			) ||
				selectedConversation.assignee?.id === currentOperator.id),
	);
	const isGroupConversation = selectedConversation?.isGroup === true;
	const selectedConversationTitle = selectedConversation
		? isGroupConversation
			? (selectedConversation.group?.name ??
				selectedConversation.subject ??
				t("groups.fallbackName"))
			: selectedConversation.contact.name
		: "";
	const selectedConversationSubtitlePrefix = selectedConversation
		? isGroupConversation
			? [
					selectedConversation.group?.id ?? t("groups.noId"),
					t("groups.participantCount", {
						count: selectedConversation.group?.participantCount ?? 0,
					}),
				]
					.filter(Boolean)
					.join(" · ")
			: selectedConversation.contact.phoneNumber || selectedConversation.subject
		: "";
	const handleCopyChatJson = useCallback(async () => {
		if (!selectedConversation || !navigator.clipboard?.writeText) {
			setCopyChatStatus("failed");
			return;
		}

		setCopyChatStatus(null);
		try {
			// Snapshot the GB-Agent "Draft with me" run for this conversation
			// (status/draft/trace/error) so the export carries draft + debug info.
			const draftRun =
				useGbAgentDraftRunsStore.getState().runs[selectedConversation.id] ??
				null;
			const payload = buildInboxChatClipboardJson({
				conversation: selectedConversation,
				messages: threadMessages.map(withLocalMessageMetadata),
				origin: window.location.origin,
				workspaceId,
				pendingDrafts: selectedPendingDrafts,
				draftWithMe: draftRun,
				composer: {
					text: draft,
					sendMode,
					selectedTemplateId:
						selectedTemplateId === NO_TEMPLATE_VALUE
							? null
							: selectedTemplateId,
					selectedTemplate:
						selectedTemplateId === NO_TEMPLATE_VALUE
							? null
							: (inboxTemplates.find(
									(template) => template.id === selectedTemplateId,
								) ?? null),
					attachedFile,
					stagedReply,
				},
			});
			await navigator.clipboard.writeText(payload);
			setCopyChatStatus("copied");
		} catch {
			setCopyChatStatus("failed");
		}
	}, [
		attachedFile,
		draft,
		inboxTemplates,
		selectedPendingDrafts,
		selectedConversation,
		selectedTemplateId,
		sendMode,
		stagedReply,
		threadMessages,
		withLocalMessageMetadata,
		workspaceId,
	]);
	const savedReplyContext = useMemo<SavedReplyContext>(
		() => ({
			contact:
				selectedConversation && !selectedConversation.isGroup
					? {
							firstName:
								selectedConversation.contact.name.split(/\s+/)[0] ?? null,
							name: selectedConversation.contact.name,
							email: selectedConversation.contact.email ?? null,
							phone: selectedConversation.contact.phoneNumber,
						}
					: undefined,
			agent: {
				firstName: currentOperator?.name.split(/\s+/)[0] ?? null,
				name: currentOperator?.name ?? null,
			},
		}),
		[
			currentOperator?.name,
			selectedConversation?.contact.email,
			selectedConversation?.contact.name,
			selectedConversation?.contact.phoneNumber,
			selectedConversation?.id,
			selectedConversation?.isGroup,
		],
	);
	const slashMenuOpen = shouldOpenSlashShortcutMenu(draft);
	const filteredSlashShortcuts = useMemo(
		() =>
			slashMenuOpen
				? filterSlashShortcuts(slashShortcuts, getSlashShortcutQuery(draft))
				: [],
		[draft, slashMenuOpen, slashShortcuts],
	);

	useEffect(() => {
		setSlashActiveIndex((current) =>
			filteredSlashShortcuts.length === 0
				? 0
				: Math.min(current, filteredSlashShortcuts.length - 1),
		);
	}, [filteredSlashShortcuts.length]);

	useEffect(() => {
		setCopyChatStatus(null);
	}, [selectedConversation?.id]);

	const handleMarkUnread = useCallback(() => {
		// 1. Optimistically update the selected conversation's unreadCount to 1
		//    so the green dot appears immediately in the sidebar without a round-trip.
		setLocalConversations((prev) =>
			prev.map((c) =>
				c.id === selectedConversation?.id ? { ...c, unreadCount: 1 } : c,
			),
		);
		// 2. Deselect the conversation (close the right pane) so the operator
		//    returns to the sidebar list where the newly-unread thread bubbles to top.
		//    Leaving it must not fire the mark-read-on-leave request.
		skipMarkReadOnLeaveRef.current = selectedConversation?.id ?? null;
		selectConversation("");
	}, [selectConversation, selectedConversation?.id]);

	const localConversationsRef = useRef(localConversations);
	const setClampedInboxSidebarWidth = useCallback((width: number) => {
		setInboxSidebarWidth(Math.min(440, Math.max(300, width)));
	}, []);
	const startPaneResize = useCallback(
		(event: React.PointerEvent<HTMLButtonElement>) => {
			if (isMobile) return;
			event.preventDefault();
			const startX = event.clientX;
			const startWidth = inboxSidebarWidth;
			const handlePointerMove = (moveEvent: PointerEvent) => {
				setClampedInboxSidebarWidth(startWidth + moveEvent.clientX - startX);
			};
			const stopResize = () => {
				window.removeEventListener("pointermove", handlePointerMove);
				window.removeEventListener("pointerup", stopResize);
				window.removeEventListener("pointercancel", stopResize);
			};
			window.addEventListener("pointermove", handlePointerMove);
			window.addEventListener("pointerup", stopResize, { once: true });
			window.addEventListener("pointercancel", stopResize, { once: true });
		},
		[inboxSidebarWidth, isMobile, setClampedInboxSidebarWidth],
	);
	const handlePaneResizeKeyDown = useCallback(
		(event: React.KeyboardEvent<HTMLButtonElement>) => {
			if (event.key === "ArrowLeft") {
				event.preventDefault();
				setClampedInboxSidebarWidth(inboxSidebarWidth - 16);
			}
			if (event.key === "ArrowRight") {
				event.preventDefault();
				setClampedInboxSidebarWidth(inboxSidebarWidth + 16);
			}
			if (event.key === "Home") {
				event.preventDefault();
				setClampedInboxSidebarWidth(300);
			}
			if (event.key === "End") {
				event.preventDefault();
				setClampedInboxSidebarWidth(440);
			}
		},
		[inboxSidebarWidth, setClampedInboxSidebarWidth],
	);
	const currentOperatorIdRef = useRef(currentOperator?.id ?? null);

	useEffect(() => {
		localConversationsRef.current = localConversations;
	}, [localConversations]);

	useEffect(() => {
		currentOperatorIdRef.current = currentOperator?.id ?? null;
	}, [currentOperator?.id]);

	const buildNotificationForRealtimePayload = useCallback(
		(payload: Record<string, unknown>) => {
			const candidate =
				getInboundNotificationCandidateFromRealtimePayload(payload);
			if (!candidate) return null;

			const conversation = localConversationsRef.current.find(
				(item) => item.id === candidate.conversationId,
			);
			if (!conversation) return null;
			if (
				!canNotifyOperatorForConversation(
					conversation,
					currentOperatorIdRef.current,
				)
			) {
				return null;
			}

			const notificationConversation =
				buildNotificationConversationForRealtimeCandidate(
					conversation,
					candidate,
				);
			return notificationConversation
				? buildMsnPopupNotification(notificationConversation)
				: null;
		},
		[],
	);

	// notifyForInboundMessage was previously called from the postgres_changes
	// INSERT handler. The broadcast path handles notification via onInboundMessage
	// directly in the realtime useEffect. Kept here for compatibility with any
	// remaining callers in the component.
	const _notifyForInboundMessage = useCallback(
		(record: Record<string, unknown>) =>
			notifyForInboundMessageRecord({
				record,
				localConversations: localConversationsRef.current,
				operatorId: currentOperatorIdRef.current,
				onConversationFetched: (conversation) => {
					setLocalConversations((current) =>
						mergeConversations(current, [conversation]),
					);
				},
				onInboundMessage,
			}),
		[onInboundMessage],
	);

	const hydrateConversationDetail = useCallback(
		async (conversationId: string) => {
			try {
				const params = new URLSearchParams({ ids: conversationId });
				const response = await fetch(
					`/api/inbox/conversations?${params.toString()}`,
					{ cache: "no-store" },
				);
				if (!response.ok) return;
				const payload = (await response.json()) as {
					conversations?: Conversation[];
				};
				const detail = payload.conversations?.find(
					(conversation) => conversation.id === conversationId,
				);
				if (!detail || !isMountedRef.current) return;
				lastHydratedAtRef.current.set(conversationId, Date.now());
				setLocalConversations((current) =>
					mergeConversations(current, [detail]),
				);
			} catch {
				// Best-effort: the pane can still render the existing envelope; retry on
				// the next open rather than surfacing a noisy blocking error.
			}
		},
		[],
	);

	// Desktop counterpart to the mobile `handleOpenContact` hydration trigger:
	// when the operator already has the Bio/Contact drawer open and clicks a
	// different conversation in the list, no toggle click fires, so without this
	// effect the newly-selected thread keeps whatever `clientContext` /
	// `contactContextRows` the list-path payload carried (both stripped as
	// undefined). The pane then renders only the Profile/Orders/LTV/Tags rows
	// and silently drops the Travio client card + workspace attribute rows.
	// Ref-guard ensures we hydrate exactly once per (pane open, selected id)
	// pair and do not loop on our own merge.
	const bioPaneHydratedIdRef = useRef<string | null>(null);
	useEffect(() => {
		if (!isContactPaneOpen) {
			bioPaneHydratedIdRef.current = null;
			return;
		}
		const id = selectedConversation?.id ?? null;
		if (!id) {
			bioPaneHydratedIdRef.current = null;
			return;
		}
		if (bioPaneHydratedIdRef.current === id) return;
		bioPaneHydratedIdRef.current = id;
		void hydrateConversationDetail(id);
	}, [isContactPaneOpen, selectedConversation?.id, hydrateConversationDetail]);

	const selectedPendingSendCount = useMemo(
		() =>
			selectedConversation
				? pendingSends.filter(
						(pending) => pending.conversationId === selectedConversation.id,
					).length
				: 0,
		[pendingSends, selectedConversation],
	);
	const selectedFailedSends = useMemo(
		() =>
			selectedConversation
				? failedSends.filter(
						(failed) =>
							failed.request.conversationId === selectedConversation.id,
					)
				: [],
		[failedSends, selectedConversation],
	);
	const visibleSendErrors = getVisiblePendingSendErrors({
		failedSends: selectedFailedSends,
		statusError:
			selectedConversation?.draftError ?? sendError ?? attachment?.error,
	});

	// BORD-326: Publish inbox / conversation context to Margaret so the
	// assistant can ground on the selected conversation (messages, contact,
	// assignee) rather than guessing from the URL.
	usePublishMargaretContext(
		selectedConversation
			? {
					kind: "conversation",
					conversationId: selectedConversation.id,
					contact: isGroupConversation
						? {
								id: selectedConversation.group?.id ?? selectedConversation.id,
								name: selectedConversationTitle,
								phone: selectedConversation.group?.id ?? "group",
								status: "group",
							}
						: {
								id: selectedConversation.contact.id,
								name: selectedConversation.contact.name || null,
								phone: selectedConversation.contact.phoneNumber,
								status: selectedConversation.contact.subscriberStatus,
							},
					assigneeName: selectedConversation.assignee?.name ?? null,
					messagesPreview: threadMessages.slice(-6).map((m) => ({
						role:
							m.direction === "inbound"
								? ("inbound" as const)
								: ("outbound" as const),
						text: m.body,
						at: m.createdAt,
					})),
					messageCount: threadMessages.length,
					subject: selectedConversation.subject || null,
				}
			: {
					kind: "inbox",
					selectedConversationId: selectedId || undefined,
					filters: {
						status: unreadOnly ? "unread" : undefined,
					},
				},
	);

	const refreshConversations = useCallback(
		async (conversationIds?: readonly string[]) => {
			const uniqueConversationIds = Array.from(new Set(conversationIds ?? []));
			// BORD-1101 (PR #1616 review note 1): only a newer BROAD request
			// supersedes a broad response. Targeted refreshes bumped this too,
			// so the wake catch-up (broad, then [selectedId] right after) was
			// always dropped while a conversation was open. Rows with a newer
			// targeted refresh are protected when the broad response lands.
			const isBroadRequest = uniqueConversationIds.length === 0;
			const requestId = isBroadRequest
				? latestRefreshRequestRef.current + 1
				: latestRefreshRequestRef.current;
			if (isBroadRequest) {
				latestRefreshRequestRef.current = requestId;
			}
			const targetedSeqAtStart = targetedRefreshSequenceRef.current;
			const requestStartedAt = Date.now();
			const targetedRequestSeq =
				uniqueConversationIds.length > 0
					? targetedRefreshSequenceRef.current + 1
					: 0;
			if (targetedRequestSeq > 0) {
				targetedRefreshSequenceRef.current = targetedRequestSeq;
			}
			for (const conversationId of uniqueConversationIds) {
				latestTargetedRefreshStartedSeqRef.current.set(
					conversationId,
					targetedRequestSeq,
				);
			}
			refreshInFlightCountRef.current += 1;
			if (isMountedRef.current) {
				setIsRefreshingConversation(true);
			}

			try {
				const params = new URLSearchParams({
					limit: String(DEFAULT_INBOX_PAGE_SIZE),
					offset: "0",
				});
				if (uniqueConversationIds.length === 0) {
					appendConversationFilterParams(params, { includeArchived: true });
				}

				if (uniqueConversationIds.length > 0) {
					params.set("ids", uniqueConversationIds.join(","));
					// BORD-812 Step 2: the envelope refresh brings assignees /
					// labels / SLA / subject up to date — the message thread now
					// comes solely from the single ordered `/messages` window
					// loaded by the cache effect. Requesting the full message
					// payload here (the old selected-conversation branch) fired
					// the 11-query `hydrateConversationRow` message fetch on the
					// hot path and was one of three overlapping thread fetches on
					// open. Always request envelopeOnly so the heavy message
					// hydration leaves the selection critical path. Existing
					// thread history is preserved by `mergeConversations` (empty
					// incoming messages never regress a hydrated thread).
					params.set("envelopeOnly", "1");
				}
				// markReadId intentionally removed from targeted refreshes.
				// Mark-read is now deferred until the operator leaves the
				// conversation (see the prevSelectedIdRef useEffect below).

				const response = await fetch(
					`/api/inbox/conversations?${params.toString()}`,
					{
						cache: "no-store",
					},
				);

				if (!response.ok) {
					throw new Error(`refresh_failed_${response.status}`);
				}

				const payload = (await response.json()) as {
					conversations?: Conversation[];
					nextCursor?: InboxConversationCursor | null;
				};
				const refreshedConversations = payload.conversations ?? [];

				if (!isMountedRef.current) {
					return;
				}

				if (isBroadRequest && latestRefreshRequestRef.current !== requestId) {
					return;
				}

				if (uniqueConversationIds.length > 0) {
					const hydratedAt = Date.now();
					const applicableRefreshedConversations =
						refreshedConversations.filter((conversation) => {
							const latestStartedSeq =
								latestTargetedRefreshStartedSeqRef.current.get(
									conversation.id,
								) ?? targetedRequestSeq;
							const latestAppliedSeq =
								latestTargetedRefreshAppliedSeqRef.current.get(
									conversation.id,
								) ?? 0;
							return (
								targetedRequestSeq === latestStartedSeq &&
								targetedRequestSeq > latestAppliedSeq
							);
						});
					for (const conversation of applicableRefreshedConversations) {
						lastHydratedAtRef.current.set(conversation.id, hydratedAt);
						latestTargetedRefreshAppliedSeqRef.current.set(
							conversation.id,
							targetedRequestSeq,
						);
					}
					setLocalConversations((current) =>
						mergeConversations(current, applicableRefreshedConversations),
					);
					if (
						selectedConversationIdRef.current &&
						uniqueConversationIds.includes(selectedConversationIdRef.current) &&
						refreshedConversations.some(
							(conversation) =>
								conversation.id === selectedConversationIdRef.current,
						)
					) {
						setSelectedId(selectedConversationIdRef.current);
					}
				} else {
					// Broad refresh fetched the top page (no cursor); the server tells
					// us via nextCursor whether older pages remain. Seed the keyset
					// cursor from it so the next load-more continues after this page.
					const broadNextCursor = payload.nextCursor ?? null;
					conversationCursorRef.current = broadNextCursor;
					setHasMoreConversations(broadNextCursor !== null);
					// Broad refresh (no specific conversation IDs): replace the list
					// ordering/membership from the server but preserve message histories
					// for any conversation the user has already loaded. Using a plain
					// setLocalConversations(refreshedConversations) here would collapse
					// any open thread to only the server's latest-page slice whenever a
					// realtime trigger or filter change fires — the "messages disappear
					// after a few seconds" regression (BORD-564 era, introduced in #1039).
					// A targeted refresh started after this request read its rows
					// later: those keep the local row, not this older snapshot.
					const startedSeqs = latestTargetedRefreshStartedSeqRef.current;
					setLocalConversations((current) =>
						applyBroadRefreshKeepingNewerRows(
							current,
							refreshedConversations,
							(conversationId) =>
								(startedSeqs.get(conversationId) ?? 0) > targetedSeqAtStart,
							requestStartedAt,
						),
					);
				}
			} catch {
				// Ignore refresh failures; realtime follow-up events can recover state.
			} finally {
				refreshInFlightCountRef.current = Math.max(
					0,
					refreshInFlightCountRef.current - 1,
				);
				if (isMountedRef.current && refreshInFlightCountRef.current === 0) {
					setIsRefreshingConversation(false);
				}
			}
		},
		[appendConversationFilterParams],
	);

	// BORD-998: Full STOP side-effects shared by desktop + mobile Pause Robot.
	// Optimistic apply immediately cancels in-flight GBCA draft generation and
	// clears untouched AI seed/amber. Envelope refresh only runs after PATCH
	// confirmed so a stale list payload cannot wipe sticky pause.
	// BORD-1001: `meta.preserveComposer` is set by the composer auto-pause path.
	// The operator is mid-keystroke, so the seed-clearing branch must be skipped
	// entirely — even a byte-identical match against an AI seed is the
	// operator's text now, and wiping it is the exact bug auto-pause prevents.
	const applyRobotPauseChange = useCallback(
		(
			conversationId: string,
			next: string | null,
			meta?: {
				readonly source?: "optimistic" | "confirmed" | "rollback";
				readonly preserveComposer?: boolean;
			},
		) => {
			const source = meta?.source ?? "optimistic";
			if (isRobotPausedAt(next)) {
				cancelGbAgentDraftRun(conversationId);
				if (
					shouldClearComposerOnRobotPause({
						preserveComposer: meta?.preserveComposer,
						currentDraft: getDraft(conversationId),
						seededContent:
							editSeededDraftContentRef.current[conversationId] ?? null,
						seedBody: getDraftSeed(conversationId)?.body ?? null,
					})
				) {
					clearDraft(conversationId);
				}
				// In every pause case: detach the server seed + clear the amber tint so
				// a late final frame or a pending-draft refetch cannot re-seed over the
				// operator. Operator-authored text itself is left alone.
				editSeededDraftIdRef.current[conversationId] = null;
				editSeededDraftContentRef.current[conversationId] = null;
				clearDraftSeed(conversationId);
				clearComposerAmber();
			}
			setLocalConversations((previous) =>
				previous.map((conversation) =>
					conversation.id === conversationId
						? { ...conversation, robotPausedUntil: next }
						: conversation,
				),
			);
			if (source === "confirmed") {
				void refreshConversations([conversationId]);
			}
		},
		[
			clearComposerAmber,
			clearDraft,
			clearDraftSeed,
			getDraft,
			getDraftSeed,
			refreshConversations,
		],
	);

	// BORD-1001: composer typing auto-pauses the robot for that conversation.
	// Reuses applyRobotPauseChange so a keystroke-driven pause produces the exact
	// same local side-effects + PATCH as the operator clicking Pause Robot,
	// except the composer text is preserved (preserveComposer).
	const { notifyComposerTyping, resetComposerAutoPause } = useComposerAutoPause(
		{
			enabled: gbAgentAccessAllowed,
			onChange: applyRobotPauseChange,
			isPaused: (conversationId) =>
				isRobotPausedAt(
					localConversationsRef.current.find(
						(conversation) => conversation.id === conversationId,
					)?.robotPausedUntil,
				),
		},
	);

	// BORD-1001: re-arm auto-pause whenever the selected conversation's composer
	// goes empty. Keyed on the reactive `draft` selector so it covers EVERY clear
	// path (send, clearComposer, slash-menu dismiss, stale-seed cleanup) without
	// having to touch a dozen call sites. Without this, a single typing episode
	// would latch the conversation forever and a later typing session after an
	// explicit Unpause would never re-pause.
	useEffect(() => {
		if (!selectedId) return;
		if (draft.trim()) return;
		resetComposerAutoPause(selectedId);
	}, [draft, resetComposerAutoPause, selectedId]);

	const selectConversationTab = useCallback(
		(conversationId: string) => {
			searchSelectedConversationIdRef.current = conversationId;
			selectedConversationIdRef.current = conversationId;
			setSelectedId(conversationId);
			void refreshConversations([conversationId]);
		},
		[refreshConversations],
	);

	const applyConversationAction = useCallback(
		(conversationId: string, next: ConversationActionsState) => {
			setLocalConversations((previous) =>
				previous.map((conversation) =>
					conversation.id === conversationId
						? {
								...conversation,
								pinnedAt: next.pinned
									? (conversation.pinnedAt ?? new Date().toISOString())
									: null,
								archivedAt: next.archived
									? (conversation.archivedAt ?? new Date().toISOString())
									: null,
								mutedUntil: next.mutedUntil,
								activeFlags:
									next.flagged === false ? [] : conversation.activeFlags,
							}
						: conversation,
				),
			);
			void refreshConversations([conversationId]);
		},
		[refreshConversations],
	);

	const closeConversationTab = useCallback(
		(conversationId: string) => {
			const { removed, nextTabs, fallbackTab } = removeInboxConversationTab(
				conversationTabs,
				conversationId,
			);
			if (!removed) return;
			setConversationTabs(nextTabs);
			if (selectedConversationIdRef.current === conversationId) {
				const fallbackId = fallbackTab?.id ?? "";
				searchSelectedConversationIdRef.current = fallbackId || null;
				selectedConversationIdRef.current = fallbackId;
				setSelectedId(fallbackId);
				if (fallbackId) {
					void refreshConversations([fallbackId]);
				}
			}
		},
		[conversationTabs, refreshConversations],
	);

	const selectAdjacentConversationTab = useCallback(
		(direction: -1 | 1) => {
			if (conversationTabs.length === 0) return;
			const currentId = selectedConversationIdRef.current;
			const currentIndex = conversationTabs.findIndex(
				(tab) => tab.id === currentId,
			);
			const baseIndex = currentIndex >= 0 ? currentIndex : 0;
			const nextIndex =
				(baseIndex + direction + conversationTabs.length) %
				conversationTabs.length;
			const nextId = conversationTabs[nextIndex]?.id;
			if (!nextId || nextId === currentId) return;
			selectConversationTab(nextId);
		},
		[conversationTabs, selectConversationTab],
	);

	useInboxShortcuts({
		onNavigateDown: navigateDown,
		onNavigateUp: navigateUp,
		onOpen: openSelected,
		onEscape: () => {
			// Close shortcuts help if open, otherwise deselect conversation
			if (shortcutsHelpOpen) {
				setShortcutsHelpOpen(false);
			} else {
				selectConversation("");
			}
		},
		onArchive: archiveConversation,
		onReply: focusCompose,
		onStar: toggleStar,
		onFocusSearch: () => searchInputRef.current?.focus(),
		onShowHelp: () => setShortcutsHelpOpen(true),
		onNextTab: () => selectAdjacentConversationTab(1),
		onPreviousTab: () => selectAdjacentConversationTab(-1),
		onDraftWithMe: () => draftWithMeShortcutButtonRef.current?.click(),
	});

	const handleRequestReview = useCallback(async () => {
		if (!selectedConversation || isReviewActionSubmitting) return;
		setIsReviewActionSubmitting(true);
		setReviewActionError(null);
		try {
			const response = await fetch(
				`/api/conversations/${selectedConversation.id}/review`,
				{ method: "POST" },
			);
			if (!response.ok) throw new Error(`request_review_${response.status}`);
			const payload = (await response.json()) as {
				label?: ConversationLabel;
				review?: {
					id: string;
					assigned_by: string;
					assigned_at: string;
					closed_by: string | null;
					closed_at: string | null;
					note_id: string | null;
				};
			};
			setLocalConversations((prev) =>
				prev.map((conversation) =>
					conversation.id === selectedConversation.id && payload.review
						? {
								...conversation,
								review: {
									id: payload.review.id,
									assignedBy: payload.review.assigned_by,
									assignedAt: payload.review.assigned_at,
									closedBy: payload.review.closed_by,
									closedAt: payload.review.closed_at,
									noteId: payload.review.note_id,
								},
								tags: conversation.tags.some(
									(tag) => tag.label.toLowerCase() === "review",
								)
									? conversation.tags
									: [
											...conversation.tags,
											{
												id: payload.label?.id ?? `review:${conversation.id}`,
												label: "Review",
												tone: "neutral",
											},
										],
							}
						: conversation,
				),
			);
			if (payload.label) {
				setWorkspaceLabels((labels) =>
					labels.some((label) => label.id === payload.label?.id)
						? labels
						: [...labels, payload.label as ConversationLabel],
				);
			}
			void refreshConversations([selectedConversation.id]);
		} catch {
			setReviewActionError(t("review.requestFailed"));
		} finally {
			setIsReviewActionSubmitting(false);
		}
	}, [isReviewActionSubmitting, refreshConversations, selectedConversation, t]);

	const handleCloseReview = useCallback(async () => {
		if (!selectedConversation || isReviewActionSubmitting) return;
		const note = reviewCloseNote.trim();
		if (!note) {
			setReviewActionError(t("review.noteRequired"));
			return;
		}
		setIsReviewActionSubmitting(true);
		setReviewActionError(null);
		try {
			const response = await fetch(
				`/api/conversations/${selectedConversation.id}/review`,
				{
					method: "PATCH",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ note }),
				},
			);
			if (!response.ok) throw new Error(`close_review_${response.status}`);
			const payload = (await response.json()) as {
				note?: {
					id: string;
					author_name?: string;
					created_at: string;
					body: string;
				};
			};
			setReviewCloseDialogOpen(false);
			setReviewCloseNote("");
			setLocalConversations((prev) =>
				prev.map((conversation) => {
					if (conversation.id !== selectedConversation.id) return conversation;
					const note = payload.note
						? {
								id: payload.note.id,
								authorName: payload.note.author_name ?? "Operator",
								createdAt: payload.note.created_at,
								body: payload.note.body,
							}
						: null;
					return {
						...conversation,
						review: null,
						notes: note ? [...conversation.notes, note] : conversation.notes,
					};
				}),
			);
			setDetailTab("notes");
			void refreshConversations([selectedConversation.id]);
		} catch {
			setReviewActionError(t("review.closeFailed"));
		} finally {
			setIsReviewActionSubmitting(false);
		}
	}, [
		isReviewActionSubmitting,
		refreshConversations,
		reviewCloseNote,
		selectedConversation,
		t,
	]);

	useEffect(() => {
		if (lastServerFilterKeyRef.current === serverFilterKey) return;
		lastServerFilterKeyRef.current = serverFilterKey;
		// Filter changed → the list refetches from the top, so the keyset cursor
		// must restart (the next load-more re-seeds from the new frontier).
		conversationCursorRef.current = null;
		void refreshConversations();
		setHasMoreConversations(true);
		setArchivedLoaded(false);
	}, [refreshConversations, serverFilterKey]);

	// When the Archive section is activated, load archived conversations into
	// localConversations so filterConversations can split them client-side.
	const [archivedLoaded, setArchivedLoaded] = useState(false);
	const handleShowArchivedChange = useCallback(
		async (showArchived: boolean) => {
			if (!showArchived || archivedLoaded) return;
			try {
				const params = new URLSearchParams({
					archivedOnly: "1",
					limit: "200",
					offset: "0",
				});
				appendConversationFilterParams(params);
				const res = await fetch(
					`/api/inbox/conversations?${params.toString()}`,
					{ cache: "no-store" },
				);
				if (!res.ok) return;
				const data = (await res.json()) as {
					conversations?: Conversation[];
				};
				const archived = data.conversations ?? [];
				if (archived.length > 0) {
					setLocalConversations((prev) => mergeConversations(prev, archived));
				}
				setArchivedLoaded(true);
			} catch {
				// non-fatal; user can switch tab again to retry
			}
		},
		[appendConversationFilterParams, archivedLoaded],
	);

	useEffect(() => {
		return () => {
			isMountedRef.current = false;
			// Leaving the inbox (client navigation): write pending drafts now.
			flushPendingInboxDraftWrites();
		};
	}, []);

	// Frontend audit #2: the mount-time list catch-up now runs once, from the
	// realtime effect below (after the list channels joined), instead of on
	// every `refreshConversations` identity change. Filter changes refetch
	// through the `serverFilterKey` effect above.
	const mountCatchUpStateRef = useRef<"pending" | "fallback" | "done">(
		"pending",
	);

	// Reflect unread count in the browser tab title so operators who run
	// Switchbord in a pinned tab can spot new inbound messages without
	// switching windows. Resets to a plain label on unmount so other pages
	// aren't left with a stale "(N) Inbox" prefix.
	const unreadTotal = useMemo(
		() => deriveInboxTitleUnreadCount(visibleConversations),
		[visibleConversations],
	);
	useEffect(() => {
		const prev = document.title;
		document.title =
			unreadTotal > 0
				? `(${unreadTotal}) Inbox · Switchbord`
				: "Inbox · Switchbord";
		return () => {
			document.title = prev.startsWith("(") ? "Switchbord" : prev;
		};
	}, [unreadTotal]);

	// Keep local state aligned with server-rendered data from route transitions.
	useEffect(() => {
		setLocalConversations((current) =>
			mergeConversations(current, initialConversations),
		);
		setHasMoreConversations(
			hasMoreInitialInboxConversations(initialConversations.length),
		);
		// A fresh SSR snapshot resets the list to the top, so the keyset cursor
		// must restart too (keep the "list reset ⟺ cursor reset" invariant); the
		// next load-more re-seeds from the new frontier.
		conversationCursorRef.current = null;
		// Record hydration times for SSR-loaded conversations so the mount-time
		// selection refresh can skip re-fetching conversations that were just loaded.
		const now = Date.now();
		for (const c of initialConversations) {
			lastHydratedAtRef.current.set(c.id, now);
		}
		setSelectedId((current) => {
			const preferredId =
				initialConversationId &&
				initialConversations.some(
					(conversation) => conversation.id === initialConversationId,
				)
					? initialConversationId
					: current;
			const nextSelectedId = initialConversations.some(
				(conversation) => conversation.id === preferredId,
			)
				? preferredId
				: (initialConversations[0]?.id ?? "");
			selectedConversationIdRef.current = nextSelectedId;
			return nextSelectedId;
		});
	}, [initialConversations, initialConversationId]);

	useEffect(() => {
		selectedConversationIdRef.current = selectedId;
	}, [selectedId]);

	useEffect(() => {
		const warmOnGesture = () => warmAudio();
		window.addEventListener("pointerdown", warmOnGesture, { once: true });
		window.addEventListener("keydown", warmOnGesture, { once: true });
		return () => {
			window.removeEventListener("pointerdown", warmOnGesture);
			window.removeEventListener("keydown", warmOnGesture);
		};
	}, [warmAudio]);

	const deferComposerAudioWarmup = useCallback(
		() => scheduleIdleAudioWarmup(warmAudio),
		[warmAudio],
	);

	useEffect(() => {
		if (
			selectedTemplateId === NO_TEMPLATE_VALUE ||
			inboxTemplates.some((template) => template.id === selectedTemplateId)
		) {
			return;
		}

		setSelectedTemplateId(NO_TEMPLATE_VALUE);
	}, [inboxTemplates, selectedTemplateId]);

	useEffect(() => {
		if (
			!shouldStartContactConversation ||
			!initialContactId ||
			initialContactStartAttemptedRef.current
		) {
			return;
		}
		initialContactStartAttemptedRef.current = true;

		const startInitialContactConversation = async () => {
			try {
				const response = await fetch("/api/inbox/conversations", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ contactId: initialContactId }),
				});
				const body = (await response.json().catch(() => ({}))) as {
					conversation?: Conversation;
				};
				if (!response.ok || !body.conversation) {
					throw new Error("initial_contact_conversation_failed");
				}
				handleConversationReady(body.conversation);
			} catch (err) {
				console.error("Start initial contact conversation failed:", err);
			}
		};

		void startInitialContactConversation();
	}, [
		handleConversationReady,
		initialContactId,
		shouldStartContactConversation,
	]);

	// Refresh selected conversation when switching in case data changed while idle.
	// Skip the refresh if the conversation was freshly loaded from SSR or a recent
	// fetch (within 5 seconds) to avoid a redundant round-trip on initial mount.
	const HYDRATION_FRESHNESS_MS = 5_000;
	// BORD-512: cached-first selected-conversation reads. Both flags
	// default OFF in production, so this is a strict pass-through that
	// just calls refreshConversations (same behaviour as before). When
	// the kill switch flips on, the hook seeds the message thread from
	// Dexie and reconciles via the delta API in the background. We pass
	// a wrapper that preserves the shouldRefreshSelectedConversation
	// freshness check (#971) so list-preview-only rows still trigger a
	// fetch and full-thread rows hydrated within 5s skip the round-trip.
	const applyOptimisticMessages = useCallback(
		(
			conversationId: string,
			messages: readonly Message[],
			options?: { readonly dropBefore?: string },
		) => {
			setLocalConversations((current) => {
				let mutated = false;
				const next = current.map((conversation) => {
					if (conversation.id !== conversationId) return conversation;
					const base = options?.dropBefore
						? dropMessagesBefore(conversation.messages, options.dropBefore)
						: conversation.messages;
					if (messages.length === 0 && base === conversation.messages) {
						return conversation;
					}
					const merged = mergeMessagesPreservingLocal(base, messages);
					if (merged === conversation.messages) return conversation;
					mutated = true;
					return { ...conversation, messages: merged };
				});
				return mutated ? next : current;
			});
		},
		[],
	);
	const cacheRefreshConversations = useCallback(
		(ids: readonly string[]) => {
			if (ids.length === 0) return undefined;
			const id = ids[0];
			const conversation = localConversations.find((c) => c.id === id);
			if (!conversation) return refreshConversations([id]);
			const lastHydrated = lastHydratedAtRef.current.get(id) ?? 0;
			if (
				!shouldRefreshSelectedConversation({
					conversation,
					lastHydratedAt: lastHydrated,
					now: Date.now(),
					freshnessMs: HYDRATION_FRESHNESS_MS,
				})
			) {
				return undefined;
			}
			return refreshConversations([id]);
		},
		[refreshConversations, localConversations],
	);
	useConversationCacheEffect({
		workspaceId,
		cacheOwnerId: currentOperator?.id,
		conversationId: selectedConversation?.id,
		selectedLastMessageAt: selectedConversation?.lastMessageAt,
		refreshConversations: cacheRefreshConversations,
		applyOptimisticMessages,
		// BORD-512 P2-B: fence async work against lifecycle clears.
		getLifecycleGeneration: getInboxCacheLifecycleGeneration,
	});
	const getSelectedConversationIdForIdleRefresh = useCallback(
		() => selectedConversationIdRef.current || null,
		[],
	);
	useInboxIdleRefresh({
		refreshConversations,
		getSelectedConversationId: getSelectedConversationIdForIdleRefresh,
	});

	// BORD-513: realtime → cache bridge. Behind kill switches, default OFF.
	// When enabled, the bridge funnels Broadcast events into a
	// syncConversationMessages('both') call so the cache picks up new
	// rows AND status mutations on already-cached rows. The bridge has
	// its own 250 ms per-conversation debounce. The existing
	// queueConversationRefresh path remains as the safety net.
	//
	// BORD-512 P2-C-1: bridge is now gated by BOTH the existing cache mode
	// (`flags.enabled`) AND a dedicated `flags.bridgeEnabled` kill switch
	// (NEXT_PUBLIC_INBOX_BRIDGE_ENABLED). The dedicated switch defaults
	// OFF so we can flip it on per-environment without a code change.
	// PostHog metrics for queue-drop and dispatch latency flow through
	// the bridge's `onMetric` hook into the inbox-cache event sink.
	//
	// BORD-781 P2-C-2: bridge construction is done inside an effect (not
	// useMemo) so the StrictMode-double-effect lifecycle in dev does
	// NOT permanently dispose the bridge. Pattern: build-in-effect →
	// setState → channel-ref mirror updates in a useLayoutEffect.
	//
	// Note on the AC #2 "channel handlers see bridge stable across
	// re-renders" requirement: the previous `useEffect`+ref pattern
	// dropped the first event after a workspace switch (the ref was
	// null between the render and the effect commit). The
	// build-in-effect approach preserves a one-render window where
	// the bridge is null, BUT:
	//   (a) Supabase events are always async-after-commit; by the
	//       time a broadcast arrives post-switch, the bridge has
	//       committed and the ref is mirrored.
	//   (b) The existing queueConversationRefresh path (120 ms
	//       debounce) is the documented safety net for this exact
	//       gap, so any single dropped event is recovered.
	const [realtimeCacheBridge, setRealtimeCacheBridge] =
		useState<RealtimeCacheBridge | null>(null);
	useEffect(() => {
		if (!workspaceId || !currentOperator?.id) {
			setRealtimeCacheBridge(null);
			return undefined;
		}
		if (typeof window === "undefined") return undefined;
		if (!isIndexedDBAvailable()) return undefined;
		const flags = getInboxCacheFlags();
		// Note: flags are read at effect-time; subsequent runtime
		// overrides via window.__inboxLocalCache do NOT rebuild the
		// bridge mid-session. QA flag toggles require a reload.
		if (!flags.enabled && !flags.metrics) {
			setRealtimeCacheBridge(null);
			return undefined;
		}
		if (!flags.bridgeEnabled) {
			setRealtimeCacheBridge(null);
			return undefined;
		}
		let bridge: RealtimeCacheBridge | null = null;
		try {
			const store = getInboxCacheStore();
			const boundWorkspaceId = workspaceId;
			const boundOperatorId = currentOperator.id;
			bridge = bridgeRealtimeBroadcastsToCache({
				workspaceId: boundWorkspaceId,
				cacheOwnerId: boundOperatorId,
				store,
				payloadDirectEnabled: flags.bridgePayloadDirect,
				onMetric: (metric) => {
					switch (metric.kind) {
						case "queue_drop":
							captureBridgeQueueDrop({
								workspace_id: boundWorkspaceId,
								conversation_id: metric.conversationId,
								queue_depth: metric.queueDepth,
								in_flight: metric.inFlight,
							});
							return;
						case "lru_evict":
							captureBridgeLruEvict({
								workspace_id: boundWorkspaceId,
								conversation_id: metric.conversationId,
								map_size: metric.mapSize,
							});
							return;
						case "dispatch":
							captureBridgeDispatch({
								workspace_id: boundWorkspaceId,
								conversation_id: metric.conversationId,
								latency_ms: metric.latencyMs,
								queue_wait_ms: metric.queueWaitMs,
								sync_ms: metric.syncMs,
								outcome: metric.outcome,
								payload_present: metric.payloadPresent,
								payload_applied: metric.payloadApplied,
								fallback_used: metric.fallbackUsed,
								sync_status: metric.syncStatus,
							});
							return;
					}
				},
			});
		} catch {
			bridge = null;
		}
		// React's useState treats functions passed to the setter as
		// updater callbacks. The bridge IS a function (callable with
		// .dispose attached), so we wrap the setter call in a thunk
		// so React stores the bridge itself.
		setRealtimeCacheBridge(() => bridge);
		return () => {
			// BORD-781 P2-C-2: dispose drains pending, aborts in-flight,
			// short-circuits late callbacks — closes the data-sovereignty
			// hole where old-scope syncs kept writing to Dexie under the
			// OLD (workspaceId, cacheOwnerId) after a switch.
			bridge?.dispose();
			// Clear the mirror ref if it still points at the bridge we
			// just disposed — guards against a stale read between effect
			// cleanup and the next render's mirror-update.
			if (realtimeCacheBridgeRef.current === bridge) {
				realtimeCacheBridgeRef.current = null;
			}
		};
	}, [workspaceId, currentOperator?.id]);

	// BORD-781 P2-C-2: mirror the React-state bridge into a ref so the
	// channel-subscription effect (which reads via the ref in its event
	// handlers) sees a stable reference for the lifetime of a render.
	// useLayoutEffect (not render-phase assignment) keeps the ref-write
	// strict-mode-safe and tolerant of concurrent-render discards.
	const realtimeCacheBridgeRef = useRef<RealtimeCacheBridge | null>(null);
	useLayoutEffect(() => {
		realtimeCacheBridgeRef.current = realtimeCacheBridge;
	}, [realtimeCacheBridge]);

	// v0.18.51 floating-bubble composer: auto-resize the textarea between
	// 5 rows (default) and 7 rows (max). Past 7 rows, the textarea stops
	// growing and shows an internal scrollbar so a long draft can never
	// dominate the chat pane. The Textarea element also carries the
	// `max-h-[10.5rem] overflow-y-auto resize-none` CSS classes as a safety
	// net (matches the spec) and `min-h-[7.5rem]` for the 5-row default
	// height (the row reclaimed from the retired SendModeHint caption).
	// Reuses the existing `composeRef` already attached to the Textarea.
	// useLayoutEffect (not useEffect) so the height is applied before the
	// browser paints — otherwise the user sees a one-frame flash at the
	// old height on every keystroke.
	const COMPOSER_MIN_HEIGHT_PX = 120; // 7.5rem = 5 rows × 1.5rem × 16px
	const COMPOSER_MAX_HEIGHT_PX = 168; // 10.5rem = 7 rows × 1.5rem × 16px
	useLayoutEffect(() => {
		const el = composeRef.current;
		if (!el) return;
		// Reset to auto so scrollHeight reflects the new content height
		// (otherwise the previous height clamps the measurement).
		el.style.height = "auto";
		// If the draft is empty, collapse back to the 4-row default.
		if (!draft) {
			el.style.height = `${COMPOSER_MIN_HEIGHT_PX}px`;
			return;
		}
		const next = Math.min(el.scrollHeight, COMPOSER_MAX_HEIGHT_PX);
		el.style.height = `${next}px`;
	}, [draft]);

	// Mirror the realtime callbacks into refs so the channel-subscription
	// effect can read the latest versions WITHOUT listing them as
	// dependencies. Previously the effect depended on refreshConversations,
	// onInboundMessage and buildNotificationForRealtimePayload; the first of
	// these transitively depends on the active label/assignee/archived
	// filters (via appendConversationFilterParams), so every filter change
	// tore down and reopened all three broadcast channels — the socket churn
	// surfaced in the browser console as "WebSocket is closed before the
	// connection is established" and dropped realtime events during the
	// reconnect window. Keying the effect on [workspaceId] alone and reading
	// these through refs keeps a single stable connection for the session.
	const refreshConversationsRef = useRef(refreshConversations);
	const onInboundMessageRef = useRef(onInboundMessage);
	const buildNotificationForRealtimePayloadRef = useRef(
		buildNotificationForRealtimePayload,
	);
	useLayoutEffect(() => {
		refreshConversationsRef.current = refreshConversations;
		onInboundMessageRef.current = onInboundMessage;
		buildNotificationForRealtimePayloadRef.current =
			buildNotificationForRealtimePayload;
	}, [
		refreshConversations,
		onInboundMessage,
		buildNotificationForRealtimePayload,
	]);

	// BORD: realtime keepalive plumbing. The realtime effect (keyed on
	// workspaceId) stashes the live Supabase client + the workspace broadcast
	// subscription handle here so the keepalive hook can probe connection
	// health and force a reconnect + catch-up refetch when the tab wakes from
	// sleep/background — without re-running the subscription effect.
	const keepaliveClientRef = useRef<ReturnType<
		typeof createBrowserSupabaseClient
	> | null>(null);
	const workspaceBroadcastRef = useRef<{
		readonly unsubscribe: () => void;
		readonly reconnect: () => void;
	} | null>(null);
	// BORD-922: per-workspace proactive-draft generation timeout (ms), kept in
	// a ref so the realtime `started` handler (which fires on a per-conversation
	// basis) can read the most-recent value without re-subscribing. The
	// settings endpoint returns the per-workspace value; we refresh it on
	// workspace change and after every settings save.
	const proactiveDraftTimeoutMsRef = useRef<number>(5 * 60_000);
	// BORD-922: per-conversation self-timeout timers. The realtime `failed`
	// broadcast is the primary path that retires the violet "thinking" cell;
	// these timers are the SAFETY NET for when the broadcast is missed
	// (realtime drop, app tab backgrounded, etc). Keyed by conversationId.
	const selfTimeoutRegistry = useRef<
		Map<string, ReturnType<typeof setTimeout>>
	>(new Map());
	// Connection-status state driven by BOTH the channel subscribe-status
	// callback (immediate transitions) and the keepalive heartbeat (periodic
	// truth). Surfaced as a non-silent banner so a dead socket is visible.
	const [realtimeConnectionStatus, setRealtimeConnectionStatus] =
		useState<RealtimeConnectionStatus>("connected");
	const {
		connectionStatus: keepaliveStatus,
		noteChannelDegraded: noteRealtimeChannelDegraded,
	} = useRealtimeKeepalive({
		enabled: Boolean(workspaceId),
		// BORD-1101 (FE-11): opt-in — skip the wake re-join + 250-row catch-up
		// while the socket is healthy and the tab was only briefly away.
		wakeRecovery: isInboxWakeSkipWhenHealthyEnabled()
			? "when_unhealthy"
			: "always",
		getClient: () => keepaliveClientRef.current,
		reconnect: () => {
			workspaceBroadcastRef.current?.reconnect();
		},
		onReconnected: () => {
			// Catch up on anything missed while the tab was asleep/offline:
			// full conversation-list refresh + the open thread.
			void refreshConversationsRef.current();
			const selectedId = selectedConversationIdRef.current;
			if (selectedId) {
				void refreshConversationsRef.current([selectedId]);
			}
			// BORD-1101 (review B1): and its drafts (no replay for drafts).
			draftsResyncRef.current?.request();
		},
	});
	const noteRealtimeChannelDegradedRef = useRef(noteRealtimeChannelDegraded);
	noteRealtimeChannelDegradedRef.current = noteRealtimeChannelDegraded;
	// The effective banner status is the worse of the two signals: a
	// heartbeat-detected reconnecting/offline wins over a stale "connected"
	// from the last SUBSCRIBED, and vice-versa a fresh CHANNEL_ERROR wins over
	// an optimistic heartbeat. Offline is the strongest signal.
	const effectiveConnectionStatus: RealtimeConnectionStatus =
		keepaliveStatus === "offline" || realtimeConnectionStatus === "offline"
			? "offline"
			: keepaliveStatus === "reconnecting" ||
					realtimeConnectionStatus === "reconnecting"
				? "reconnecting"
				: "connected";

	// Realtime subscription: Broadcast primary plus postgres_changes fallback.
	//
	// PR #905 moved inbox realtime to workspace Broadcast channels, but production
	// currently still needs the RLS-backed postgres_changes path as a safety net
	// for inbound customer messages while broadcast auth/publisher coverage settles.
	// Keep both paths so customer messages show as new without a manual refresh.
	//
	// BORD-513: when the realtime-cache bridge is active (kill switch on),
	// every conversation-id-bearing event is also dispatched to the bridge
	// so the local cache picks up new rows and status mutations. The bridge
	// has its own per-conversation debounce; the existing aggregate
	// refresh path remains as the safety net.
	//
	// Debounce: 120 ms coalescing window for burst events (e.g. campaign sends).
	// Aggregate/null-id events still trigger one debounced full refresh until all
	// webhook/worker producers emit conversation-scoped ids.
	useEffect(() => {
		// Frontend audit #2: one catch-up for what changed between the SSR read
		// and the moment realtime events arrive. It runs once both the
		// :messages and :conversations channels have joined, so nothing in
		// between is missed. It loads the usual broad page (250 rows): the
		// sidebar tabs and filters work on loaded rows, so the 60 SSR rows are
		// not enough. If the channels do not join in time, it runs anyway, and
		// once more when they join.
		const runMountCatchUp = (trigger: "subscribed" | "fallback") => {
			const state = mountCatchUpStateRef.current;
			if (state === "done") return;
			if (trigger === "fallback" && state !== "pending") return;
			mountCatchUpStateRef.current =
				trigger === "subscribed" ? "done" : "fallback";
			void refreshConversationsRef.current();
		};
		if (!workspaceId) {
			// No realtime: catch up on mount.
			runMountCatchUp("subscribed");
			return;
		}
		const mountCatchUpFallback =
			mountCatchUpStateRef.current === "pending"
				? setTimeout(
						() => runMountCatchUp("fallback"),
						MOUNT_CATCH_UP_FALLBACK_MS,
					)
				: null;
		const channelNames = workspaceChannelNames(workspaceId);
		const listChannels = new Set([
			channelNames.messages,
			channelNames.conversations,
		]);
		const joinedListChannels = new Set<string>();

		const supabase = createBrowserSupabaseClient();
		keepaliveClientRef.current = supabase;

		const dispatchToCacheBridge = (
			event: InboxRealtimeMessageEnvelope | string | null,
		) => {
			const bridgeEvent =
				typeof event === "string" ? { conversationId: event } : event;
			if (!bridgeEvent?.conversationId) return;
			const bridge = realtimeCacheBridgeRef.current;
			if (!bridge) return;
			void bridge(bridgeEvent).catch(() => {
				// Bridge swallows its own errors; this is belt-and-braces.
			});
		};

		const flushQueuedConversationRefresh = () => {
			const pendingIds = Array.from(pendingConversationRefreshIdsRef.current);
			pendingConversationRefreshIdsRef.current.clear();
			refreshDebounceRef.current = null;
			refreshQueueFirstAtRef.current = null;
			// Aggregate webhook/worker broadcasts may not know the affected
			// conversation ids. Preserve a debounced full refresh for those
			// events until every producer is conversation-scoped.
			if (pendingIds.length === 0 || !isInboxRefreshChunkingEnabled()) {
				void refreshConversationsRef.current(
					pendingIds.length > 0 ? pendingIds : undefined,
				);
				return;
			}
			// BORD-1101 (FE-02, flag): the route rejects more than 100 ids with a
			// 400 that used to be swallowed — split the set instead.
			for (const chunk of chunkConversationIds(pendingIds)) {
				void refreshConversationsRef.current(chunk);
			}
		};

		const queueConversationRefresh = (conversationId: string | null) => {
			if (conversationId) {
				pendingConversationRefreshIdsRef.current.add(conversationId);
				dispatchToCacheBridge(conversationId);
			}
			if (refreshDebounceRef.current) {
				clearTimeout(refreshDebounceRef.current);
			}
			let delayMs = REALTIME_REFRESH_DEBOUNCE_MS;
			if (isInboxRefreshChunkingEnabled()) {
				// BORD-1101 (FE-02, flag): a continuous storm (events < 120 ms
				// apart) no longer postpones the refresh indefinitely.
				const now = Date.now();
				refreshQueueFirstAtRef.current ??= now;
				delayMs = resolveRefreshQueueDelay({
					now,
					firstQueuedAt: refreshQueueFirstAtRef.current,
				});
			}
			refreshDebounceRef.current = setTimeout(
				flushQueuedConversationRefresh,
				delayMs,
			);
		};

		// BORD-1101 (FE-01, flag NEXT_PUBLIC_INBOX_REALTIME_DELTA_APPLY): an event
		// whose payload is applied to an already-loaded conversation needs no
		// envelope refetch. Conversations not loaded yet still refetch.
		const isLoadedConversation = (conversationId: string) =>
			localConversationsRef.current.some(
				(conversation) => conversation.id === conversationId,
			);
		const canApplyMessageAsDelta = (
			record: Record<string, unknown>,
			conversationId: string,
		) => {
			if (!isInboxRealtimeDeltaApplyEnabled()) return false;
			const conversation = localConversationsRef.current.find(
				(item) => item.id === conversationId,
			);
			return Boolean(
				conversation && buildMessageFromRealtimeRecord(record, conversation),
			);
		};
		const canApplyStatusAsDelta = (
			payload: Record<string, unknown>,
			conversationId: string,
		) =>
			isInboxRealtimeDeltaApplyEnabled() &&
			typeof payload.status === "string" &&
			(typeof payload.messageId === "string" ||
				typeof payload.message_id === "string" ||
				typeof payload.id === "string") &&
			isLoadedConversation(conversationId);

		const applyRealtimeRecord = (
			record: Record<string, unknown> | undefined,
			options: { readonly clearUnreadForOutbound?: boolean } = {},
		) => {
			if (!record) return;
			const conversationId = getConversationIdFromMessageRecord(record);
			if (!conversationId) return;
			let updated: Conversation[] | null = null;
			setLocalConversations((current) => {
				const conversation = current.find((item) => item.id === conversationId);
				const message = buildMessageFromRealtimeRecord(record, conversation);
				if (!message) return current;
				const next = applyRealtimeMessageToConversations({
					conversations: current,
					message,
					conversationId,
					selectedConversationId: selectedConversationIdRef.current || null,
					clearUnreadForOutbound: options.clearUnreadForOutbound,
				});
				updated = next;
				return next;
			});
			if (updated) {
				localConversationsRef.current = updated;
			}
		};

		const applyRealtimeStatus = (
			payload: Record<string, unknown> | undefined,
		) => {
			if (!payload) return;
			let updated: Conversation[] | null = null;
			setLocalConversations((current) => {
				const next = applyRealtimeStatusToConversations({
					conversations: current,
					payload,
					selectedConversationId: selectedConversationIdRef.current || null,
				});
				updated = next;
				return next;
			});
			if (updated) {
				localConversationsRef.current = updated;
			}
		};

		// ── Broadcast subscription via @repo/realtime ───────────────────────
		const workspaceBroadcast = subscribeToWorkspaceBroadcast(
			supabase,
			workspaceId,
			{
				onMessageNew: (payload) => {
					const cid =
						typeof payload.conversationId === "string"
							? payload.conversationId
							: typeof payload.conversation_id === "string"
								? payload.conversation_id
								: null;
					const payloadRecord = payload as Record<string, unknown>;
					const appliedAsDelta =
						cid !== null && canApplyMessageAsDelta(payloadRecord, cid);
					applyRealtimeRecord(payloadRecord, {
						clearUnreadForOutbound: true,
					});
					if (cid) {
						dispatchToCacheBridge({
							conversationId: cid,
							message:
								payloadRecord.message &&
								typeof payloadRecord.message === "object" &&
								!Array.isArray(payloadRecord.message)
									? (payloadRecord.message as Record<string, unknown>)
									: undefined,
							conversation:
								payloadRecord.conversation &&
								typeof payloadRecord.conversation === "object" &&
								!Array.isArray(payloadRecord.conversation)
									? (payloadRecord.conversation as Record<string, unknown>)
									: undefined,
						});
					}
					if (appliedAsDelta && cid) {
						dispatchToCacheBridge(cid);
					} else {
						queueConversationRefresh(cid);
					}
					// BORD-1101 (review B1): any event may follow a server-side
					// draft; resync the open conversation's drafts (throttled).
					draftsResyncRef.current?.request();
					const notification =
						buildNotificationForRealtimePayloadRef.current(payload);
					if (notification) {
						onInboundMessageRef.current(
							cid ?? notification.conversationId,
							notification,
						);
					}
				},
				onMessageUpdated: (payload) => {
					const cid = getConversationIdFromMessageRecord(payload);
					const appliedAsDelta =
						cid !== null && canApplyStatusAsDelta(payload, cid);
					applyRealtimeStatus(payload);
					draftsResyncRef.current?.request();
					if (appliedAsDelta && cid) {
						dispatchToCacheBridge(cid);
						return;
					}
					queueConversationRefresh(cid);
				},
				onConversationUpdated: (payload) => {
					queueConversationRefresh(
						typeof payload.conversationId === "string"
							? payload.conversationId
							: typeof payload.id === "string"
								? payload.id
								: null,
					);
					draftsResyncRef.current?.request();
				},
				onConversationCreated: (payload) => {
					queueConversationRefresh(
						typeof payload.conversationId === "string"
							? payload.conversationId
							: typeof payload.id === "string"
								? payload.id
								: null,
					);
				},
				onConnectorDraftRunOutcome: (payload) => {
					// BORD-738/BORD-909 connector-draft lifecycle broadcast. Worker
					// proactive/auto-send-first jobs now surface in the same
					// per-conversation Draft-with-me status store, so the header robot
					// pulses purple while GBCA is in-flight, then flips green/amber/red
					// once pending-draft refresh reveals the terminal route.
					// BORD-922: schedule / cancel a per-conversation client-side
					// self-timeout so a missed `failed` broadcast (realtime drop,
					// backgrounded tab) cannot leave the cell violet indefinitely.
					// The realtime broadcast is still the primary retire path; the
					// self-timeout only fires when the broadcast never arrived.
					const cancelSelfTimeout = (conversationId: string) => {
						const handle = selfTimeoutRegistry.current.get(conversationId);
						if (handle !== undefined) {
							clearTimeout(handle);
							selfTimeoutRegistry.current.delete(conversationId);
						}
					};
					const scheduleSelfTimeout = (conversationId: string) => {
						cancelSelfTimeout(conversationId);
						// Generous multiplier: per-call timeout (default 300s) ×
						// (maxRetries + 1) wall-clock attempts + 30s grace. With the
						// default settings (300s, 3 retries) this is 300s × 4 + 30s
						// = 1230s = 20.5 min. Operator sees a red cell only when
						// the worker has been completely unable to broadcast a
						// terminal outcome across all retries.
						const perCallMs = proactiveDraftTimeoutMsRef.current;
						const safetyMs = 30_000;
						const selfTimeoutMs = perCallMs * 4 + safetyMs;
						const handle = setTimeout(() => {
							selfTimeoutRegistry.current.delete(conversationId);
							const run =
								useGbAgentDraftRunsStore.getState().runs[conversationId];
							// Only fire if the run is STILL in-flight (status
							// "streaming"); a completed/failed/cancelled run is
							// already terminal and the cell is in its final color.
							if (!run || run.status !== "streaming") return;
							useGbAgentDraftRunsStore.getState().setRun(conversationId, {
								status: "error",
								phase: "failed",
								startedAt: null,
								timeoutMs: null,
								lastError: {
									message: "generation_timed_out_client_side",
									detail: `no terminal broadcast within ${Math.round(
										selfTimeoutMs / 1000,
									)}s of started`,
									at: new Date().toISOString(),
								},
							});
							queueConversationRefresh(conversationId);
						}, selfTimeoutMs);
						selfTimeoutRegistry.current.set(conversationId, handle);
					};
					const cid =
						typeof payload.conversationId === "string"
							? payload.conversationId
							: null;
					const status =
						payload.status === "started" ||
						payload.status === "completed" ||
						payload.status === "failed"
							? payload.status
							: null;
					if (!cid || !status) return;
					const runStore = useGbAgentDraftRunsStore.getState();
					const runId =
						typeof payload.runId === "string" ? payload.runId : null;
					const inboundMessageId =
						typeof payload.inboundMessageId === "string"
							? payload.inboundMessageId
							: null;
					if (status === "started") {
						// BORD-922: stamp startedAt so the per-conversation
						// self-timeout (declared below) can flip the cell red
						// when the worker's `failed` broadcast is missed
						// (realtime drop, backgrounded tab, etc).
						runStore.setRun(cid, {
							...IDLE_RUN,
							status: "streaming",
							phase: "thinking",
							inboundMessageId,
							sessionId: runId,
							startedAt: new Date().toISOString(),
							timeoutMs: proactiveDraftTimeoutMsRef.current,
						});
						scheduleSelfTimeout(cid);
						queueConversationRefresh(cid);
						return;
					}
					if (status === "failed") {
						// A terminal failed broadcast cancels any pending
						// self-timeout — the realtime channel already won.
						cancelSelfTimeout(cid);
						runStore.setRun(cid, {
							status: "error",
							phase: "failed",
							startedAt: null,
							timeoutMs: null,
							lastError: {
								message:
									typeof payload.reason === "string"
										? payload.reason
										: "connector_draft_run_failed",
								at: new Date().toISOString(),
							},
						});
						queueConversationRefresh(cid);
						return;
					}
					// BORD-922: terminal `completed` broadcast also retires the
					// per-conversation self-timeout — the realtime channel won.
					cancelSelfTimeout(cid);
					// Soft-end (PR B): a completed broadcast now carries the terminal
					// shape. When the connector chose SILENCE, settle the run as a quiet
					// terminal success so the cell shows no badge instead of inheriting
					// a stale violet/green state or (worse) an amber "needs human".
					// Older workers omit these fields entirely — in that case fall back
					// to the previous behaviour (clear the timers and refresh drafts).
					const connectorStatus =
						typeof payload.connectorStatus === "string"
							? payload.connectorStatus
							: null;
					const broadcastRoute =
						typeof payload.route === "string" ? payload.route : null;
					if (connectorStatus === "no_reply" || broadcastRoute === "no_reply") {
						runStore.setRun(cid, {
							status: "final",
							phase: "no_reply",
							terminalDisposition: "no_reply",
							handoffReason: null,
							noReplyReason:
								typeof payload.noReplyReason === "string"
									? payload.noReplyReason
									: null,
							startedAt: null,
							timeoutMs: null,
						});
						// Soft-end follow-up (adversarial review, MEDIUM): still refresh
						// pending drafts. This run created none, but the conversation may
						// carry an UNRELATED pending draft (e.g. an older amber
						// human_review handoff). fetchPendingDrafts is what re-asserts a
						// real draft's disposition over this quiet `no_reply` state, so
						// skipping it could hide a draft the operator still needs to see
						// until they happened to reselect the conversation.
						void fetchPendingDraftsRef.current(cid);
						queueConversationRefresh(cid);
						return;
					}
					runStore.setRun(cid, {
						startedAt: null,
						timeoutMs: null,
					});
					void fetchPendingDraftsRef.current(cid);
					queueConversationRefresh(cid);
				},
				onTypingStart: () => {
					// Typing indicators — not yet displayed in inbox UI.
				},
				onTypingStop: () => {
					// Typing indicators — not yet displayed in inbox UI.
				},
				onConnectionStatus: (status, channel) => {
					// Mirror channel subscribe status into the keepalive banner so
					// a dead/recovering socket is visible instead of silent. The
					// heartbeat in useRealtimeKeepalive is the periodic safety net;
					// this gives an immediate signal on transitions.
					if (status === "SUBSCRIBED") {
						setRealtimeConnectionStatus("connected");
						if (listChannels.has(channel)) {
							joinedListChannels.add(channel);
						}
						if (joinedListChannels.size === listChannels.size) {
							if (mountCatchUpFallback !== null) {
								clearTimeout(mountCatchUpFallback);
							}
							runMountCatchUp("subscribed");
						}
					} else if (
						status === "CHANNEL_ERROR" ||
						status === "TIMED_OUT" ||
						status === "CLOSED"
					) {
						// A channel error means broadcasts may have been missed: the
						// next wake must catch up even under the healthy-skip policy.
						noteRealtimeChannelDegradedRef.current(status);
						setRealtimeConnectionStatus("reconnecting");
					}
				},
			},
		);
		workspaceBroadcastRef.current = workspaceBroadcast;

		// Legacy broadcast events arriving on :conversations channel
		// (message_received, message_status_updated from @repo/database broadcastEvent).
		// subscribeToWorkspaceBroadcast opens :messages + :conversations so these arrive
		// via onMessageNew / onMessageUpdated above once server publish aligns.
		// The legacy MESSAGE_RECEIVED / CONVERSATION_UPDATED constants are handled
		// by the onMessageNew/onConversationUpdated callbacks transparently because
		// subscribeToWorkspaceBroadcast matches both "message.new" and "message_received"
		// event strings.

		return () => {
			if (mountCatchUpFallback !== null) {
				clearTimeout(mountCatchUpFallback);
			}
			if (refreshDebounceRef.current) {
				clearTimeout(refreshDebounceRef.current);
				refreshDebounceRef.current = null;
			}
			pendingConversationRefreshIdsRef.current.clear();
			refreshQueueFirstAtRef.current = null;
			draftsResyncRef.current?.cancel();
			workspaceBroadcast.unsubscribe();
			if (workspaceBroadcastRef.current === workspaceBroadcast) {
				workspaceBroadcastRef.current = null;
			}
		};
		// Intentionally keyed on workspaceId alone: the realtime callbacks are
		// read through refs (see refreshConversationsRef et al. above) so a
		// filter change no longer re-subscribes the broadcast socket.
	}, [workspaceId]);

	// BORD-922: refresh the per-workspace proactive-draft generation timeout
	// from the settings endpoint on every workspace change. The ref is the
	// single source of truth for the per-conversation self-timeout (declared
	// in the realtime subscription above); this effect only repopulates the
	// ref so the next `started` broadcast uses the workspace's current
	// setting (operators change the value from the GB-Agent settings panel,
	// the realtime subscription doesn't re-fire).
	useEffect(() => {
		let cancelled = false;
		if (!workspaceId) {
			proactiveDraftTimeoutMsRef.current = 5 * 60_000;
			return () => {
				cancelled = true;
			};
		}
		void fetch("/api/settings/connectors/gb-agent/settings")
			.then(async (response) => {
				if (!response.ok) return null;
				const body = (await response.json().catch(() => null)) as {
					readonly settings?: {
						readonly proactiveDraftGenerationTimeoutSeconds?: unknown;
					};
				} | null;
				const raw = body?.settings?.proactiveDraftGenerationTimeoutSeconds;
				return typeof raw === "number" && Number.isFinite(raw) ? raw : null;
			})
			.then((seconds) => {
				if (cancelled) return;
				if (seconds !== null) {
					proactiveDraftTimeoutMsRef.current = Math.max(30, seconds) * 1000;
				}
			})
			.catch(() => {
				// Settings fetch failure is non-fatal — fall back to the
				// default 5 min the ref was initialised with.
			});
		return () => {
			cancelled = true;
			// Cancel every pending per-conversation self-timeout on
			// workspace change so a stale violet cell from the previous
			// workspace cannot leak into the new one.
			for (const handle of selfTimeoutRegistry.current.values()) {
				clearTimeout(handle);
			}
			selfTimeoutRegistry.current.clear();
		};
	}, [workspaceId]);

	const latestThreadMessage = threadMessages.at(-1) ?? null;
	useEffect(() => {
		const conversationId = selectedConversation?.id;
		if (!conversationId) return;
		const seed = getDraftSeed(conversationId);
		if (
			shouldClearStaleComposerSeed({
				currentDraft: draft,
				latestMessage: latestThreadMessage,
				messages: threadMessages,
				seed,
			})
		) {
			clearDraft(conversationId);
			clearComposerAmber();
		}
	}, [
		clearComposerAmber,
		clearDraft,
		draft,
		getDraftSeed,
		latestThreadMessage,
		selectedConversation?.id,
		threadMessages,
	]);

	const clearComposer = useCallback(() => {
		if (!isRenderedChat()) return;
		const conversationId = selectedId;
		editSeededDraftIdRef.current[conversationId] = null;
		editSeededDraftContentRef.current[conversationId] = null;
		clearDraftSeed(conversationId);
		clearDraft(conversationId);
		clearComposerAmber();
		setStagedReply(null);
		setDraftWithMeInlineError(null);
	}, [
		selectedId,
		isRenderedChat,
		clearComposerAmber,
		clearDraft,
		clearDraftSeed,
	]);

	const enqueuePendingSend = useCallback(
		(request: PendingSendRequest) => {
			setPendingSends((current) => [...current, request]);
			setFailedSends((current) =>
				current.filter(
					(failed) => failed.request.localMessageId !== request.localMessageId,
				),
			);
			setSendError(null);
			setLocalConversations((current) =>
				current.map((conversation) => {
					if (conversation.id !== request.conversationId) {
						return conversation;
					}
					return {
						...conversation,
						...withLocalInboxActivity(conversation, request.message.createdAt),
						unreadCount: 0,
						messages: [...conversation.messages, request.message],
					};
				}),
			);

			void (async () => {
				try {
					const serverMessage = await sendPendingMessage(request);
					setLocalConversations((current) =>
						current.map((conversation) =>
							conversation.id === request.conversationId
								? markPendingSendAccepted(conversation, request, serverMessage)
								: conversation,
						),
					);
				} catch (error) {
					const message =
						error instanceof Error
							? error.message
							: t("errors.failedToSendMessage");
					setLocalConversations((current) =>
						current.map((conversation) =>
							conversation.id === request.conversationId
								? markPendingSendFailed(conversation, request.localMessageId)
								: conversation,
						),
					);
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
		[t],
	);

	const queueDraftSend = useCallback(
		({
			conversationId,
			body,
			payload,
			templateName,
			replyTo,
		}: {
			readonly conversationId: string;
			readonly body: string;
			readonly payload: PendingSendPayload;
			readonly templateName?: string;
			readonly replyTo?: {
				readonly providerMessageId: string;
				readonly messageId: string;
			};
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
				authorLabel: currentOperator?.name,
				media: optimisticTemplateHeaderMedia,
				quotedProviderMessageId: replyTo?.providerMessageId,
			});
			const payloadWithClientId: PendingSendPayload = {
				...payload,
				clientMessageId: optimisticMessage.id,
				...(replyTo
					? {
							replyToProviderMessageId: replyTo.providerMessageId,
							replyToMessageId: replyTo.messageId,
						}
					: {}),
			};
			enqueuePendingSend({
				conversationId,
				localMessageId: optimisticMessage.id,
				message: optimisticMessage,
				payload: payloadWithClientId,
			});
		},
		[enqueuePendingSend, currentOperator?.name],
	);

	const retryPendingSend = useCallback(
		(request: PendingSendRequest) => {
			setFailedSends((current) =>
				current.filter(
					(failed) => failed.request.localMessageId !== request.localMessageId,
				),
			);
			setLocalConversations((current) =>
				current.map((conversation) => {
					if (conversation.id !== request.conversationId) {
						return conversation;
					}
					return {
						...conversation,
						messages: conversation.messages.filter(
							(message) => message.id !== request.localMessageId,
						),
					};
				}),
			);
			const retryMessage = buildOptimisticMessage({
				body: request.message.body,
				sendMode: request.payload.sendMode,
				templateName: request.message.templateName,
				media: request.message.media,
			});
			const retryPayload: PendingSendPayload = request.payload;
			enqueuePendingSend({
				...request,
				localMessageId: retryMessage.id,
				message: retryMessage,
				payload: retryPayload,
			});
		},
		[enqueuePendingSend],
	);

	const sendDraft = useCallback(
		async (mode: "freeform" | "template") => {
			const selectedConversationId = selectedId;
			const trimmedDraft = draft.trim();
			if (
				!isCurrentSelection() ||
				isUploading ||
				!trimmedDraft ||
				getDraft(selectedConversationId) !== draft
			) {
				return;
			}
			const seededDraftId =
				editSeededDraftIdRef.current[selectedConversationId] ?? null;
			const seededDraft = seededDraftId
				? selectedPendingDrafts.find(
						(pendingDraft) => pendingDraft.id === seededDraftId,
					)
				: undefined;

			const selectedTemplate =
				mode === "template" && selectedTemplateId !== NO_TEMPLATE_VALUE
					? inboxTemplates.find(
							(template) => template.id === selectedTemplateId,
						)
					: undefined;

			if (mode === "template" && isWebsiteWidgetConversation) {
				setSendError("Templates are WhatsApp-only for now.");
				return;
			}

			if (mode === "template" && seededDraft) {
				setSendError(t("drafts.errors.sendSeededDraftAsTemplate"));
				return;
			}
			if (seededDraftId && !seededDraft) {
				editSeededDraftIdRef.current[selectedConversationId] = null;
				editSeededDraftContentRef.current[selectedConversationId] = null;
			}

			if (mode === "template" && !selectedTemplate) {
				setSendError(t("errors.selectTemplateBeforeSending"));
				return;
			}

			if (
				mode === "freeform" &&
				hasDuplicateOutboundMessageBody(threadMessages, trimmedDraft) &&
				typeof window !== "undefined" &&
				!window.confirm(t("errors.confirmDuplicateMessageSend"))
			) {
				return;
			}

			if (mode === "freeform" && seededDraft) {
				const acceptSeededDraft = acceptSeededDraftRef.current;
				if (acceptSeededDraft) {
					const accepted = await acceptSeededDraft(seededDraft);
					if (accepted) setStagedReply(null);
					return;
				}
				setSendError(t("drafts.errors.unableToAccept"));
				return;
			}

			// Threaded reply only applies to freeform text sends, and only when
			// the target has a providerMessageId (Meta rejects an unknown
			// context.message_id). Persisted messages have uuid ids, satisfying
			// the route's replyToMessageId validation.
			const replyTo =
				mode === "freeform" && stagedReply?.providerMessageId
					? {
							providerMessageId: stagedReply.providerMessageId,
							messageId: stagedReply.id,
						}
					: undefined;

			queueDraftSend({
				conversationId: selectedConversationId,
				body: trimmedDraft,
				templateName: selectedTemplate?.name,
				replyTo,
				payload: {
					body: trimmedDraft,
					sendMode: mode,
					clientMessageId: "",
					templateName: selectedTemplate?.name,
				},
			});
			clearDraft(selectedConversationId);
			clearComposerAmber();
			setStagedReply(null);
		},
		[
			draft,
			selectedId,
			isCurrentSelection,
			isUploading,
			getDraft,
			selectedPendingDrafts,
			inboxTemplates,
			isWebsiteWidgetConversation,
			queueDraftSend,
			selectedTemplateId,
			clearDraft,
			clearComposerAmber,
			stagedReply,
			threadMessages,
			t,
		],
	);

	// ── Send template with filled variables ───────────────────────────────────
	const sendDraftWithComponents = useCallback(
		(
			mode: "template",
			override: {
				body: string;
				templateComponents: import("@repo/whatsapp").TemplateComponent[];
				templateLocale?: string;
				headerImageUrl?: string;
			},
		) => {
			if (!isCurrentSelection() || isUploading) return;
			const selectedConversationId = selectedId;

			const selectedTemplate =
				selectedTemplateId !== NO_TEMPLATE_VALUE
					? inboxTemplates.find((t) => t.id === selectedTemplateId)
					: undefined;

			if (isWebsiteWidgetConversation) {
				setSendError("Templates are WhatsApp-only for now.");
				return;
			}

			if (!selectedTemplate) {
				setSendError(t("errors.selectTemplateBeforeSending"));
				return;
			}

			const seededDraftId =
				editSeededDraftIdRef.current[selectedConversationId] ?? null;
			const seededDraft = seededDraftId
				? selectedPendingDrafts.find(
						(pendingDraft) => pendingDraft.id === seededDraftId,
					)
				: undefined;
			if (seededDraft) {
				setSendError(t("drafts.errors.sendSeededDraftAsTemplate"));
				return;
			}
			if (seededDraftId && !seededDraft) {
				editSeededDraftIdRef.current[selectedConversationId] = null;
				editSeededDraftContentRef.current[selectedConversationId] = null;
			}

			queueDraftSend({
				conversationId: selectedConversationId,
				body: override.body,
				templateName: selectedTemplate.name,
				payload: {
					body: override.body,
					sendMode: mode,
					clientMessageId: "",
					templateName: selectedTemplate.name,
					templateLocale: override.templateLocale,
					templateComponents: override.templateComponents,
					headerImageUrl: override.headerImageUrl,
				},
			});
			clearDraft(selectedConversationId);
			clearComposerAmber();
		},
		[
			selectedId,
			isCurrentSelection,
			isUploading,
			selectedTemplateId,
			inboxTemplates,
			isWebsiteWidgetConversation,
			selectedPendingDrafts,
			queueDraftSend,
			clearDraft,
			clearComposerAmber,
		],
	);

	// ── Send attachment (media message) ─────────────────────────────────────
	const beginAttachmentSend = useCallback(() => {
		if (!isCurrentSelection() || isUploading) return;
		if (isWebsiteWidgetConversation) {
			updateAttachment(selectedId, {
				selection,
				error: "Attachments are WhatsApp-only for now.",
			});
			return;
		}

		setSendError(null);
		const pending = { selection, uploading: true };
		updateAttachment(selectedId, pending);
		const isCurrent = () => attachmentsRef.current.get(selectedId) === pending;
		return {
			conversationId: selectedId,
			isCurrent,
			finish(error?: string) {
				if (!isCurrent()) return;
				updateAttachment(
					selectedId,
					error === undefined ? null : { selection, error },
				);
			},
		};
	}, [
		selectedId,
		isCurrentSelection,
		selection,
		isUploading,
		isWebsiteWidgetConversation,
		updateAttachment,
	]);

	const sendAttachment = useCallback(async () => {
		if (!attachedFile) return;
		const send = beginAttachmentSend();
		if (!send) return;
		const selectedConversationId = send.conversationId;

		try {
			// 1. Upload the file
			const formData = new FormData();
			formData.append("file", attachedFile);
			const uploadRes = await fetch(
				`/api/inbox/conversations/${selectedConversationId}/attachments`,
				{ method: "POST", body: formData },
			);
			if (!uploadRes.ok) {
				const err = (await uploadRes.json().catch(() => ({}))) as {
					error?: string;
				};
				throw new Error(err.error ?? t("errors.uploadFailed"));
			}
			const uploadData = (await uploadRes.json()) as {
				publicUrl: string;
				previewUrl?: string;
				mediaType: "image" | "document" | "video";
				filename: string;
			};

			// 2. Optimistic message — include a media object so the bubble
			// renders thumbnails immediately while preserving the operator label.
			const optimisticCaption = draft.trim() || undefined;
			const localMessageId = createLocalMessageId();
			const optimisticMessage: Message = {
				id: localMessageId,
				direction: "outbound",
				deliveryStatus: "queued",
				sendMode: "media",
				authorLabel: currentOperator?.name ?? t("operatorFallback"),
				body: optimisticCaption ?? "",
				createdAt: new Date().toISOString(),
				meta: { mediaType: uploadData.mediaType },
				media: {
					type: uploadData.mediaType,
					// BORD-1109: previewUrl is the private-media route when enabled.
					url: uploadData.previewUrl ?? uploadData.publicUrl,
					caption: optimisticCaption,
					filename: uploadData.filename,
				},
			};

			let rollbackSnapshot: Pick<
				Conversation,
				"lastMessageAt" | "inboxSortAt"
			> | null = null;
			setLocalConversations((current) =>
				current.map((conversation) => {
					if (conversation.id !== selectedConversationId) return conversation;
					rollbackSnapshot = {
						lastMessageAt: conversation.lastMessageAt,
						inboxSortAt: conversation.inboxSortAt,
					};
					return {
						...conversation,
						...withLocalInboxActivity(
							conversation,
							optimisticMessage.createdAt,
						),
						unreadCount: 0,
						messages: [...conversation.messages, optimisticMessage],
					};
				}),
			);
			const captionAtSend = draft.trim();
			const clearedCaption =
				send.isCurrent() && getDraft(selectedConversationId) === draft;
			if (clearedCaption) clearDraft(selectedConversationId);

			// Both HTTP failures and transport rejection need the same local rollback.
			try {
				const sendRes = await fetch(
					`/api/inbox/conversations/${selectedConversationId}/messages`,
					{
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({
							body: captionAtSend || "",
							sendMode: "media",
							clientMessageId: localMessageId,
							mediaUrl: uploadData.publicUrl,
							mediaType: uploadData.mediaType,
							mediaFilename: uploadData.filename,
							...(captionAtSend ? { mediaCaption: captionAtSend } : {}),
						}),
					},
				);
				if (!sendRes.ok) {
					const errData = (await sendRes.json().catch(() => ({}))) as {
						error?: string;
						reason?: string;
						hint?: string;
					};
					// Prefer the human-readable hint, then reason, then error code.
					const displayMessage =
						errData.hint ??
						errData.reason ??
						errData.error ??
						t("errors.sendFailedWithStatus", { status: sendRes.status });
					throw new Error(displayMessage);
				}
			} catch (error) {
				// Roll back the optimistic bubble only in the originating thread.
				setLocalConversations((current) =>
					current.map((conversation) => {
						if (conversation.id !== selectedConversationId) return conversation;
						return {
							...conversation,
							lastMessageAt:
								rollbackSnapshot?.lastMessageAt ?? conversation.lastMessageAt,
							...(rollbackSnapshot && rollbackSnapshot.inboxSortAt !== undefined
								? { inboxSortAt: rollbackSnapshot.inboxSortAt }
								: {}),
							messages: conversation.messages.filter(
								(m) => m.id !== optimisticMessage.id,
							),
						};
					}),
				);
				if (
					clearedCaption &&
					captionAtSend &&
					send.isCurrent() &&
					!getDraft(selectedConversationId)
				) {
					storeDraft(selectedConversationId, captionAtSend);
				}
				throw error;
			}

			send.finish();
			await refreshConversations([selectedConversationId]);
		} catch (error) {
			send.finish(
				error instanceof Error
					? error.message
					: t("errors.failedToSendAttachment"),
			);
		}
	}, [
		attachedFile,
		beginAttachmentSend,
		draft,
		getDraft,
		storeDraft,
		clearDraft,
		refreshConversations,
		currentOperator?.name,
		t,
	]);

	// BORD-349: batch send path. Used when the user pastes / drops more
	// than one file at once. Semantics (see ./inbox/batch-send.ts):
	//   - text + N files (N>1) → text goes as its own freeform message,
	//     then each file as a bare media message.
	//   - no text + N files → each file as a bare media message.
	// A 150 ms gap between calls avoids Meta rate-limit bursts.
	const sendBatchFiles = useCallback(
		async (files: readonly File[]) => {
			if (files.length === 0) return;
			const send = beginAttachmentSend();
			if (!send) return;
			const cid = send.conversationId;

			const trimmed = draft.trim();
			const attachments = files.map((file, i) => ({
				id: `batch-${Date.now()}-${i}`,
				file,
			}));

			try {
				const result = await runBatchSend({
					trimmedText: trimmed,
					attachments,
					deps: {
						uploadAttachment: async (file) => {
							const fd = new FormData();
							fd.append("file", file);
							const uploadRes = await fetch(
								`/api/inbox/conversations/${cid}/attachments`,
								{ method: "POST", body: fd },
							);
							if (!uploadRes.ok) {
								const err = (await uploadRes.json().catch(() => ({}))) as {
									error?: string;
								};
								throw new Error(err.error ?? t("errors.uploadFailed"));
							}
							const data = (await uploadRes.json()) as {
								publicUrl: string;
								mediaType: "image" | "document" | "video" | "audio" | null;
								filename: string;
							};
							return {
								publicUrl: data.publicUrl,
								mediaType: data.mediaType,
								filename: data.filename,
							};
						},
						sendMediaMessage: async (meta, caption) => {
							const res = await fetch(
								`/api/inbox/conversations/${cid}/messages`,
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
									err.hint ??
										err.reason ??
										err.error ??
										`send_failed_${res.status}`,
								);
							}
						},
						sendFreeformMessage: async (text) => {
							const res = await fetch(
								`/api/inbox/conversations/${cid}/messages`,
								{
									method: "POST",
									headers: { "Content-Type": "application/json" },
									body: JSON.stringify({
										body: text,
										sendMode: "freeform",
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
									err.hint ??
										err.reason ??
										err.error ??
										`send_failed_${res.status}`,
								);
							}
						},
					},
				});
				if (
					result.failedCount === 0 &&
					trimmed.length > 0 &&
					send.isCurrent() &&
					getDraft(cid) === draft
				) {
					clearDraft(cid);
				}
				send.finish(
					result.failedCount > 0
						? t("errors.attachmentsFailed", {
								failedCount: result.failedCount,
								totalCount: attachments.length,
							})
						: undefined,
				);
				await refreshConversations([cid]);
			} catch (error) {
				send.finish(
					error instanceof Error
						? error.message
						: t("errors.failedToSendAttachments"),
				);
			}
		},
		[draft, beginAttachmentSend, getDraft, clearDraft, refreshConversations, t],
	);

	const approveDraft = useCallback(
		async (messageId: string) => {
			const cid = selectedConversationIdRef.current;
			if (!cid) return;
			try {
				const res = await fetch(
					`/api/inbox/conversations/${cid}/messages/${messageId}`,
					{
						method: "PATCH",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({ action: "approve" }),
					},
				);
				if (!res.ok) throw new Error("Approve failed");
				setIsRefreshingConversation(true);
				await refreshConversations([cid]);
			} catch (err) {
				console.error("Draft approve error:", err);
			} finally {
				setIsRefreshingConversation(false);
			}
		},
		[refreshConversations],
	);
	const handleApproveDraft = useCallback(
		(messageId: string) => {
			void approveDraft(messageId);
		},
		[approveDraft],
	);

	const dismissDraft = useCallback(
		async (messageId: string) => {
			const cid = selectedConversationIdRef.current;
			if (!cid) return;
			try {
				const res = await fetch(
					`/api/inbox/conversations/${cid}/messages/${messageId}`,
					{ method: "DELETE" },
				);
				if (!res.ok) throw new Error("Delete failed");
				setIsRefreshingConversation(true);
				await refreshConversations([cid]);
			} catch (err) {
				console.error("Message delete error:", err);
			} finally {
				setIsRefreshingConversation(false);
			}
		},
		[refreshConversations],
	);
	const handleDismissDraft = useCallback(
		(messageId: string) => {
			void dismissDraft(messageId);
		},
		[dismissDraft],
	);

	const _editDraft = useCallback(
		(body: string) => {
			const cid = selectedConversationIdRef.current;
			if (cid) {
				editSeededDraftIdRef.current[cid] = null;
				editSeededDraftContentRef.current[cid] = null;
				clearDraftSeed(cid);
				storeDraft(cid, body);
			}
		},
		[clearDraftSeed, storeDraft],
	);

	// ── Saved replies: insert canned text into compose ──────────────
	const insertSavedReply = useCallback(
		(text: string) => {
			const cid = selectedConversationIdRef.current;
			if (cid) {
				clearDraftSeed(cid);
				storeDraft(cid, (getDraft(cid) ?? "") + text);
			}
			composeRef.current?.focus();
		},
		[clearDraftSeed, getDraft, storeDraft],
	);

	const replaceDraftWithSlashShortcut = useCallback(
		(text: string) => {
			const cid = selectedConversationIdRef.current;
			if (!cid) return;
			editSeededDraftIdRef.current[cid] = null;
			editSeededDraftContentRef.current[cid] = null;
			clearDraftSeed(cid);
			storeDraft(cid, text);
			requestAnimationFrame(() => {
				composeRef.current?.focus();
				composeRef.current?.setSelectionRange(text.length, text.length);
			});
		},
		[clearDraftSeed, storeDraft],
	);

	// Insert an emoji at the current textarea cursor position (or append if
	// the textarea isn't focused). Falls back to plain append on the off
	// chance that the ref lost the selection range.
	const insertEmoji = useCallback(
		(emoji: string) => {
			const cid = selectedConversationIdRef.current;
			if (!cid) return;
			clearDraftSeed(cid);
			const ta = composeRef.current;
			const current = getDraft(cid) ?? "";
			if (
				ta &&
				typeof ta.selectionStart === "number" &&
				typeof ta.selectionEnd === "number"
			) {
				const start = ta.selectionStart;
				const end = ta.selectionEnd;
				const next = current.slice(0, start) + emoji + current.slice(end);
				storeDraft(cid, next);
				// Restore caret after React commits the new value.
				const newCaret = start + emoji.length;
				requestAnimationFrame(() => {
					if (composeRef.current) {
						composeRef.current.focus();
						composeRef.current.setSelectionRange(newCaret, newCaret);
					}
				});
				return;
			}
			storeDraft(cid, current + emoji);
			composeRef.current?.focus();
		},
		[clearDraftSeed, getDraft, storeDraft],
	);

	// ── AI drafts (message_drafts table via PR #307 routes) ────────────────

	const fetchPendingDrafts = useCallback(
		async (conversationId: string) => {
			if (!conversationId || draftsEndpointMissing) return;
			// BORD-1101 (review B1): this fetch covers every earlier resync
			// request for the open conversation (no double fetch).
			if (conversationId === selectedConversationIdRef.current) {
				draftsResyncRef.current?.noteFetchStarted();
			}
			try {
				const response = await fetch(
					`/api/conversations/${conversationId}/drafts`,
					{ cache: "no-store" },
				);
				if (response.status === 404) {
					// Route missing on this branch base — silently stop trying.
					if (isMountedRef.current) {
						setDraftsEndpointMissing(true);
						setPendingDrafts([]);
					}
					return;
				}
				if (!response.ok) {
					if (isMountedRef.current) setPendingDrafts([]);
					return;
				}
				const payload = (await response.json()) as {
					drafts?: readonly PendingDraft[];
				};
				if (!isMountedRef.current) return;
				const pending = (payload.drafts ?? []).filter(
					(draft) =>
						draft.status === "pending" &&
						draft.conversation_id === conversationId,
				);
				setPendingDrafts(pending);
				const firstPendingDraft = pending[0];
				const currentRun =
					useGbAgentDraftRunsStore.getState().runs[conversationId];
				if (firstPendingDraft) {
					const mode = resolveGbAgentDraftGateMode(firstPendingDraft);
					useGbAgentDraftRunsStore.getState().setRun(conversationId, {
						status: "final",
						phase: mode === "human_review_preview" ? "failed" : "ready",
						// Soft-end (PR B): an actual pending draft exists, so this run is
						// definitively NOT a soft ending. Overwrite the disposition
						// explicitly — a stale `no_reply` left by an earlier broadcast
						// would otherwise suppress the green/amber badge for a real draft.
						terminalDisposition:
							mode === "human_review_preview" ? "human_review" : "draft",
						noReplyReason: null,
						// Server-side proactive drafts are seeded into the composer by the
						// guarded block below only when the composer is empty. Do NOT mirror
						// the body into finalDraftText here: GbAgentDraftWithMeAction treats a
						// non-empty finalDraftText as a manual Draft-with-me completion and
						// calls onDraftReady unconditionally, which would overwrite operator
						// text that the safe seeding guard intentionally preserved.
						finalDraftText: "",
						handoffReason:
							mode === "human_review_preview" ? "human_review" : null,
					});
				} else if (currentRun?.status === "final") {
					useGbAgentDraftRunsStore.getState().resetRun(conversationId);
					const seededDraftId =
						editSeededDraftIdRef.current[conversationId] ?? null;
					// If the server-side pending draft disappeared (accepted by auto-send,
					// accepted by another operator, rejected, etc.) while its untouched
					// content was still seeded in this browser-local composer, clear it.
					// Operator edits clear editSeededDraftIdRef at the edit site, so this
					// does not wipe intentional human text.
					if (seededDraftId) {
						const seededContent =
							editSeededDraftContentRef.current[conversationId] ?? "";
						const currentDraft = getDraft(conversationId);
						editSeededDraftIdRef.current[conversationId] = null;
						editSeededDraftContentRef.current[conversationId] = null;
						// Only clear an untouched seed. If the operator edited it, preserve
						// their text and just detach it from the disappeared server draft.
						if (
							shouldClearDisappearedSeededDraft(currentDraft, seededContent)
						) {
							clearDraft(conversationId);
						}
						clearComposerAmber();
					}
				}

				// Bulk/offline GB-Agent drafts are stored server-side in message_drafts,
				// while the composer itself is browser-local Zustand state. Seed the
				// composer only when it is empty, never overwriting operator text, and
				// leave the DB draft pending until an explicit operator send/accept/reject.
				// BORD-998: while robot is paused, do not reseed the composer from
				// pending drafts (Full STOP must keep the composer clear of AI flood).
				// BORD-1101: read the list through the ref. Depending on
				// `localConversations` re-created this callback on every realtime
				// event, which re-ran the selection effects below: one extra
				// GET /drafts and a postgres_changes channel re-join per event.
				const localConversation = localConversationsRef.current.find(
					(conversation) => conversation.id === conversationId,
				);
				const robotPaused = isRobotPausedAt(
					localConversation?.robotPausedUntil,
				);
				if (
					firstPendingDraft &&
					!robotPaused &&
					!getDraft(conversationId).trim()
				) {
					storeDraft(conversationId, firstPendingDraft.content);
					editSeededDraftIdRef.current[conversationId] = firstPendingDraft.id;
					editSeededDraftContentRef.current[conversationId] =
						firstPendingDraft.content;
					setDraftSeed(conversationId, {
						body: firstPendingDraft.content,
						inboundMessageId: firstPendingDraft.inbound_message_id ?? null,
					});
					// BORD-737 (Mode A): the generated answer was inserted into an
					// empty composer through this safe, never-overwrite transition —
					// mark the composer amber until the operator edits it.
					markComposerAmber(conversationId);
				}
			} catch {
				// Ignore network errors; realtime will re-trigger.
			}
		},
		[
			clearComposerAmber,
			clearDraft,
			draftsEndpointMissing,
			getDraft,
			markComposerAmber,
			storeDraft,
		],
	);

	// BORD-738: mirror fetchPendingDrafts into a ref so the workspace broadcast
	// effect (keyed on workspaceId, callbacks read via refs) can refresh pending
	// drafts on a connector-draft-run completion without re-subscribing.
	const fetchPendingDraftsRef = useRef(fetchPendingDrafts);
	useEffect(() => {
		fetchPendingDraftsRef.current = fetchPendingDrafts;
	}, [fetchPendingDrafts]);

	// Fetch drafts on conversation selection.
	useEffect(() => {
		// Clear reject UI state when switching conversations — prevents stale
		// rejectingDraftId from re-opening the textarea on re-selection.
		setRejectingDraftId(null);
		setRejectReason("");
		if (!selectedConversation?.id) {
			setPendingDrafts([]);
			return;
		}
		void fetchPendingDrafts(selectedConversation.id);
	}, [fetchPendingDrafts, selectedConversation?.id]);

	// Realtime subscribe to message_drafts for the selected conversation.
	useEffect(() => {
		const conversationId = selectedConversation?.id;
		if (!conversationId || draftsEndpointMissing) {
			return;
		}

		const supabase = createBrowserSupabaseClient();
		const channel = supabase
			.channel(`message-drafts:${conversationId}`)
			.on(
				"postgres_changes",
				{
					event: "*",
					schema: "public",
					table: "message_drafts",
					filter: `conversation_id=eq.${conversationId}`,
				},
				() => {
					void fetchPendingDrafts(conversationId);
				},
			)
			.subscribe();

		// The draft broadcast listener previously used the legacy ws:{ws} channel
		// which is now deprecated. Draft visibility is handled via postgres_changes
		// on the message_drafts table above, which remains appropriate for per-row
		// change tracking (unlike workspace-level message events, there is no
		// broadcast publish path for draft mutations). Remove the legacy broadcast
		// secondary listener to avoid an orphaned subscription.

		return () => {
			void supabase.removeChannel(channel);
		};
	}, [fetchPendingDrafts, selectedConversation?.id, draftsEndpointMissing]);

	const acceptPendingDraft = useCallback(
		async (draft: PendingDraft) => {
			const cid = selectedConversationIdRef.current;
			if (!cid) return false;
			setDraftActionError(null);
			setSendError(null);
			// Slice 4 (B2): forward the operator's final composed body only when
			// this draft was edit-seeded into the composer AND the text actually
			// changed. Otherwise the composer may hold unrelated text, so we omit
			// finalContent and let the RPC send the stored draft body.
			const composerText =
				editSeededDraftIdRef.current[cid] === draft.id ? getDraft(cid) : "";
			const includeFinalContent =
				editSeededDraftIdRef.current[cid] === draft.id &&
				composerText.trim().length > 0 &&
				composerText !== draft.content;
			// Optimistically remove from banner + push optimistic message.
			setPendingDrafts((current) => current.filter((d) => d.id !== draft.id));
			const optimisticMessage: Message = {
				id: `local-draft-${draft.id}`,
				direction: "outbound",
				deliveryStatus: "queued",
				sendMode: "freeform",
				authorLabel: "AI",
				body: includeFinalContent ? composerText : draft.content,
				createdAt: new Date().toISOString(),
			};
			setLocalConversations((current) =>
				current.map((conversation) =>
					conversation.id !== cid
						? conversation
						: {
								...conversation,
								...withLocalInboxActivity(
									conversation,
									optimisticMessage.createdAt,
								),
								messages: [...conversation.messages, optimisticMessage],
							},
				),
			);
			try {
				const response = await fetch(
					`/api/conversations/${cid}/drafts/${draft.id}/accept`,
					includeFinalContent
						? {
								method: "POST",
								headers: { "Content-Type": "application/json" },
								body: JSON.stringify({ finalContent: composerText }),
							}
						: { method: "POST" },
				);
				if (!response.ok) {
					throw new Error(`accept_failed_${response.status}`);
				}
				if (editSeededDraftIdRef.current[cid] === draft.id) {
					editSeededDraftIdRef.current[cid] = null;
					editSeededDraftContentRef.current[cid] = null;
					clearDraft(cid);
					clearComposerAmber();
				} else if (editSeededDraftIdRef.current[cid]) {
					// A SIBLING draft (not the accepted one) is seeded in the
					// composer — e.g. two proactive drafts were generated for two
					// inbounds and the operator accepted the newer one from the
					// review card. Clear the composer only when it still holds the
					// untouched seed; operator-edited text is always preserved.
					const seededContent = editSeededDraftContentRef.current[cid] ?? "";
					if (shouldClearDisappearedSeededDraft(getDraft(cid), seededContent)) {
						editSeededDraftIdRef.current[cid] = null;
						editSeededDraftContentRef.current[cid] = null;
						clearDraft(cid);
						clearComposerAmber();
					}
				}
				await fetchPendingDrafts(cid);
				await refreshConversations([cid]);
				return true;
			} catch (error) {
				// Rollback optimistic changes.
				setLocalConversations((current) =>
					current.map((conversation) =>
						conversation.id !== cid
							? conversation
							: {
									...conversation,
									messages: conversation.messages.filter(
										(m) => m.id !== optimisticMessage.id,
									),
								},
					),
				);
				setPendingDrafts((current) =>
					current.some((d) => d.id === draft.id)
						? current
						: [...current, draft],
				);
				const errorMessage =
					error instanceof Error
						? t("drafts.errors.unableToAcceptWithReason", {
								reason: error.message,
							})
						: t("drafts.errors.unableToAccept");
				setDraftActionError(errorMessage);
				setSendError(errorMessage);
				return false;
			}
		},
		[
			fetchPendingDrafts,
			refreshConversations,
			getDraft,
			clearDraft,
			clearComposerAmber,
			t,
		],
	);
	useEffect(() => {
		acceptSeededDraftRef.current = acceptPendingDraft;
		return () => {
			acceptSeededDraftRef.current = null;
		};
	}, [acceptPendingDraft]);

	const rejectPendingDraft = useCallback(
		async (draft: PendingDraft, reason?: string) => {
			const cid = selectedConversationIdRef.current;
			if (!cid) return;
			setDraftActionError(null);
			setRejectingDraftId(null);
			setRejectReason("");
			setPendingDrafts((current) => current.filter((d) => d.id !== draft.id));
			try {
				const response = await fetch(
					`/api/conversations/${cid}/drafts/${draft.id}/reject`,
					{
						method: "POST",
						...(reason?.trim()
							? {
									headers: { "Content-Type": "application/json" },
									body: JSON.stringify({ reason: reason.trim() }),
								}
							: {}),
					},
				);
				if (!response.ok) {
					throw new Error(`reject_failed_${response.status}`);
				}
				await fetchPendingDrafts(cid);
			} catch (error) {
				setPendingDrafts((current) =>
					current.some((d) => d.id === draft.id)
						? current
						: [...current, draft],
				);
				setDraftActionError(
					error instanceof Error
						? t("drafts.errors.unableToRejectWithReason", {
								reason: error.message,
							})
						: t("drafts.errors.unableToReject"),
				);
			}
		},
		[fetchPendingDrafts],
	);

	const editPendingDraft = useCallback(
		(draft: PendingDraft) => {
			const cid = selectedConversationIdRef.current;
			if (!cid) return;
			storeDraft(cid, draft.content);
			editSeededDraftIdRef.current[cid] = draft.id;
			editSeededDraftContentRef.current[cid] = draft.content;
			// Leave the draft in "pending" state in the DB until operator sends or rejects.
		},
		[storeDraft],
	);

	const slashShortcutPopover = slashMenuOpen ? (
		<div
			className="absolute bottom-full left-0 z-50 mb-2 w-96 max-w-[min(28rem,calc(100vw-2rem))] overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground shadow-md"
			role="listbox"
			aria-label="Slash shortcuts"
		>
			<div className="max-h-72 overflow-y-auto py-1">
				{filteredSlashShortcuts.length === 0 ? (
					<div className="px-3 py-6 text-center text-sm text-muted-foreground">
						No shortcuts found
					</div>
				) : (
					filteredSlashShortcuts.map((shortcut, index) => (
						<button
							key={shortcut.id}
							type="button"
							role="option"
							aria-selected={index === slashActiveIndex}
							className={`w-full px-3 py-2.5 text-left transition-colors ${
								index === slashActiveIndex ? "bg-accent" : "hover:bg-accent/50"
							}`}
							onClick={() => {
								replaceDraftWithSlashShortcut(
									renderSlashShortcutBody(shortcut.body, savedReplyContext),
								);
							}}
							onMouseEnter={() => setSlashActiveIndex(index)}
						>
							<div className="flex items-baseline gap-3">
								<span className="font-mono text-sm font-semibold text-foreground">
									/{shortcut.shortcut?.replace(/^\/+/, "") ?? shortcut.name}
								</span>
								<span className="line-clamp-1 text-xs text-muted-foreground">
									{renderSlashShortcutBody(shortcut.body, savedReplyContext)}
								</span>
							</div>
						</button>
					))
				)}
			</div>
			<div className="border-t border-border/60 bg-muted/40 px-3 py-1 text-[10px] text-muted-foreground">
				↑↓ navigate · Enter/Tab inserts · Esc closes · does not send
			</div>
		</div>
	) : null;

	const newConversationDialog = (
		<NewConversationDialog
			open={newConversationOpen}
			onOpenChange={setNewConversationOpen}
			onConversationReady={handleConversationReady}
			channels={channels}
		/>
	);

	// ── Mobile layout: single-pane with slide transitions ─────────────
	if (isMobile) {
		return (
			<>
				<MsnPopupNotificationCard
					notification={popupNotification}
					onDismiss={dismissPopupNotification}
				/>
				<div className="flex h-full w-full flex-col pb-14">
					<div className="flex flex-wrap items-center justify-end gap-2 border-b border-border/70 bg-background px-4 py-2">
						<Button size="sm" onClick={() => setNewConversationOpen(true)}>
							<MessageSquarePlusIcon data-icon="inline-start" />
							{t("newMessage")}
						</Button>
					</div>
					<InboxMobileLayout
						conversations={visibleConversations}
						templates={templates}
						currentOperator={currentOperator ?? null}
						flowResponseBubbleEnabled={flowResponseBubbleEnabled}
						gbTravioClientContextEnabled={gbTravioClientContextEnabled}
						wildixClickToCallEnabled={wildixClickToCallEnabled}
						onHydrateConversationDetail={hydrateConversationDetail}
						onConversationAction={applyConversationAction}
						gbAgentAccessAllowed={gbAgentAccessAllowed}
						onRobotPauseChange={(conversationId, next, meta) => {
							applyRobotPauseChange(conversationId, next, meta);
						}}
						onSearchSelectConversation={(conversationId) => {
							searchSelectedConversationIdRef.current = conversationId;
							selectedConversationIdRef.current = conversationId;
							setSelectedId(conversationId);
							void refreshConversations([conversationId]);
						}}
					/>
				</div>
				{newConversationDialog}
			</>
		);
	}

	return (
		<>
			{newConversationDialog}
			<MsnPopupNotificationCard
				notification={popupNotification}
				onDismiss={dismissPopupNotification}
			/>
			<Dialog
				open={reviewCloseDialogOpen}
				onOpenChange={setReviewCloseDialogOpen}
			>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>{t("review.closeTitle")}</DialogTitle>
						<DialogDescription>
							{t("review.closeDescription")}
						</DialogDescription>
					</DialogHeader>
					<Textarea
						id="conversation-review-close-note"
						name="conversation-review-close-note"
						className="min-h-28 resize-none"
						placeholder={t("review.notePlaceholder")}
						value={reviewCloseNote}
						onChange={(event) => {
							setReviewCloseNote(event.target.value);
							setReviewActionError(null);
						}}
					/>
					{reviewActionError ? (
						<p className="text-sm text-destructive">{reviewActionError}</p>
					) : null}
					<DialogFooter>
						<Button
							type="button"
							variant="outline"
							onClick={() => setReviewCloseDialogOpen(false)}
						>
							{t("review.cancel")}
						</Button>
						<Button
							type="button"
							disabled={
								isReviewActionSubmitting || reviewCloseNote.trim().length === 0
							}
							onClick={() => void handleCloseReview()}
						>
							{isReviewActionSubmitting
								? t("review.closing")
								: t("review.close")}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
			<div
				className={INBOX_VIEWPORT_SHELL_CLASS}
				style={{
					["--inbox-sidebar-width" as string]: `${inboxSidebarWidth}px`,
				}}
			>
				<InboxConnectionBanner
					status={effectiveConnectionStatus}
					reconnectingLabel={t("connection.reconnecting")}
					offlineLabel={t("connection.offline")}
				/>
				<ShortcutHelp
					open={shortcutsHelpOpen}
					onOpenChange={setShortcutsHelpOpen}
					sendMode={sendMode}
					onSendModeToggle={toggleSendMode}
				/>
				<InboxSidebar
					conversations={visibleConversations}
					selectedId={selectedId}
					pendingDraftConversationIds={pendingDraftConversationIds}
					onSelect={selectConversation}
					onSearchSelectConversation={(conversationId) => {
						searchSelectedConversationIdRef.current = conversationId;
						selectedConversationIdRef.current = conversationId;
						setSelectedId(conversationId);
						void refreshConversations([conversationId]);
					}}
					onSearchSelectHit={(selection) => {
						setPendingSearchAnchor(selection.messageId ? selection : null);
					}}
					unreadOnly={unreadOnly}
					onUnreadToggle={setUnreadOnly}
					unrespondedOnly={unrespondedOnly}
					onUnrespondedToggle={setUnrespondedOnly}
					groupsOnly={groupsOnly}
					onGroupsToggle={setGroupsOnly}
					searchInputRef={searchInputRef}
					currentOperatorId={currentOperator?.id}
					workspaceId={workspaceId}
					workspaceLabels={workspaceLabels}
					selectedLabelIds={filters.labelIds ?? []}
					onLabelFilterChange={(labelIds) => setFilters({ labelIds })}
					selectedCampaignIds={filters.campaignIds}
					assignedToMeOnly={filters.assignedToMe}
					selectedAssigneeIds={filters.assigneeIds ?? []}
					onAssigneeFilterChange={(assigneeIds) =>
						setFilters({ assignedToMe: false, assigneeIds })
					}
					onAssignedToMeToggle={(value) => setFilters({ assignedToMe: value })}
					onClearFilters={() =>
						setFilters({
							assignedToMe: false,
							assigneeIds: [],
							campaignIds: [],
							labelIds: [],
							groupsOnly: false,
							showArchived: false,
						})
					}
					onLoadMore={hasMoreConversations ? loadMoreConversations : undefined}
					isLoadingMore={isLoadingMore}
					onShowArchivedChange={(v) => void handleShowArchivedChange(v)}
				>
					<div className={INBOX_WORKSPACE_BODY_CLASS}>
						{/* biome-ignore lint/a11y/useSemanticElements: WAI-ARIA resizable splitters use separator semantics with keyboard resizing. */}
						<button
							type="button"
							role="separator"
							aria-orientation="vertical"
							aria-label={t("resizeConversationList")}
							aria-valuemin={300}
							aria-valuemax={440}
							aria-valuenow={inboxSidebarWidth}
							className={INBOX_PANE_RESIZER_CLASS}
							onPointerDown={startPaneResize}
							onKeyDown={handlePaneResizeKeyDown}
						>
							{/* Invisible 10px drag hit area centred on the divider line —
							  the button itself is w-0 so it consumes no layout width. */}
							<span className="absolute inset-y-0 -left-[5px] w-[10px] cursor-col-resize" />
							{/* Textured grip handle floating above the divider. */}
							<span className="z-10 flex h-12 w-[7px] flex-col items-center justify-center gap-[3px] rounded-full border border-border bg-card shadow-sm transition-colors group-hover:border-foreground/30">
								<span className="size-[3px] rounded-full bg-muted-foreground/60 transition-colors group-hover:bg-muted-foreground" />
								<span className="size-[3px] rounded-full bg-muted-foreground/60 transition-colors group-hover:bg-muted-foreground" />
								<span className="size-[3px] rounded-full bg-muted-foreground/60 transition-colors group-hover:bg-muted-foreground" />
							</span>
						</button>
						{/* Conversation detail + contact drawer */}
						{selectedConversation ? (
							<div className="flex flex-1 overflow-hidden min-w-0">
								{/* Message thread */}
								{/* biome-ignore lint/a11y/useSemanticElements: div with role region is intentional — semantic <section> would disrupt existing Tailwind container behaviour */}
								<div
									className={INBOX_THREAD_COLUMN_CLASS}
									role="region"
									aria-label={t("conversationRegionLabel")}
									onDragEnter={(e) => {
										if (
											!isWebsiteWidgetConversation &&
											e.dataTransfer?.types?.includes("Files")
										) {
											e.preventDefault();
											setIsDragOver(true);
										}
									}}
									onDragOver={(e) => {
										if (
											!isWebsiteWidgetConversation &&
											e.dataTransfer?.types?.includes("Files")
										) {
											e.preventDefault();
										}
									}}
									onDragLeave={(e) => {
										// Only clear when leaving the pane entirely (relatedTarget not inside)
										if (
											!e.relatedTarget ||
											!(e.currentTarget as Node).contains(
												e.relatedTarget as Node,
											)
										) {
											setIsDragOver(false);
										}
									}}
									onDrop={(e) => {
										if (
											!e.dataTransfer?.files ||
											e.dataTransfer.files.length === 0
										) {
											return;
										}
										if (isWebsiteWidgetConversation) {
											e.preventDefault();
											setIsDragOver(false);
											setAttachmentWarning(
												"Attachments are WhatsApp-only for now.",
											);
											return;
										}
										e.preventDefault();
										setIsDragOver(false);
										const files = Array.from(e.dataTransfer.files);
										const gated = gateAttachmentFiles(
											files,
											attachedFile ? 1 : 0,
										);
										if (gated.accepted.length === 0) {
											if (gated.rejected.length > 0) {
												setAttachmentWarning(
													gated.rejected[0].reason === "file_too_large"
														? t("attachments.droppedFileTooLarge")
														: t("attachments.extraDroppedFilesSkipped"),
												);
											}
											return;
										}
										// BORD-349: multi-file drop → batch-send path.
										if (!attachedFile && gated.accepted.length > 1) {
											void sendBatchFiles(gated.accepted);
											return;
										}
										setAttachedFile(gated.accepted[0]);
										if (gated.rejected.length > 0) {
											setAttachmentWarning(
												gated.rejected[0].reason === "file_too_large"
													? t("attachments.droppedFileTooLarge")
													: t("attachments.extraDroppedFilesSkipped"),
											);
										}
									}}
								>
									<DropZoneOverlay active={isDragOver} />
									<ConversationTabs
										tabs={conversationTabs}
										activeId={selectedConversation.id}
										unreadConversationIds={unreadTabConversationIds}
										labels={{
											ariaLabel: t("conversationTabs.ariaLabel"),
											open: (title) => t("conversationTabs.open", { title }),
											close: (title) => t("conversationTabs.close", { title }),
											previous: t("conversationTabs.previous"),
											next: t("conversationTabs.next"),
										}}
										onSelect={selectConversationTab}
										onClose={closeConversationTab}
									/>
									<div className="flex-none border-b border-border/70 bg-card/60 px-5 py-4 backdrop-blur supports-[backdrop-filter]:bg-card/50">
										<div className="flex flex-row items-start justify-between gap-4">
											<div className="flex items-start gap-3">
												<div className="space-y-2">
													<div className="flex flex-wrap items-center gap-2">
														<div className="text-lg font-semibold tracking-tight">
															{selectedConversationTitle}
														</div>
														<ConversationStatusBadge
															status={selectedConversation.status}
														/>
														{isGroupConversation ? (
															<span className="inline-flex items-center gap-1 rounded-full border border-border/70 px-2 py-0.5 text-xs text-muted-foreground">
																<UsersRoundIcon className="size-3" />
																{t("groups.badge")}
															</span>
														) : null}
														{!isWebsiteWidgetConversation &&
														!isGroupConversation ? (
															<ServiceWindowBadge
																state={selectedConversation.serviceWindowState}
															/>
														) : null}
														<SLAIndicator
															slaDeadline={selectedConversation.slaDeadline}
															slaBreached={selectedConversation.slaBreached}
															slaFirstResponseAt={
																selectedConversation.slaFirstResponseAt
															}
															size="md"
														/>
														{/* GB-Agent "Draft with me" generation status for the OPEN
																			    chat — spinner while generating, then a coloured bot
																			    icon (green ready / amber handed-off / red failed). */}
														<GbAgentDraftStatusIndicator
															className="[&_svg]:size-4"
															conversationId={selectedConversation.id}
															title={t("drafts.gbAgentDraftWithMeAction")}
														/>
													</div>
													<div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
														{selectedConversationSubtitlePrefix ? (
															wildixClickToCallEnabled &&
															!isGroupConversation &&
															selectedConversation.contact.phoneNumber ? (
																<WildixClickToCallPhoneNumber
																	className="h-auto gap-1 px-0 py-0 text-sm text-muted-foreground hover:bg-transparent hover:text-foreground"
																	displayName={
																		selectedConversation.contact.name
																	}
																	conversationId={selectedConversation.id}
																	enabled={wildixClickToCallEnabled}
																	phoneNumber={
																		selectedConversation.contact.phoneNumber
																	}
																/>
															) : (
																<span>
																	{selectedConversationSubtitlePrefix}
																</span>
															)
														) : null}
														{/* BORD-347: presence indicator */}
														{!isGroupConversation ? (
															<PresenceIndicator
																className="text-sm"
																lastSeenAt={
																	selectedConversation.contact.lastSeenAt
																}
																showDot={false}
																variant="text-only"
															/>
														) : null}
													</div>
												</div>
											</div>
											<div className="flex flex-wrap items-center gap-2">
												<Button
													className="gap-1.5"
													onClick={() => void handleCopyChatJson()}
													size="sm"
													type="button"
													variant="outline"
												>
													<ClipboardIcon className="size-3.5" />
													{t("copyChatJson")}
												</Button>
												{copyChatStatus ? (
													<span
														aria-live="polite"
														className={cn(
															"text-xs",
															copyChatStatus === "copied"
																? "text-emerald-700 dark:text-emerald-300"
																: "text-destructive",
														)}
													>
														{t(
															copyChatStatus === "copied"
																? "copyChatJsonCopied"
																: "copyChatJsonError",
														)}
													</span>
												) : null}
												<ConversationAssign
													conversationId={selectedConversation.id}
													workspaceId={workspaceId}
													currentOperatorId={currentOperator?.id}
													currentAssigneeId={
														selectedConversation.assignee?.id ?? null
													}
													currentAssigneeIds={selectedConversationAssigneeIds}
													currentAssignees={
														selectedConversationAssigneesForAssign
													}
													onAssignChange={(nextAssignment) => {
														setLocalConversations((current) =>
															current.map((conversation) => {
																if (
																	conversation.id !== selectedConversation.id
																) {
																	return conversation;
																}
																const nextAssignees =
																	nextAssignment.assigneeIds.map(
																		(assigneeId, index) => ({
																			id: assigneeId,
																			name:
																				nextAssignment.assigneeNames[index] ??
																				t("operatorFallback"),
																			email: "",
																			avatar: undefined,
																			role: "agent" as const,
																		}),
																	);
																return {
																	...conversation,
																	assignmentStatus:
																		nextAssignees.length > 0
																			? "assigned"
																			: "unassigned",
																	assignee: nextAssignees[0],
																	assignees: nextAssignees,
																};
															}),
														);
														void refreshConversations([
															selectedConversation.id,
														]);
													}}
												/>
												<LabelPicker
													conversationId={selectedConversation.id}
													workspaceLabels={workspaceLabels}
													onWorkspaceLabelsChange={setWorkspaceLabels}
													onLabelsChange={() => {
														void refreshConversations([
															selectedConversation.id,
														]);
													}}
												/>

												<Button
													className="gap-1.5 border-violet-500/30 bg-violet-600 text-white hover:bg-violet-700 dark:border-violet-400/40"
													disabled={
														isReviewActionSubmitting ||
														selectedConversationHasActiveReview
													}
													onClick={() => void handleRequestReview()}
													size="sm"
													type="button"
												>
													<StickyNoteIcon className="size-3.5" />
													{t("review.request")}
												</Button>
												{selectedConversationHasActiveReview &&
												selectedConversationAssignedToCurrentOperator ? (
													<Button
														className="gap-1.5 border-violet-500/30 text-violet-700 hover:bg-violet-50 dark:text-violet-300 dark:hover:bg-violet-500/10"
														disabled={isReviewActionSubmitting}
														onClick={() => {
															setReviewActionError(null);
															setReviewCloseDialogOpen(true);
														}}
														size="sm"
														type="button"
														variant="outline"
													>
														<CheckIcon className="size-3.5" />
														{t("review.close")}
													</Button>
												) : null}
												{selectedConversation.quickActions.map((action) => (
													<Button key={action.id} size="sm" variant="outline">
														{action.label}
													</Button>
												))}
												<PauseRobotControl
													conversationId={selectedConversation.id}
													robotPausedUntil={
														selectedConversation.robotPausedUntil ?? null
													}
													enabled={gbAgentAccessAllowed}
													onChange={(next, meta) => {
														applyRobotPauseChange(
															selectedConversation.id,
															next,
															meta,
														);
													}}
												/>
												{/* BORD-346: pin / mute / archive menu */}
												<ConversationActionsMenu
													conversationId={selectedConversation.id}
													state={{
														pinned: Boolean(selectedConversation.pinnedAt),
														archived: Boolean(selectedConversation.archivedAt),
														mutedUntil: selectedConversation.mutedUntil ?? null,
														flagged: Boolean(
															selectedConversation.activeFlags?.length,
														),
													}}
													onChange={(next) =>
														applyConversationAction(
															selectedConversation.id,
															next,
														)
													}
													onMarkUnread={handleMarkUnread}
													contactConsentState={
														selectedConversation.contact.subscriberStatus ===
															"unsubscribed" ||
														selectedConversation.contact.subscriberStatus ===
															"blocked"
															? "opted_out"
															: null
													}
													onConsentOverridden={() => {
														void refreshConversations([
															selectedConversation.id,
														]);
													}}
												/>
												{/* v0.18.49: sound toggle (left) + Info toggle for the contact details pane (right). */}
												<Button
													aria-label={t("shortcuts.muteNotifications")}
													className="ml-2 size-8"
													onClick={() => {
														warmAudio();
														setPrefs({
															...prefs,
															soundEnabled: !prefs.soundEnabled,
														});
													}}
													size="icon"
													title={
														prefs.soundEnabled
															? t("shortcuts.muteNotifications")
															: t("shortcuts.unmuteNotifications")
													}
													type="button"
													variant="ghost"
												>
													{prefs.soundEnabled ? (
														<Volume1Icon className="size-4" />
													) : (
														<VolumeXIcon className="size-4" />
													)}
													<span className="sr-only">
														{prefs.soundEnabled
															? t("shortcuts.muteNotifications")
															: t("shortcuts.unmuteNotifications")}
													</span>
												</Button>
												<Button
													aria-label={t("detail.toggleContact")}
													aria-pressed={isContactPaneOpen}
													className={cn(
														"size-8",
														isContactPaneOpen &&
															"bg-accent text-accent-foreground",
													)}
													onClick={() => {
														setIsContactPaneOpen((open) => {
															const nextOpen = !open;
															if (nextOpen) {
																void hydrateConversationDetail(
																	selectedConversation.id,
																);
															}
															return nextOpen;
														});
													}}
													size="icon"
													title={t("detail.toggleContact")}
													type="button"
													variant={isContactPaneOpen ? "secondary" : "ghost"}
												>
													<Info className="size-4" />
													<span className="sr-only">
														{t("detail.toggleContact")}
													</span>
												</Button>
											</div>
										</div>
									</div>
									{/* Archived conversation banner */}
									{selectedConversation.archivedAt && (
										<div className="flex flex-none items-center gap-3 border-b border-amber-300/40 bg-amber-50/60 px-5 py-2 dark:bg-amber-950/20">
											<ArchiveIcon className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
											<span className="flex-1 text-sm text-amber-700 dark:text-amber-300">
												This conversation is archived
											</span>
											<Button
												size="sm"
												variant="outline"
												type="button"
												className="shrink-0 border-amber-400/60 text-amber-700 hover:bg-amber-100 dark:text-amber-300 dark:hover:bg-amber-900/30"
												onClick={() => {
													void fetch(
														`/api/inbox/conversations/${selectedConversation.id}/actions`,
														{
															method: "PATCH",
															headers: { "Content-Type": "application/json" },
															body: JSON.stringify({ action: "unarchive" }),
														},
													).then(() => {
														setLocalConversations((prev) =>
															prev.map((c) =>
																c.id === selectedConversation.id
																	? { ...c, archivedAt: null, closedAt: null }
																	: c,
															),
														);
													});
												}}
											>
												Unarchive
											</Button>
										</div>
									)}
									<div className={INBOX_MESSAGES_SCROLL_REGION_CLASS}>
										{(() => {
											const renderModel = selectedMessageRenderModel;
											if (!renderModel) return null;
											// Always paint from the real message model — warm cache
											// (full history), cold preview (0–1 rows), or empty pane —
											// never the intermediate pulse skeleton. Scrolling (open at
											// the latest or remembered row, follow new messages, the
											// scroll-to-bottom button) lives in InboxThreadMessageList,
											// mounted once per conversation.
											const renderItems = renderModel.items;
											const lightboxItems = renderModel.lightboxItems;
											const lightboxIndex = lightboxMessageId
												? lightboxItems.findIndex(
														(m) => m.id === lightboxMessageId,
													)
												: -1;
											const renderThreadItem = (
												item: (typeof renderItems)[number],
											) => {
												if (item.kind === "ctwa-attribution-card") {
													return (
														<div className="px-5 pb-2 pt-5">
															<CtwaAttributionCard
																attribution={item.attribution}
																conversationId={item.conversationId}
															/>
														</div>
													);
												}
												if (item.kind === "ctwa-inline-attribution") {
													return (
														<div className="px-5 py-1.5">
															<CtwaInlineAttributionCard
																referral={item.referral}
															/>
														</div>
													);
												}
												if (item.kind === "date-separator") {
													return (
														<div className="px-5">
															<div
																className={INBOX_MESSAGE_DATE_SEPARATOR_CLASS}
															>
																{item.label}
															</div>
														</div>
													);
												}
												if (item.kind === "group") {
													const group = item.group;
													const last =
														group.messages[group.messages.length - 1];
													return (
														<div className="px-5 py-0.5">
															<MessageBubble
																message={last}
																isRunStart
																isRunEnd
																onApproveDraft={handleApproveDraft}
																onDismissDraft={handleDismissDraft}
																onReply={handleReplyToMessage}
																onCopy={handleCopyMessage}
																onReact={handleReactToMessage}
																onForward={handleForwardMessage}
																onSoftDelete={handleSoftDeleteMessage}
																mediaOverride={
																	<MediaGrid
																		messages={group.messages}
																		onOpenMessage={openLightboxMessage}
																	/>
																}
																reactions={item.reactions}
															/>
														</div>
													);
												}
												const message = item.message;
												const { isRunEnd, isRunStart } = item;
												return (
													<div className="space-y-1 px-5 py-0.5">
														<MessageBubble
															message={message}
															isRunStart={isRunStart}
															isRunEnd={isRunEnd}
															reactions={item.reactions}
															quotedPreview={item.quotedPreview}
															onOpenLightbox={
																message.media?.url &&
																(message.media.type === "image" ||
																	message.media.type === "sticker" ||
																	message.media.type === "video" ||
																	message.media.type === "audio")
																	? openLightboxMessage
																	: undefined
															}
															onApproveDraft={handleApproveDraft}
															onDismissDraft={handleDismissDraft}
															onReply={handleReplyToMessage}
															onCopy={handleCopyMessage}
															onReact={handleReactToMessage}
															onForward={handleForwardMessage}
															onSoftDelete={handleSoftDeleteMessage}
														/>
														{flowResponseBubbleEnabled ? (
															<FlowResponseBubble
																message={message}
																isRunStart={false}
																isRunEnd={isRunEnd}
															/>
														) : null}
													</div>
												);
											};
											return (
												<>
													{shouldVirtualizeSelectedThread ? (
														<InboxThreadMessageList
															key={selectedConversation.id}
															conversationId={selectedConversation.id}
															items={renderItems}
															renderItem={renderThreadItem}
															searchAnchorIndex={pendingSearchAnchorItemIndex}
															onSearchAnchorHandled={clearPendingSearchAnchor}
														/>
													) : (
														<ScrollArea className="h-full">
															{/* v0.18.54: pt-5 pb-64 (20px top, 256px bottom) so the
															  last message can scroll fully above the floating bubble
															  (max ~232px tall: 168px textarea + 48px icon row +
															  16px mb-4 — the send-mode caption row moved into the
															  shortcuts dialog) with a little breathing room. The
															  Virtuoso path above already provides equivalent slack
															  via its increaseViewportBy. */}
															<div className="space-y-1 pt-5 pb-64">
																{renderItems.map((item) => (
																	<div key={getThreadItemKey(item)}>
																		{renderThreadItem(item)}
																	</div>
																))}
															</div>
														</ScrollArea>
													)}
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
										})()}
									</div>
									{visiblePendingDrafts.length > 0 ? (
										<div className="flex-none px-4 pb-0 pt-3 space-y-2">
											{visiblePendingDrafts.map((draft) => {
												// Resolve metadata fields — prefer first-class columns, fall back to jsonb
												const meta = draft.metadata as
													| Record<string, unknown>
													| null
													| undefined;
												const route =
													draft.route ??
													(typeof meta?.route === "string" ? meta.route : null);
												const intent =
													draft.intent ??
													(typeof meta?.intent === "string"
														? meta.intent
														: null);
												const confidence =
													draft.confidence ??
													(typeof meta?.confidence === "number"
														? meta.confidence
														: null);
												const qualification = meta?.qualification as
													| Record<string, unknown>
													| undefined;
												const handoff = meta?.handoff as
													| Record<string, unknown>
													| undefined;
												const handoffRequired =
													draft.handoff_reason != null ||
													handoff?.required === true;
												const handoffNote =
													draft.handoff_reason ??
													(typeof handoff?.reason === "string"
														? handoff.reason
														: null);
												const destination =
													typeof qualification?.destination === "string"
														? qualification.destination
														: null;
												const dateWindow =
													typeof qualification?.dateWindow === "string"
														? qualification.dateWindow
														: null;
												const partySize =
													typeof qualification?.partySize === "number"
														? qualification.partySize
														: null;
												const hasMetadata =
													route != null ||
													intent != null ||
													confidence != null ||
													destination != null ||
													dateWindow != null ||
													partySize != null ||
													handoffRequired;
												const isRejecting = rejectingDraftId === draft.id;

												// Variant B — gb-agent connector human_review handoff preview.
												// Feature-flagged so we can flip it OFF without a revert. When the
												// flag is OFF (default), the existing draft card below still
												// renders with the thin "Human review" badge for human_review
												// drafts, preserving today's behavior exactly. The mapper is a
												// pure function and runs unconditionally.
												//
												// The gating predicate lives in `shouldRenderHandoffPreview` so
												// this branch and the flag-off integration test cannot drift.
												// If you change the gating logic here, update the helper instead.
												const connectorPreview =
													extractConnectorDraftPreview(draft);
												if (
													shouldRenderHandoffPreview(
														handoffPreviewFeatureFlagEnabled &&
															gbAgentHumanReviewPreviewAllowed,
														connectorPreview,
													)
												) {
													return (
														<GbAgentHandoffPreviewCard
															key={draft.id}
															preview={connectorPreview}
															proposedAtLabel={t("drafts.proposed", {
																time: formatDateTime(draft.proposed_at),
															})}
															onDismiss={() => setRejectingDraftId(draft.id)}
														/>
													);
												}

												const routeBadge = route
													? (() => {
															if (route === "draft_reply")
																return (
																	<span className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300">
																		{t("drafts.route_draft_reply")}
																	</span>
																);
															if (route === "human_review")
																return (
																	<span className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium bg-yellow-100 text-yellow-800 dark:bg-yellow-900/40 dark:text-yellow-300">
																		{t("drafts.route_human_review")}
																	</span>
																);
															if (route === "no_reply")
																return (
																	<span className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium bg-muted text-muted-foreground">
																		{t("drafts.route_no_reply")}
																	</span>
																);
															if (route === "opt_out")
																return (
																	<span className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300">
																		{t("drafts.route_opt_out")}
																	</span>
																);
															return (
																<span className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium bg-muted text-muted-foreground">
																	{route}
																</span>
															);
														})()
													: null;

												return (
													<div
														key={draft.id}
														className="rounded-lg border border-l-4 border-emerald-400/60 bg-emerald-50/60 dark:border-emerald-700 dark:bg-emerald-950/20 p-3 space-y-2"
													>
														<div className="flex items-center gap-2 text-xs font-medium text-emerald-800 dark:text-emerald-300">
															<SparklesIcon className="size-3.5" />
															<span>{t("drafts.aiDraft")}</span>
															<span className="font-normal text-emerald-700/70 dark:text-emerald-400/70">
																{t("drafts.proposed", {
																	time: formatDateTime(draft.proposed_at),
																})}
															</span>
														</div>
														{hasMetadata ? (
															<div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
																{routeBadge}
																{intent != null ? (
																	<span className="font-mono bg-muted/60 rounded px-1.5 py-0.5 text-[10px]">
																		{intent}
																	</span>
																) : null}
																{confidence != null ? (
																	<span className="text-muted-foreground">
																		{t("drafts.confidence", {
																			pct: Math.round(confidence * 100),
																		})}
																	</span>
																) : null}
																{destination != null ? (
																	<span>
																		{"📍"} {destination}
																	</span>
																) : null}
																{dateWindow != null ? (
																	<span>
																		{"📅"} {dateWindow}
																	</span>
																) : null}
																{partySize != null ? (
																	<span>
																		{"👥"} {partySize}
																	</span>
																) : null}
																{handoffRequired ? (
																	<span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
																		{t("drafts.handoffNeeded")}
																		{handoffNote ? `: ${handoffNote}` : ""}
																	</span>
																) : null}
															</div>
														) : null}
														<div className="whitespace-pre-wrap text-sm leading-6 text-foreground">
															<LinkifiedText text={draft.content} />
														</div>
														{isRejecting ? (
															<div className="space-y-2 pt-1">
																<textarea
																	className="w-full rounded border border-input bg-background px-2 py-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring resize-none"
																	rows={2}
																	placeholder={t("drafts.rejectReason")}
																	value={rejectReason}
																	onChange={(e) =>
																		setRejectReason(e.target.value)
																	}
																	onKeyDown={(e) => {
																		if (e.key === "Enter" && !e.shiftKey) {
																			e.preventDefault();
																			void rejectPendingDraft(
																				draft,
																				rejectReason,
																			);
																		}
																		if (e.key === "Escape") {
																			// Handled here: keep the inbox Escape shortcut from also
																			// closing the conversation (BORD-1129).
																			e.preventDefault();
																			setRejectingDraftId(null);
																			setRejectReason("");
																		}
																	}}
																/>
																<div className="flex items-center gap-2">
																	<Button
																		size="sm"
																		variant="destructive"
																		className="gap-1"
																		onClick={() =>
																			void rejectPendingDraft(
																				draft,
																				rejectReason,
																			)
																		}
																	>
																		<XIcon className="size-3" />
																		{t("drafts.confirmReject")}
																	</Button>
																	<Button
																		size="sm"
																		variant="ghost"
																		className="gap-1 text-muted-foreground"
																		onClick={() => {
																			setRejectingDraftId(null);
																			setRejectReason("");
																		}}
																	>
																		{t("drafts.cancelReject")}
																	</Button>
																</div>
															</div>
														) : (
															<>
																{draftActionError ? (
																	<div className="text-xs text-destructive">
																		{draftActionError}
																	</div>
																) : null}
																<div className="flex flex-wrap items-center gap-2 pt-1">
																	<Button
																		size="sm"
																		variant="default"
																		className="gap-1"
																		onClick={() =>
																			void acceptPendingDraft(draft)
																		}
																	>
																		<CheckIcon className="size-3" />
																		{t("drafts.acceptAndSend")}
																	</Button>
																	<Button
																		size="sm"
																		variant="outline"
																		className="gap-1"
																		onClick={() => editPendingDraft(draft)}
																	>
																		<PencilIcon className="size-3" />
																		{t("drafts.edit")}
																	</Button>
																	<Button
																		size="sm"
																		variant="ghost"
																		className="gap-1 text-muted-foreground"
																		onClick={() => {
																			setRejectingDraftId(draft.id);
																			setRejectReason("");
																		}}
																	>
																		<XIcon className="size-3" />
																		{t("drafts.rejectWithReason")}
																	</Button>
																</div>
															</>
														)}
													</div>
												);
											})}
										</div>
									) : null}
									<div className={INBOX_COMPOSER_CLASS}>
										{/* v0.18.51 floating-bubble composer. The visual bubble
										  (rounded, border, background, padding, shadow) lives
										  INSIDE this wrapper; the wrapper only owns the sticky
										  anchoring + the 16px gutters via INBOX_COMPOSER_CLASS. */}
										{/* BORD-1101: leaf subscriber — typing never re-renders the root. */}
										<OperatorTypingIndicator
											className="mb-2"
											store={typersStore}
										/>
										{selectedPendingSendCount > 0 ? (
											<div className="mb-2 text-xs text-muted-foreground">
												{t("composer.sendingMessages", {
													count: selectedPendingSendCount,
												})}
											</div>
										) : null}
										{visibleSendErrors.failedSends.length > 0 ? (
											<div className="mb-2 space-y-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">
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
															{t("composer.retry")}
														</Button>
													</div>
												))}
											</div>
										) : null}
										{visibleSendErrors.statusError ? (
											<div className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">
												{visibleSendErrors.statusError}
											</div>
										) : null}
										{/* Hidden file input for attachment uploads — kept inside
										  the bubble wrapper for ref access; visually hidden. */}
										{!isWebsiteWidgetConversation ? (
											<input
												key={attachmentKey}
												id="inbox-attachment-upload"
												name="inbox-attachment-upload"
												ref={fileInputRef}
												type="file"
												accept="image/jpeg,image/png,image/webp,image/gif,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,video/mp4"
												className="hidden"
												onChange={(e) => {
													const file = e.target.files?.[0] ?? null;
													setAttachedFile(file);
													// Reset so the same file can be reselected
													e.target.value = "";
												}}
											/>
										) : null}
										{/* The floating bubble: rounded, border, shadow. Houses the
										  textarea on top and a bottom row with 3 icons-left +
										  draft-icon + send-button-right. (The send-mode affordance
										  now lives in the keyboard-shortcuts dialog.)
										  The slash-shortcut popover lives inside the icon row (next to
										  the ReplyPicker) so its `absolute left-0` aligns with the
										  trigger that opened it. */}
										<div
											className={cn(
												"relative rounded-2xl border border-border/70 bg-card shadow-[0_10px_32px_-12px_rgba(15,23,42,0.28),0_2px_8px_-3px_rgba(15,23,42,0.14),0_0_0_1px_rgba(15,23,42,0.02)] transition-colors",
												// GB-Agent generated text is tinted on the textarea only;
												// the opaque composer bubble itself stays card-white.
												composerAmber &&
													"border-violet-400/60 dark:border-violet-500/60",
											)}
										>
											<Textarea
												id="inbox-message-composer"
												name="inbox-message-composer"
												ref={composeRef}
												rows={4}
												onFocus={deferComposerAudioWarmup}
												onBlur={flushPendingInboxDraftWrites}
												onClick={clearComposerAmber}
												onChange={(event) => {
													if (!isRenderedChat()) return;
													const nextValue = event.target.value;
													const conversationId = selectedConversation.id;
													const seededContent =
														editSeededDraftContentRef.current[conversationId];
													const composerSeed = getDraftSeed(conversationId);
													if (
														!nextValue.trim() ||
														(seededContent && nextValue !== seededContent) ||
														(composerSeed && nextValue !== composerSeed.body)
													) {
														editSeededDraftIdRef.current[conversationId] = null;
														editSeededDraftContentRef.current[conversationId] =
															null;
														clearDraftSeed(conversationId);
													}
													setDraft(nextValue);
													// BORD-737 (Mode A): the first operator modification
													// clears the amber GB-Agent draft state back to standard.
													clearComposerAmber();
													// Split-brain guard: the operator is writing their own
													// reply, so stop any in-flight GB-Agent draft generation
													// for this conversation immediately — otherwise the agent
													// finishes a draft (or auto-sends) right behind the human.
													// No-op unless a run is actively streaming; editing a
													// staged/ready draft never triggers this.
													if (nextValue.trim()) {
														cancelGbAgentDraftRun(conversationId);
														// BORD-1001: mark the operator as having taken over, so a
														// Draft-with-me run that already settled to `final` (which
														// cancelGbAgentDraftRun cannot cancel) does not push its
														// body over this text via the ready-effect.
														typedSinceDraftStartRef.current[conversationId] =
															true;
													}
													// BORD-1001: escalate that local cancel into a real,
													// persisted Pause Robot (Full STOP) so the server-side
													// robot is silenced too and the header immediately shows
													// Paused — exactly as if the operator had clicked the
													// button. Fire-once per typing episode; composer text is
													// preserved. No-op when already paused.
													notifyComposerTyping(conversationId, nextValue);
													// BORD-347: broadcast typing (debounced at 1.5s).
													notifyTyping();
												}}
												onKeyDown={(e) => {
													if (!isRenderedChat()) {
														e.preventDefault();
														return;
													}
													if (slashMenuOpen) {
														const slashAction = resolveSlashShortcutKeyAction({
															activeIndex: slashActiveIndex,
															key: e.key,
															shortcuts: filteredSlashShortcuts,
														});
														if (slashAction) {
															e.preventDefault();
															e.stopPropagation();
															e.nativeEvent.stopImmediatePropagation();
															if (slashAction.type === "highlight") {
																setSlashActiveIndex(slashAction.index);
															} else if (slashAction.type === "select") {
																replaceDraftWithSlashShortcut(
																	renderSlashShortcutBody(
																		slashAction.shortcut.body,
																		savedReplyContext,
																	),
																);
															} else if (slashAction.type === "dismiss") {
																editSeededDraftIdRef.current[
																	selectedConversation.id
																] = null;
																setDraft("");
															}
															return;
														}
													}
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
														if (isUploading || !isCurrentSelection()) return;
														// Prefer sending attachment if present; else freeform text.
														if (attachedFile) {
															void sendAttachment();
														} else {
															void sendDraft("freeform");
														}
													}
													// action === "newline" falls through with preventDefault
													// suppressed — browsers insert a newline naturally on
													// Enter without our intervention.
												}}
												onPaste={(e) => {
													// BORD-345: clipboard paste (incl. screenshot)
													const items = e.clipboardData?.items;
													if (!items) return;
													const files = extractFilesFromClipboard(items);
													if (files.length === 0) return;
													if (isWebsiteWidgetConversation) return;
													const gated = gateAttachmentFiles(
														files,
														attachedFile ? 1 : 0,
													);
													if (gated.accepted.length === 0) return;
													e.preventDefault();
													// BORD-349: multi-file batch path. If the paste has
													// more than one accepted file (and the user hasn't
													// already queued a single file with caption), fire
													// the batch-send orchestration — text becomes its
													// own freeform message, each file a bare media
													// call, 150 ms spacing to respect Meta rate limits.
													if (!attachedFile && gated.accepted.length > 1) {
														void sendBatchFiles(gated.accepted);
														return;
													}
													// Single-file model (legacy path, keeps caption UX):
													// take the first accepted file.
													setAttachedFile(gated.accepted[0]);
													if (gated.rejected.length > 0) {
														setAttachmentWarning(
															gated.rejected[0].reason === "file_too_large"
																? t("attachments.pastedFileTooLarge")
																: t("attachments.extraPastedFilesSkipped"),
														);
													}
												}}
												placeholder={
													attachedFile
														? t("composer.optionalCaptionPlaceholder")
														: t("composer.placeholder")
												}
												value={draft}
												className={cn(
													"min-h-[7.5rem] max-h-[10.5rem] resize-none overflow-y-auto rounded-t-2xl rounded-b-none border-0 bg-background shadow-none focus-visible:ring-0",
													composerAmber &&
														"bg-violet-50 focus-visible:ring-violet-400 dark:bg-violet-950/30",
												)}
												data-amber={composerAmber ? "true" : undefined}
											/>
											<div className="flex items-center justify-between gap-2 px-3 pb-3 pt-1">
												{/* Left: 3 icons (saved-reply, attachment, emoji) + util shortcuts.
												  The slash-shortcut popover is absolutely positioned to its
												  `relative` parent (the icon-row container) so its `left-0`
												  aligns with the ReplyPicker's left edge. */}
												<div className="relative flex items-center gap-1">
													{slashShortcutPopover}
													{workspaceId && (
														<ReplyPicker
															workspaceId={workspaceId}
															onSelect={insertSavedReply}
															onShortcutsChange={setSlashShortcuts}
															context={savedReplyContext}
														/>
													)}
													{!isWebsiteWidgetConversation ? (
														<Button
															variant="ghost"
															size="icon-sm"
															type="button"
															className="shrink-0 text-muted-foreground hover:text-foreground"
															title={t("attachments.attachTitle")}
															onClick={() => fileInputRef.current?.click()}
														>
															<PaperclipIcon className="size-4" />
														</Button>
													) : null}
													<EmojiPicker onSelect={insertEmoji} />
													<Button
														variant="ghost"
														size="icon-sm"
														className="text-muted-foreground hover:text-foreground"
														type="button"
														onClick={() => {
															warmAudio();
															setShortcutsHelpOpen(true);
														}}
														title={t("shortcuts.title")}
													>
														<KeyboardIcon className="size-3.5" />
														<span className="sr-only">
															{t("shortcuts.title")}
														</span>
													</Button>
												</div>
												{/* Right: draft-with-me icon + send button (ButtonGroup) */}
												<div className="flex items-center gap-1">
													<Button
														variant="ghost"
														size="icon-sm"
														type="button"
														className="border border-red-200 bg-red-50 text-red-600 hover:bg-red-100 hover:text-red-700 dark:border-red-900/70 dark:bg-red-950/25 dark:text-red-300 dark:hover:bg-red-950/45"
														onClick={clearComposer}
														aria-label={t("composer.clear")}
														title={t("composer.clear")}
													>
														<EraserIcon className="size-4" />
													</Button>
													<GbAgentDraftWithMeAction
														iconOnly
														conversationId={selectedConversation.id}
														currentDraftText={draft}
														messages={threadMessages}
														onDraftError={handleDraftWithMeError}
														onDraftReady={handleDraftWithMeReady}
														onDraftStart={handleDraftWithMeStart}
														onPresence={notifyAgentThinking}
														triggerButtonRef={draftWithMeShortcutButtonRef}
													/>
													{attachedFile ? (
														<Button
															key={attachmentKey}
															className="gap-2"
															disabled={isUploading}
															onClick={() => void sendAttachment()}
															type="button"
														>
															<PaperclipIcon className="size-4" />
															{isUploading
																? t("composer.uploading")
																: t("composer.sendAttachment")}
														</Button>
													) : inboxTemplates.length > 0 ? (
														<ButtonGroup className="rounded-full">
															<Button
																size="sm"
																className="h-8 rounded-r-none gap-2 px-4 bg-sky-600 text-primary-foreground hover:bg-sky-700"
																onClick={() => void sendDraft("freeform")}
																disabled={isUploading}
																type="button"
															>
																<SendIcon className="size-3.5" />
																{t("composer.send")}
															</Button>
															<ButtonGroupSeparator className="bg-sky-400/50" />
															<DropdownMenu>
																<DropdownMenuTrigger asChild>
																	<Button
																		size="icon-sm"
																		className="h-8 rounded-l-none bg-sky-600 text-primary-foreground hover:bg-sky-700"
																		aria-label={t("composer.sendOptions")}
																		title={t("composer.sendOptions")}
																		type="button"
																	>
																		<ChevronDownIcon className="size-3.5" />
																	</Button>
																</DropdownMenuTrigger>
																<DropdownMenuContent
																	side="top"
																	align="end"
																	className="w-56"
																>
																	<DropdownMenuItem
																		onSelect={() => {
																			// v0.18.51 review-pass: the v0.18.50 <Select>
																			// UI that set selectedTemplateId was removed in
																			// v0.18.51, so this dropdown item is the only
																			// way to reach the Template dialog. If the
																			// sentinel is still selected (i.e. the user has
																			// never picked a template), auto-select the
																			// first available template before opening the
																			// dialog — the dialog only renders for a valid
																			// template id, so the previous "do nothing"
																			// behaviour made this menu item 100% dead UI.
																			if (
																				selectedTemplateId === NO_TEMPLATE_VALUE
																			) {
																				const firstTemplateId =
																					inboxTemplateGroups[0]?.templates[0]
																						?.id;
																				if (!firstTemplateId) return;
																				setSelectedTemplateId(firstTemplateId);
																			}
																			setTemplateDialogOpen(true);
																		}}
																		disabled={attachedFile !== null}
																	>
																		<FileTextIcon className="size-4 mr-2" />
																		{t("composer.template")}
																	</DropdownMenuItem>
																</DropdownMenuContent>
															</DropdownMenu>
														</ButtonGroup>
													) : (
														// No templates available — just a single send
														// button (the dropdown is redundant when there's
														// nothing to put in it). The freeform send still
														// works for plain text.
														<Button
															size="sm"
															className="h-8 gap-2 px-4 bg-sky-600 text-primary-foreground hover:bg-sky-700"
															onClick={() => void sendDraft("freeform")}
															disabled={isUploading}
															type="button"
														>
															<SendIcon className="size-3.5" />
															{t("composer.send")}
														</Button>
													)}
												</div>
											</div>
										</div>
									</div>
									{/* v0.18.51: staged-reply chip + attachment preview sit ABOVE the
									  floating bubble (at chat-column level, not inside the bubble
									  wrapper) so they overlay the chat background without pushing
									  the bubble down. The chips match the bubble's rounded-2xl
									  and drop the floating shadow-sm so the visual hierarchy reads
									  as a single "composer stack" (bubble + chips) rather than
									  three independent cards. */}
									{!isWebsiteWidgetConversation && attachedFile ? (
										<div
											key={attachmentKey}
											className="mx-4 mb-2 flex items-center gap-2 rounded-2xl border bg-background px-3 py-2 text-sm"
										>
											{attachedFile.type.startsWith("image/") ? (
												<ImageIcon className="size-4 shrink-0 text-muted-foreground" />
											) : (
												<FileIcon className="size-4 shrink-0 text-muted-foreground" />
											)}
											<span className="flex-1 truncate font-medium">
												{attachedFile.name}
											</span>
											<span className="shrink-0 text-xs text-muted-foreground">
												{attachedFile.size < 1024 * 1024
													? `${Math.round(attachedFile.size / 1024)} KB`
													: `${(attachedFile.size / (1024 * 1024)).toFixed(1)} MB`}
											</span>
											<Button
												variant="ghost"
												size="icon"
												className="size-6 shrink-0"
												type="button"
												onClick={() => setAttachedFile(null)}
											>
												<XIcon className="size-3" />
											</Button>
										</div>
									) : null}
									{stagedReply ? (
										<div className="mx-4 mb-2 flex items-start gap-2 rounded-2xl border border-l-2 border-l-emerald-500 bg-background px-3 py-2 text-sm">
											<CornerUpLeftIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
											<div className="min-w-0 flex-1">
												<div className="truncate text-[11px] font-medium text-muted-foreground">
													{t("composer.replyingTo", {
														name: stagedReply.authorLabel,
													})}
												</div>
												<div className="truncate text-xs text-muted-foreground/90">
													{stagedReply.body.trim() || "—"}
												</div>
											</div>
											<Button
												variant="ghost"
												size="icon"
												className="size-6 shrink-0"
												type="button"
												aria-label={t("composer.cancelReply")}
												onClick={() => setStagedReply(null)}
											>
												<XIcon className="size-3" />
											</Button>
										</div>
									) : null}
									{draftWithMeInlineError ? (
										<div className="mt-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">
											{draftWithMeInlineError}
										</div>
									) : null}
								</div>

								{isContactPaneOpen ? (
									<>
										{/* Contact drawer / Notes tab */}
										<div className={INBOX_CONTACT_PANE_CLASS}>
											<div className="flex-none p-4">
												<div className="flex items-center gap-1">
													<Button
														variant={
															detailTab === "contact" ? "secondary" : "ghost"
														}
														size="sm"
														className="gap-1.5"
														onClick={() => setDetailTab("contact")}
													>
														{isGroupConversation ? (
															<UsersRoundIcon className="size-3.5" />
														) : (
															<ContactRoundIcon className="size-3.5" />
														)}
														{isGroupConversation
															? t("detail.group")
															: t("detail.contact")}
													</Button>
													<Button
														variant={
															detailTab === "notes" ? "secondary" : "ghost"
														}
														size="sm"
														className="gap-1.5"
														onClick={() => setDetailTab("notes")}
													>
														<StickyNoteIcon className="size-3.5" />
														{t("detail.notes")}
													</Button>
												</div>
											</div>
											<Separator />
											{detailTab === "notes" ? (
												<ConversationNotes
													conversationId={selectedConversation.id}
													currentUserId={currentOperator?.id}
												/>
											) : (
												<div className={INBOX_CONTACT_SCROLL_REGION_CLASS}>
													<ScrollArea className="h-full">
														<div className="space-y-6 p-4">
															<section className="space-y-2">
																<div className="text-sm font-medium">
																	{isGroupConversation
																		? t("groups.profile")
																		: t("contact.profile")}
																</div>
																{isGroupConversation ? (
																	<div className="space-y-3 rounded-xl border border-border/70 p-4">
																		<div className="flex items-center gap-3">
																			<div className="flex size-10 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-300">
																				<UsersRoundIcon className="size-5" />
																			</div>
																			<div className="min-w-0">
																				<div className="truncate text-sm font-medium">
																					{selectedConversationTitle}
																				</div>
																				<div className="text-xs text-muted-foreground">
																					{t("groups.participantCount", {
																						count:
																							selectedConversation.group
																								?.participantCount ?? 0,
																					})}
																				</div>
																			</div>
																		</div>
																		<div className="space-y-1 text-sm text-muted-foreground">
																			<div>
																				{t("groups.id")}:{" "}
																				{selectedConversation.group?.id ??
																					t("groups.noId")}
																			</div>
																			<div>{t("groups.inviteHidden")}</div>
																		</div>
																	</div>
																) : (
																	<>
																		<ContactAvatarEditor
																			contactId={
																				selectedConversation.contact.id
																			}
																			name={selectedConversation.contact.name}
																			waId={selectedConversation.contact.waId}
																			phoneE164={
																				selectedConversation.contact.phoneNumber
																			}
																			avatarUrl={
																				selectedConversation.contact.avatarUrl
																			}
																		/>
																		<div className="text-sm text-muted-foreground">
																			{selectedConversation.contact.name}
																		</div>
																		{wildixClickToCallEnabled ? (
																			<WildixClickToCallPhoneNumber
																				conversationId={selectedConversation.id}
																				className="h-auto gap-1 px-0 py-0 text-sm text-muted-foreground hover:bg-transparent hover:text-foreground"
																				displayName={
																					selectedConversation.contact.name
																				}
																				enabled={wildixClickToCallEnabled}
																				phoneNumber={
																					selectedConversation.contact
																						.phoneNumber
																				}
																			/>
																		) : (
																			<div className="text-sm text-muted-foreground">
																				{
																					selectedConversation.contact
																						.phoneNumber
																				}
																			</div>
																		)}
																		<div className="text-sm text-muted-foreground">
																			{selectedConversation.contact.email ??
																				t("contact.noEmail")}
																		</div>
																		<div className="text-sm text-muted-foreground">
																			{t("contact.subscriberStatus", {
																				status:
																					selectedConversation.contact
																						.subscriberStatus,
																			})}
																		</div>
																	</>
																)}
															</section>
															{!isGroupConversation &&
															selectedConversation.contactContextRows &&
															selectedConversation.contactContextRows.length >
																0 ? (
																<>
																	<Separator />
																	<ContactContextRowsCard
																		rows={
																			selectedConversation.contactContextRows
																		}
																		title={t("contact.attributes")}
																	/>
																</>
															) : null}
															{gbTravioClientContextEnabled &&
															!isGroupConversation &&
															selectedConversation.clientContext ? (
																<>
																	<Separator />
																	<CampaignClientContextCard
																		context={selectedConversation.clientContext}
																	/>
																</>
															) : null}
															<Separator />
															<section className="grid grid-cols-2 gap-3">
																<div className="rounded-lg border border-border/70 p-3">
																	<div className="text-xs text-muted-foreground">
																		{t("contact.orders")}
																	</div>
																	<div className="text-xl font-semibold">
																		{selectedConversation.contact.totalOrders}
																	</div>
																</div>
																<div className="rounded-lg border border-border/70 p-3">
																	<div className="text-xs text-muted-foreground">
																		LTV
																	</div>
																	<div className="text-xl font-semibold">
																		{formatCurrency(
																			selectedConversation.contact
																				.lifetimeValue,
																		)}
																	</div>
																</div>
															</section>
															<Separator />
															<section className="space-y-2">
																<div className="flex items-center gap-2 text-sm font-medium">
																	<ContactRoundIcon className="size-4" />
																	{t("contact.tags")}
																</div>
																<div className="flex flex-wrap gap-2">
																	{selectedConversation.tags.map((tag) => (
																		<span
																			className="rounded-full border border-border/70 px-2 py-1 text-xs text-muted-foreground"
																			key={tag.id}
																		>
																			{tag.label}
																		</span>
																	))}
																</div>
															</section>
															<Separator />
															<section className="space-y-3">
																<div className="text-sm font-medium">
																	{t("detail.notes")}
																</div>
																{selectedConversation.notes.map((note) => (
																	<div
																		className="rounded-xl border border-border/70 p-3"
																		key={note.id}
																	>
																		<div className="text-xs text-muted-foreground">
																			{note.authorName} ·{" "}
																			{formatDateTime(note.createdAt)}
																		</div>
																		<div className="mt-2 text-sm leading-6">
																			{note.body}
																		</div>
																	</div>
																))}
															</section>
														</div>
													</ScrollArea>
												</div>
											)}
										</div>
									</>
								) : null}
							</div>
						) : (
							<div className={INBOX_THREAD_COLUMN_CLASS}>
								<ConversationTabs
									tabs={conversationTabs}
									activeId={selectedId || null}
									unreadConversationIds={unreadTabConversationIds}
									labels={{
										ariaLabel: t("conversationTabs.ariaLabel"),
										open: (title) => t("conversationTabs.open", { title }),
										close: (title) => t("conversationTabs.close", { title }),
										previous: t("conversationTabs.previous"),
										next: t("conversationTabs.next"),
									}}
									onSelect={selectConversationTab}
									onClose={closeConversationTab}
								/>
								<EmptyState
									icon={InboxIcon}
									title={t("empty.title")}
									description={t("empty.description")}
									action={{
										label: t("newMessage"),
										onClick: () => setNewConversationOpen(true),
									}}
									className="flex-1"
								/>
							</div>
						)}
					</div>
				</InboxSidebar>
			</div>
			{/* Template variables dialog */}
			{!isWebsiteWidgetConversation &&
				selectedTemplateId !== NO_TEMPLATE_VALUE &&
				selectedTemplateWithComponents && (
					<TemplateVariablesDialog
						open={templateDialogOpen}
						onOpenChange={setTemplateDialogOpen}
						template={selectedTemplateWithComponents}
						onConfirm={({
							body,
							templateComponents,
							templateLocale,
							headerImageUrl,
						}) => {
							setTemplateDialogOpen(false);
							void sendDraftWithComponents("template", {
								body,
								templateComponents,
								templateLocale,
								headerImageUrl,
							});
						}}
						isSending={false}
					/>
				)}
		</>
	);
};
