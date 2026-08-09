"use client";

import type { ConversationLabel } from "@repo/database";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@repo/design-system/components/ui/popover";
import { cn } from "@repo/design-system/lib/utils";
import type { Conversation } from "@repo/domain";
import { isRobotPausedAt } from "@repo/domain";
import { BellOff, Pause, ShieldBan, UsersRoundIcon } from "lucide-react";
import Image from "next/image";
import { memo, useEffect, useMemo, useState } from "react";
import { formatInboxActivityTimestamp } from "@/lib/inbox-activity-time";
import { useGbAgentDraftRunsStore } from "@/stores/gb-agent-draft-runs-store";
import {
	isLatestMessageGbAgentAutoOutbound,
	isMutedAt,
} from "./inbox/conversation-actions-menu";
import { GbAgentDraftStatusIndicator } from "./inbox/gb-agent-draft-status-indicator";
import {
	type ConversationFlagTone,
	type ConversationThreadHachureTone,
	desktopConversationThreadRowClassName,
} from "./inbox/thread-row-styles";
import { resolveConversationPreview } from "./inbox-sidebar";
import { LabelBadge } from "./label-badge";
import { SLAIndicator } from "./sla-indicator";

export interface ConversationListRowProps {
	readonly conversation: Conversation;
	readonly isSelected: boolean;
	// BORD-740: when true the row is tinted ORANGE to signal a staged GB-Agent
	// draft (belt-and-suspenders "draft with me" / connector draft-run outcome)
	// is waiting for operator review. Wired from the conversation-list data in
	// inbox-sidebar via the `pendingDraftConversationIds` set (see below).
	readonly hasPendingDraft?: boolean;
	readonly labels: readonly ConversationLabel[] | undefined;
	readonly locale: string;
	readonly mutedLabel: string;
	readonly mutedIndefinitelyLabel: string;
	readonly robotPausedLabel: string;
	readonly robotPausedIndefinitelyLabel: string;
	readonly inboundBlockedLabel: string;
	readonly metaAdLabel: string;
	readonly gbAgentDraftNeedsHumanLabel: string;
	readonly gbAgentDraftReadyLabel: string;
	readonly assignedToLabel: (input: { name: string }) => string;
	readonly unreadCountLabel: (input: { count: string }) => string;
	readonly showMoreLabelsLabel: (input: { count: string }) => string;
	readonly groupParticipantCountLabel: (input: { count: number }) => string;
	readonly onSelect: (id: string) => void;
}

const labelFromTag = (
	conversation: Conversation,
	tag: Conversation["tags"][number],
): ConversationLabel => ({
	id: tag.id,
	workspace_id: "",
	name: tag.label,
	color: tag.label.toLowerCase() === "review" ? "#7c3aed" : "#6366f1",
	created_at: conversation.lastMessageAt,
	source: "user",
});

const makeMacroLabel = (
	id: string,
	name: string,
	color: string,
	conversation: Conversation,
): ConversationLabel => ({
	id,
	workspace_id: "",
	name,
	color,
	created_at: conversation.lastMessageAt,
	source: "user",
});

const findLabelByName = (labels: readonly ConversationLabel[], name: string) =>
	labels.find((label) => label.name.trim().toLowerCase() === name);

const isMetaAttributionSource = (sourceType: string | undefined) =>
	sourceType === "ad" ||
	sourceType === "post" ||
	sourceType === "referral_conversion";

export const resolveConversationRowMacroLabels = ({
	conversation,
	hasMetaAttribution,
	labels,
}: {
	readonly conversation: Conversation;
	readonly hasMetaAttribution: boolean;
	readonly labels: readonly ConversationLabel[] | undefined;
}): ConversationLabel[] => {
	const availableLabels =
		labels && labels.length > 0
			? labels
			: conversation.tags.map((tag) => labelFromTag(conversation, tag));
	const macros: ConversationLabel[] = [];
	const reviewLabel = findLabelByName(availableLabels, "review");
	const hasActiveReview = Boolean(
		conversation.review && !conversation.review.closedAt,
	);
	if (hasActiveReview || reviewLabel) {
		macros.push(
			reviewLabel ??
				makeMacroLabel(
					`macro:review:${conversation.id}`,
					"Review",
					"#7c3aed",
					conversation,
				),
		);
	}

	const campaignLabel = findLabelByName(availableLabels, "campaign");
	if (conversation.campaign || campaignLabel) {
		macros.push(
			campaignLabel ??
				makeMacroLabel(
					`macro:campaign:${conversation.campaign?.id ?? conversation.id}`,
					"Campaign",
					"#2563eb",
					conversation,
				),
		);
	}

	const gbAgentReviewLabel = findLabelByName(
		availableLabels,
		"gb-agent-review",
	);
	if (gbAgentReviewLabel) {
		macros.push(gbAgentReviewLabel);
	}

	const metaLabel = findLabelByName(availableLabels, "meta");
	if (!hasMetaAttribution && metaLabel) {
		macros.push(metaLabel);
	}

	return macros;
};

export const resolveConversationRowLabelOverflow = (
	labels: readonly ConversationLabel[],
) => ({
	visibleLabels: labels.slice(0, 1),
	overflowLabels: labels.slice(1),
});

export const resolveGbAgentConversationRowHachureTone = ({
	gbAgentDraftStatus,
	hasLatestGbAgentAutoOutbound,
	run,
}: {
	readonly gbAgentDraftStatus: Conversation["gbAgentDraft"] extends infer Draft
		? Draft extends { readonly status: infer Status }
			? Status | null
			: null
		: null;
	readonly hasLatestGbAgentAutoOutbound: boolean;
	readonly run?: {
		readonly status: string;
		readonly phase: string;
		readonly handoffReason: string | null;
		readonly terminalDisposition?: string | null;
	} | null;
}): ConversationThreadHachureTone | null => {
	if (run?.status === "streaming") return "violet";
	if (run?.status === "error") return "red";
	// Soft-end (PR B): a `no_reply` run is a quiet terminal success — no hachure
	// tone at all. Checked BEFORE the amber branch so an intentional silence can
	// never paint the "needs human" tone (the pre-PR-B behaviour, since every
	// non-draft final frame used to set handoffReason).
	if (
		run?.status === "final" &&
		(run.terminalDisposition === "no_reply" || run.phase === "no_reply")
	) {
		return gbAgentDraftStatus === "human_review" ? "amber" : null;
	}
	if (
		run?.status === "final" &&
		(run.handoffReason || run.phase === "failed")
	) {
		return "amber";
	}
	if (gbAgentDraftStatus === "human_review") return "amber";
	if (hasLatestGbAgentAutoOutbound) return "green";
	return null;
};

const InboxActivityTime = ({
	value,
	locale,
	className,
}: {
	readonly value: string;
	readonly locale: string;
	readonly className?: string;
}) => {
	const [mounted, setMounted] = useState(false);
	const [, forceTick] = useState(0);

	useEffect(() => {
		setMounted(true);
		const interval = window.setInterval(() => forceTick((n) => n + 1), 60_000);
		return () => window.clearInterval(interval);
	}, []);

	return (
		<time
			className={cn("tabular-nums", className)}
			dateTime={value}
			title="Last message activity"
			suppressHydrationWarning
		>
			{mounted ? formatInboxActivityTimestamp(value, { locale }) : ""}
		</time>
	);
};

const ConversationListRowComponent = ({
	conversation,
	isSelected,
	hasPendingDraft = false,
	labels,
	locale,
	mutedLabel,
	mutedIndefinitelyLabel,
	robotPausedLabel,
	robotPausedIndefinitelyLabel,
	inboundBlockedLabel,
	metaAdLabel,
	gbAgentDraftNeedsHumanLabel,
	gbAgentDraftReadyLabel,
	assignedToLabel,
	unreadCountLabel,
	showMoreLabelsLabel,
	groupParticipantCountLabel,
	onSelect,
}: ConversationListRowProps) => {
	const numberFormatter = useMemo(() => new Intl.NumberFormat(), []);
	const preview = resolveConversationPreview(conversation);
	const previewAlignmentClass =
		preview.direction === "outbound" ? "text-right" : "text-left";
	const hasUnread = conversation.unreadCount > 0;
	const gbAgentDraftStatus = conversation.gbAgentDraft?.status ?? null;
	const gbAgentRun = useGbAgentDraftRunsStore(
		(state) => state.runs[conversation.id],
	);
	const hasLatestGbAgentAutoOutbound =
		isLatestMessageGbAgentAutoOutbound(conversation);
	const effectiveHasUnread = hasUnread && !hasLatestGbAgentAutoOutbound;
	const hachureTone = resolveGbAgentConversationRowHachureTone({
		gbAgentDraftStatus,
		hasLatestGbAgentAutoOutbound,
		run: gbAgentRun,
	});
	const hasActionableGbAgentDraft =
		hasPendingDraft || gbAgentDraftStatus !== null;
	const flagTone = conversation.activeFlags?.[0]?.color as
		| ConversationFlagTone
		| undefined;
	const hasActiveReview = Boolean(
		conversation.review && !conversation.review.closedAt,
	);
	const muted = isMutedAt(conversation.mutedUntil);
	const mutedTitle = conversation.mutedUntil
		? conversation.mutedUntil === "infinity"
			? mutedIndefinitelyLabel
			: mutedLabel
		: undefined;
	const robotPaused = isRobotPausedAt(conversation.robotPausedUntil);
	const robotPausedTitle = conversation.robotPausedUntil
		? conversation.robotPausedUntil === "infinity"
			? robotPausedIndefinitelyLabel
			: robotPausedLabel
		: undefined;
	const inboundBlocked = Boolean(conversation.inboundBlockedAt);
	const hasMetaAttribution = isMetaAttributionSource(
		conversation.attribution?.sourceType,
	);
	const rowLabels = resolveConversationRowMacroLabels({
		conversation,
		hasMetaAttribution,
		labels,
	});
	const { visibleLabels, overflowLabels } =
		resolveConversationRowLabelOverflow(rowLabels);
	const hasRowLabels = rowLabels.length > 0;
	const displayName = conversation.isGroup
		? (conversation.group?.name ?? conversation.subject ?? "Group conversation")
		: conversation.contact.name;
	const groupParticipantCount = conversation.group?.participantCount;

	return (
		<div
			key={conversation.id}
			data-testid="conversation-row"
			data-selected={isSelected}
			data-review={hasActiveReview ? "true" : undefined}
			data-unread={effectiveHasUnread ? "true" : undefined}
			data-hachure-tone={hachureTone ?? undefined}
			data-pending-draft={hasActionableGbAgentDraft ? "true" : undefined}
			data-flagged={flagTone ? "true" : undefined}
			className={desktopConversationThreadRowClassName({
				hasLabels: hasRowLabels,
				hachureTone,
				flagTone,
				hasPendingDraft: hasActionableGbAgentDraft,
				hasReview: hasActiveReview,
				hasUnread: effectiveHasUnread,
				isSelected,
			})}
		>
			<button
				type="button"
				aria-label={`Open conversation with ${conversation.contact.name}`}
				className="absolute inset-0 z-0 cursor-pointer rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
				onClick={() => onSelect(conversation.id)}
			/>
			<div className="pointer-events-none relative z-10 flex min-w-0 flex-1 flex-col gap-0.5">
				<div className="flex min-w-0 items-center gap-1.5">
					<span
						className={cn(
							"truncate text-sm leading-tight",
							effectiveHasUnread
								? "font-medium text-sidebar-foreground"
								: "text-sidebar-foreground/80",
						)}
					>
						{displayName}
					</span>
					{hasMetaAttribution ? (
						<span
							aria-label={metaAdLabel}
							className="inline-flex shrink-0 items-center gap-1 rounded-full border border-blue-500/20 bg-blue-50 px-1.5 py-0 text-[10px] font-medium text-blue-700 dark:bg-blue-500/10 dark:text-blue-300"
							role="img"
							title={metaAdLabel}
						>
							<Image
								alt=""
								aria-hidden="true"
								className="size-3"
								height={12}
								src="/brand/meta.svg"
								width={12}
							/>
							<span aria-hidden="true">Meta</span>
						</span>
					) : null}
					{conversation.isGroup ? (
						<span
							className="shrink-0 text-sidebar-foreground/55"
							title={conversation.group?.id ?? displayName}
							aria-label={displayName}
							role="img"
						>
							<UsersRoundIcon className="size-3" />
						</span>
					) : null}
					{muted ? (
						<span
							className="shrink-0 text-sidebar-foreground/55"
							title={mutedTitle ?? mutedLabel}
							aria-label={mutedTitle ?? mutedLabel}
							role="img"
						>
							<BellOff className="size-3" />
						</span>
					) : null}
					{robotPaused ? (
						<span
							className="shrink-0 text-amber-700/80 dark:text-amber-300/80"
							title={robotPausedTitle ?? robotPausedLabel}
							aria-label={robotPausedTitle ?? robotPausedLabel}
							role="img"
							data-testid="conversation-row-robot-paused"
						>
							<Pause className="size-3" />
						</span>
					) : null}
					{inboundBlocked ? (
						<span
							className="shrink-0 text-rose-700/80 dark:text-rose-300/80"
							title={inboundBlockedLabel}
							aria-label={inboundBlockedLabel}
							role="img"
							data-testid="conversation-row-inbound-blocked"
						>
							<ShieldBan className="size-3" />
						</span>
					) : null}
					{/* GB-Agent "Draft with me" generation status for THIS chat —
					    live + per-conversation (runs persist across chat switches),
					    so the operator sees a chat's draft is generating / ready /
					    handed-off / failed even while viewing another conversation. */}
					<GbAgentDraftStatusIndicator
						conversationId={conversation.id}
						fallbackStatus={gbAgentDraftStatus}
						title={
							gbAgentDraftStatus === "human_review"
								? gbAgentDraftNeedsHumanLabel
								: gbAgentDraftStatus === "ready"
									? gbAgentDraftReadyLabel
									: undefined
						}
					/>
				</div>
				{conversation.isGroup && groupParticipantCount != null ? (
					<span className="line-clamp-1 truncate text-[10px] text-sidebar-foreground/45">
						{groupParticipantCountLabel({ count: groupParticipantCount })}
					</span>
				) : null}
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
						{assignedToLabel({
							name: conversation.assignees
								.map((operator) => operator.name)
								.join(", "),
						})}
					</span>
				) : null}
				{visibleLabels.length > 0 ? (
					<div className="mt-1 flex flex-nowrap items-center gap-1 overflow-hidden">
						{visibleLabels.map((label) => (
							<LabelBadge key={label.id} label={label} size="sm" />
						))}
						{overflowLabels.length > 0 ? (
							<span className="pointer-events-auto">
								<Popover>
									<PopoverTrigger asChild>
										<button
											type="button"
											onClick={(event) => event.stopPropagation()}
											onKeyDown={(event) => {
												if (event.key === "Enter" || event.key === " ") {
													event.stopPropagation();
												}
											}}
											className="inline-flex h-4 shrink-0 cursor-pointer items-center rounded-full border border-border/70 bg-background/80 px-1.5 text-[10px] font-semibold leading-none text-muted-foreground shadow-sm transition-colors hover:border-primary/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
											aria-label={showMoreLabelsLabel({
												count: numberFormatter.format(overflowLabels.length),
											})}
											title={showMoreLabelsLabel({
												count: numberFormatter.format(overflowLabels.length),
											})}
										>
											…
										</button>
									</PopoverTrigger>
									<PopoverContent
										align="start"
										side="right"
										sideOffset={8}
										className="z-50 w-56 border-border/70 p-2 shadow-lg"
										onClick={(event) => event.stopPropagation()}
									>
										<div className="flex flex-wrap gap-1.5">
											{rowLabels.map((label) => (
												<LabelBadge key={label.id} label={label} size="sm" />
											))}
										</div>
									</PopoverContent>
								</Popover>
							</span>
						) : null}
					</div>
				) : null}
			</div>
			<div className="pointer-events-none relative z-10 flex shrink-0 flex-col items-end gap-1">
				<InboxActivityTime
					value={conversation.lastMessageAt}
					locale={locale}
					className="text-xs text-sidebar-foreground/45"
				/>
				<SLAIndicator
					slaDeadline={conversation.slaDeadline}
					slaBreached={conversation.slaBreached}
					slaFirstResponseAt={conversation.slaFirstResponseAt}
					size="sm"
				/>
				{effectiveHasUnread ? (
					<span
						role="img"
						className="size-1.5 rounded-full bg-emerald-500 dark:bg-emerald-400"
						aria-label={unreadCountLabel({
							count: numberFormatter.format(conversation.unreadCount),
						})}
					/>
				) : (
					<span className="size-1.5" aria-hidden="true" />
				)}
			</div>
		</div>
	);
};

const labelsArrayShallowEqual = (
	left: readonly ConversationLabel[] | undefined,
	right: readonly ConversationLabel[] | undefined,
) => {
	if (left === right) return true;
	if (!left || !right) return false;
	if (left.length !== right.length) return false;
	for (let i = 0; i < left.length; i++) {
		const a = left[i];
		const b = right[i];
		if (a.id !== b.id || a.name !== b.name || a.color !== b.color) {
			return false;
		}
	}
	return true;
};

const propsEqual = (
	prev: ConversationListRowProps,
	next: ConversationListRowProps,
) =>
	prev.conversation === next.conversation &&
	prev.conversation.review?.id === next.conversation.review?.id &&
	prev.conversation.review?.closedAt === next.conversation.review?.closedAt &&
	prev.conversation.campaign?.id === next.conversation.campaign?.id &&
	prev.conversation.attribution?.sourceType ===
		next.conversation.attribution?.sourceType &&
	prev.conversation.tags.map((tag) => tag.id).join("|") ===
		next.conversation.tags.map((tag) => tag.id).join("|") &&
	prev.conversation.tags.map((tag) => tag.label).join("|") ===
		next.conversation.tags.map((tag) => tag.label).join("|") &&
	prev.isSelected === next.isSelected &&
	prev.hasPendingDraft === next.hasPendingDraft &&
	prev.locale === next.locale &&
	prev.mutedLabel === next.mutedLabel &&
	prev.mutedIndefinitelyLabel === next.mutedIndefinitelyLabel &&
	prev.robotPausedLabel === next.robotPausedLabel &&
	prev.robotPausedIndefinitelyLabel === next.robotPausedIndefinitelyLabel &&
	prev.inboundBlockedLabel === next.inboundBlockedLabel &&
	prev.metaAdLabel === next.metaAdLabel &&
	prev.assignedToLabel === next.assignedToLabel &&
	prev.unreadCountLabel === next.unreadCountLabel &&
	prev.showMoreLabelsLabel === next.showMoreLabelsLabel &&
	prev.groupParticipantCountLabel === next.groupParticipantCountLabel &&
	prev.onSelect === next.onSelect &&
	labelsArrayShallowEqual(prev.labels, next.labels);

// BORD-522: row-level memoization. Combined with the identity-preserving
// merge in inbox-workspace.tsx#mergeConversations, a realtime event for one
// conversation now triggers exactly one row's render instead of fanning out
// across all visible rows.
export const ConversationListRow = memo(
	ConversationListRowComponent,
	propsEqual,
);
