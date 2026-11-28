// BORD-346: pin / mute / archive dropdown for the conversation header.

"use client";

import { Button } from "@repo/design-system/components/ui/button";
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
	DropdownMenuSeparator,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
	DropdownMenuTrigger,
} from "@repo/design-system/components/ui/dropdown-menu";
import { Label } from "@repo/design-system/components/ui/label";
import { Textarea } from "@repo/design-system/components/ui/textarea";
import {
	isCampaignSendMessage,
	type Message,
	resolveInboxSortKey,
} from "@repo/domain";
import {
	ArchiveIcon,
	BellOffIcon,
	FlagOffIcon,
	LinkIcon,
	MailIcon,
	MoreHorizontalIcon,
	PinIcon,
	ShieldCheckIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useId, useState } from "react";
import { buildConversationHandoffUrl } from "@/lib/inbox-conversation-links";

export interface ConversationActionsState {
	readonly pinned: boolean;
	readonly archived: boolean;
	readonly mutedUntil: string | null;
	readonly flagged?: boolean;
}

interface ConversationActionsMenuProps {
	readonly conversationId: string;
	readonly state: ConversationActionsState;
	readonly onChange?: (next: ConversationActionsState) => void;
	readonly onMarkUnread?: () => void;
	/**
	 * Current contact consent state. When "opted_out" the override item is
	 * highlighted as the primary remedy; the action is available regardless so an
	 * operator can re-affirm consent at any time.
	 */
	readonly contactConsentState?: "unknown" | "opted_in" | "opted_out" | null;
	/** Fired after a successful opt-out override so the parent can refresh. */
	readonly onConsentOverridden?: () => void;
}

const muteUntilFromHours = (hours: number) =>
	new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();

const call = async (
	conversationId: string,
	body: Record<string, unknown>,
): Promise<Record<string, unknown>> => {
	const res = await fetch(
		`/api/inbox/conversations/${encodeURIComponent(conversationId)}/actions`,
		{
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		},
	);
	if (!res.ok) {
		const err = (await res.json().catch(() => ({}))) as { error?: string };
		throw new Error(err.error ?? `action_failed_${res.status}`);
	}
	return (await res.json()) as Record<string, unknown>;
};

export const ConversationActionsMenu = ({
	conversationId,
	state,
	onChange,
	onMarkUnread,
	contactConsentState,
	onConsentOverridden,
}: ConversationActionsMenuProps) => {
	const t = useTranslations("inbox.actions");
	const [busy, setBusy] = useState(false);
	const [err, setErr] = useState<string | null>(null);
	const [copyStatus, setCopyStatus] = useState<"copied" | "failed" | null>(
		null,
	);
	const [overrideOpen, setOverrideOpen] = useState(false);
	const [overrideReason, setOverrideReason] = useState("");
	const [overrideBusy, setOverrideBusy] = useState(false);
	const [overrideErr, setOverrideErr] = useState<string | null>(null);
	const reasonFieldId = useId();

	const run = useCallback(
		async (
			body: Record<string, unknown>,
			optimistic: ConversationActionsState,
		) => {
			setBusy(true);
			setErr(null);
			try {
				await call(conversationId, body);
				onChange?.(optimistic);
			} catch (e) {
				setErr(e instanceof Error ? e.message : "action_failed");
			} finally {
				setBusy(false);
			}
		},
		[conversationId, onChange],
	);

	const togglePin = useCallback(() => {
		const nextPinned = !state.pinned;
		void run(
			{ action: nextPinned ? "pin" : "unpin" },
			{ ...state, pinned: nextPinned },
		);
	}, [run, state]);

	const mute = useCallback(
		(hours: number | "forever") => {
			const until =
				hours === "forever" ? "infinity" : muteUntilFromHours(hours);
			void run(
				{ action: "mute", muteUntil: until },
				{
					...state,
					mutedUntil: until,
				},
			);
		},
		[run, state],
	);

	const unmute = useCallback(
		() => run({ action: "unmute" }, { ...state, mutedUntil: null }),
		[run, state],
	);

	const toggleArchive = useCallback(() => {
		const nextArchived = !state.archived;
		void run(
			{ action: nextArchived ? "archive" : "unarchive" },
			{ ...state, archived: nextArchived },
		);
	}, [run, state]);

	const unflag = useCallback(
		() => run({ action: "unflag" }, { ...state, flagged: false }),
		[run, state],
	);

	const markUnread = useCallback(() => {
		void run({ action: "mark_unread" }, state);
		onMarkUnread?.();
	}, [run, state, onMarkUnread]);

	const copyConversationLink = useCallback(async () => {
		setCopyStatus(null);
		try {
			const origin = window.location.origin;
			const link = buildConversationHandoffUrl(conversationId, origin);
			if (!navigator.clipboard?.writeText) {
				throw new Error("clipboard_unavailable");
			}
			await navigator.clipboard.writeText(link);
			setCopyStatus("copied");
			window.setTimeout(() => setCopyStatus(null), 2000);
		} catch {
			setCopyStatus("failed");
		}
	}, [conversationId]);

	const submitOverride = useCallback(async () => {
		setOverrideBusy(true);
		setOverrideErr(null);
		try {
			const res = await fetch(
				`/api/inbox/conversations/${encodeURIComponent(conversationId)}/consent-override`,
				{
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(
						overrideReason.trim() ? { reason: overrideReason.trim() } : {},
					),
				},
			);
			if (!res.ok) {
				const payload = (await res.json().catch(() => ({}))) as {
					error?: string;
				};
				throw new Error(payload.error ?? `override_failed_${res.status}`);
			}
			setOverrideOpen(false);
			setOverrideReason("");
			onConsentOverridden?.();
		} catch (e) {
			setOverrideErr(e instanceof Error ? e.message : "override_failed");
		} finally {
			setOverrideBusy(false);
		}
	}, [conversationId, overrideReason, onConsentOverridden]);

	return (
		<>
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<Button
						variant="ghost"
						size="icon"
						className="size-8"
						aria-label={t("ariaLabel")}
						disabled={busy}
					>
						<MoreHorizontalIcon className="size-4" />
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="w-52">
					<DropdownMenuItem onSelect={copyConversationLink}>
						<LinkIcon className="size-4" />
						{t("copyConversationLink")}
					</DropdownMenuItem>
					<DropdownMenuSeparator />
					<DropdownMenuItem
						onSelect={(event) => {
							// Keep the dropdown from stealing focus from the dialog.
							event.preventDefault();
							setOverrideErr(null);
							setOverrideOpen(true);
						}}
					>
						<ShieldCheckIcon className="size-4" />
						{contactConsentState === "opted_out"
							? t("overrideOptOut")
							: t("overrideConsent")}
					</DropdownMenuItem>
					<DropdownMenuSeparator />
					{state.flagged ? (
						<DropdownMenuItem onSelect={unflag}>
							<FlagOffIcon className="size-4" />
							Unflag conversation
						</DropdownMenuItem>
					) : null}
					<DropdownMenuItem onSelect={togglePin}>
						<PinIcon className="size-4" />
						{state.pinned ? t("unpinConversation") : t("pinConversation")}
					</DropdownMenuItem>
					{state.mutedUntil ? (
						<DropdownMenuItem onSelect={unmute}>
							<BellOffIcon className="size-4" />
							{t("unmute")}
						</DropdownMenuItem>
					) : (
						<DropdownMenuSub>
							<DropdownMenuSubTrigger>
								<BellOffIcon className="size-4" />
								{t("mute")}
							</DropdownMenuSubTrigger>
							<DropdownMenuSubContent>
								<DropdownMenuItem onSelect={() => mute(1)}>
									{t("muteFor1Hour")}
								</DropdownMenuItem>
								<DropdownMenuItem onSelect={() => mute(8)}>
									{t("muteFor8Hours")}
								</DropdownMenuItem>
								<DropdownMenuItem onSelect={() => mute(24)}>
									{t("muteFor24Hours")}
								</DropdownMenuItem>
								<DropdownMenuItem onSelect={() => mute("forever")}>
									{t("muteUntilUnmute")}
								</DropdownMenuItem>
							</DropdownMenuSubContent>
						</DropdownMenuSub>
					)}
					<DropdownMenuSeparator />
					<DropdownMenuItem onSelect={markUnread}>
						<MailIcon className="size-4" />
						{t("markAsUnread")}
					</DropdownMenuItem>
					<DropdownMenuSeparator />
					<DropdownMenuItem onSelect={toggleArchive}>
						<ArchiveIcon className="size-4" />
						{state.archived
							? t("unarchiveConversation")
							: t("archiveConversation")}
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
			<Dialog open={overrideOpen} onOpenChange={setOverrideOpen}>
				<DialogContent className="sm:max-w-md">
					<DialogHeader>
						<DialogTitle>{t("overrideDialog.title")}</DialogTitle>
						<DialogDescription>
							{t("overrideDialog.description")}
						</DialogDescription>
					</DialogHeader>
					<div className="space-y-2">
						<Label htmlFor={reasonFieldId}>
							{t("overrideDialog.reasonLabel")}
						</Label>
						<Textarea
							id={reasonFieldId}
							value={overrideReason}
							onChange={(event) => setOverrideReason(event.target.value)}
							placeholder={t("overrideDialog.reasonPlaceholder")}
							maxLength={1000}
							rows={3}
							disabled={overrideBusy}
						/>
						<p className="text-xs text-muted-foreground">
							{t("overrideDialog.auditNote")}
						</p>
						{overrideErr ? (
							<p className="text-xs text-destructive" role="alert">
								{t("overrideDialog.error")}
							</p>
						) : null}
					</div>
					<DialogFooter>
						<Button
							variant="outline"
							onClick={() => setOverrideOpen(false)}
							disabled={overrideBusy}
						>
							{t("overrideDialog.cancel")}
						</Button>
						<Button
							onClick={() => void submitOverride()}
							disabled={overrideBusy}
						>
							{overrideBusy
								? t("overrideDialog.submitting")
								: t("overrideDialog.confirm")}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
			{copyStatus ? (
				<span
					className={
						copyStatus === "copied"
							? "text-xs text-muted-foreground"
							: "text-xs text-destructive"
					}
					role="status"
				>
					{copyStatus === "copied"
						? t("copyConversationLinkSuccess")
						: t("copyConversationLinkError")}
				</span>
			) : null}
			{err ? (
				<span className="text-xs text-destructive" role="alert">
					{err}
				</span>
			) : null}
		</>
	);
};

/**
 * Sort conversations: pinned first (by pinned_at desc), then unpinned by
 * lastMessageAt desc. Exported for unit testing.
 */
const parseTimestamp = (value: string) => {
	const parsed = Date.parse(value);
	return Number.isNaN(parsed) ? 0 : parsed;
};

export const sortConversationsPinnedFirst = <
	T extends {
		pinnedAt?: string | null;
		lastMessageAt: string;
	},
>(
	items: readonly T[],
): T[] => {
	return [...items].sort((a, b) => {
		const aPinned = a.pinnedAt ? parseTimestamp(a.pinnedAt) : 0;
		const bPinned = b.pinnedAt ? parseTimestamp(b.pinnedAt) : 0;
		if (aPinned && !bPinned) return -1;
		if (!aPinned && bPinned) return 1;
		if (aPinned && bPinned) return bPinned - aPinned;
		return parseTimestamp(b.lastMessageAt) - parseTimestamp(a.lastMessageAt);
	});
};

type InboxPriorityMessage = {
	readonly direction: string;
	readonly createdAt: string;
	readonly authorLabel?: string;
	readonly sendMode?: string;
	readonly meta?: Message["meta"];
};

const getLatestInboxPriorityMessage = (conversation: {
	readonly messages?: readonly InboxPriorityMessage[];
}) =>
	(conversation.messages ?? []).reduce<InboxPriorityMessage | null>(
		(current, message) => {
			if (!current) return message;
			return parseTimestamp(message.createdAt) >
				parseTimestamp(current.createdAt)
				? message
				: current;
		},
		null,
	);

export const isLatestMessageGbAgentAutoOutbound = (conversation: {
	readonly messages?: readonly InboxPriorityMessage[];
}) => {
	const latest = getLatestInboxPriorityMessage(conversation);
	return latest?.direction === "outbound" && latest.authorLabel === "GB Agent";
};

// The latest message that is inbox activity: campaign sends are skipped, so
// a broadcast does not change how a conversation ranks.
const getLatestInboxActivityMessage = (conversation: {
	readonly messages?: readonly InboxPriorityMessage[];
}) =>
	getLatestInboxPriorityMessage({
		messages: (conversation.messages ?? []).filter(
			(message) => !isCampaignSendMessage(message),
		),
	});

/**
 * Inbox list order: the most recent activity wins. Pinned state is a visual
 * affordance, not an override for the operator's "latest at top" expectation.
 * Successful GB-Agent auto-sends (author_label="GB Agent") are treated as read
 * for ranking so the row leaves the unread cluster once the AI has answered for
 * the operator. Operator-accepted AI drafts still behave like normal human
 * outbounds.
 *
 * v0.18.205: when the server sends `inboxSortAt` (INBOX_SORT_KEY=inbox_sort_at),
 * activity is that sort key, which campaign sends never advance, and campaign
 * sends do not count as the latest message. Conversations without inbox
 * activity yet (inboxSortAt null, e.g. created by a campaign) rank below
 * everything else, as read; an unread customer message still ranks first.
 * Without `inboxSortAt` the order is exactly the lastMessageAt order above.
 */
export const sortConversationsByInboxPriority = <
	T extends {
		lastMessageAt: string;
		inboxSortAt?: string | null;
		unreadCount?: number;
		messages?: readonly InboxPriorityMessage[];
		activeFlags?: readonly { readonly activatedAt: string }[];
	},
>(
	items: readonly T[],
): T[] => {
	const now = Date.now();
	const latestFlagActivation = (item: T) =>
		(item.activeFlags ?? []).reduce(
			(latest, flag) => Math.max(latest, parseTimestamp(flag.activatedAt)),
			0,
		);
	const activityAt = (item: T) => parseTimestamp(resolveInboxSortKey(item).at);
	const score = (item: T) => {
		const sortKey = resolveInboxSortKey(item);
		const lastMessage =
			sortKey.tier === "legacy"
				? getLatestInboxPriorityMessage(item)
				: getLatestInboxActivityMessage(item);
		if (
			(item.unreadCount ?? 0) > 0 &&
			!isLatestMessageGbAgentAutoOutbound(item)
		) {
			return 3;
		}
		if (sortKey.tier === "unsorted") return -1;
		const last = parseTimestamp(sortKey.at);
		if (now - last <= 60 * 60 * 1000) return 2;
		if (lastMessage?.direction === "outbound") return 0;
		return 1;
	};
	return [...items].sort((a, b) => {
		const flagDelta = latestFlagActivation(b) - latestFlagActivation(a);
		if (flagDelta !== 0) return flagDelta;
		const scoreDelta = score(b) - score(a);
		if (scoreDelta !== 0) return scoreDelta;
		return activityAt(b) - activityAt(a);
	});
};

/**
 * True when muted_until is in the future (or "infinity"). Exported for tests.
 */
export const isMutedAt = (
	mutedUntil: string | null | undefined,
	now: Date = new Date(),
): boolean => {
	if (!mutedUntil) return false;
	if (mutedUntil === "infinity") return true;
	const ts = Date.parse(mutedUntil);
	if (Number.isNaN(ts)) return false;
	return ts > now.getTime();
};
