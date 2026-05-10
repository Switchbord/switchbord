"use client";

import type { ConversationLabel } from "@repo/database";
import { RelativeTime } from "@repo/design-system/components/ui/relative-time";
import { cn } from "@repo/design-system/lib/utils";
import type { Conversation } from "@repo/domain";
import { BellOff, UsersRoundIcon } from "lucide-react";
import { memo, useMemo } from "react";
import { isMutedAt } from "./inbox/conversation-actions-menu";
import { desktopConversationThreadRowClassName } from "./inbox/thread-row-styles";
import { resolveConversationPreview } from "./inbox-sidebar";
import { LabelBadge } from "./label-badge";
import { SLAIndicator } from "./sla-indicator";

export interface ConversationListRowProps {
	readonly conversation: Conversation;
	readonly isSelected: boolean;
	readonly labels: readonly ConversationLabel[] | undefined;
	readonly locale: string;
	readonly mutedLabel: string;
	readonly mutedIndefinitelyLabel: string;
	readonly assignedToLabel: (input: { name: string }) => string;
	readonly moreLabelsLabel: (input: { count: string }) => string;
	readonly unreadCountLabel: (input: { count: string }) => string;
	readonly groupParticipantCountLabel: (input: { count: number }) => string;
	readonly onSelect: (id: string) => void;
}

const ConversationListRowComponent = ({
	conversation,
	isSelected,
	labels,
	locale,
	mutedLabel,
	mutedIndefinitelyLabel,
	assignedToLabel,
	moreLabelsLabel,
	unreadCountLabel,
	groupParticipantCountLabel,
	onSelect,
}: ConversationListRowProps) => {
	const numberFormatter = useMemo(
		() => new Intl.NumberFormat(locale),
		[locale],
	);
	const preview = resolveConversationPreview(conversation);
	const previewAlignmentClass =
		preview.direction === "outbound" ? "text-right" : "text-left";
	const hasUnread = conversation.unreadCount > 0;
	const muted = isMutedAt(conversation.mutedUntil);
	const mutedTitle = conversation.mutedUntil
		? conversation.mutedUntil === "infinity"
			? mutedIndefinitelyLabel
			: mutedLabel
		: undefined;
	const visibleLabels = labels?.slice(0, 3) ?? [];
	const displayName = conversation.isGroup
		? (conversation.group?.name ?? conversation.subject ?? "Group conversation")
		: conversation.contact.name;
	const groupParticipantCount = conversation.group?.participantCount;
	const overflowCount = labels && labels.length > 3 ? labels.length - 3 : 0;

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
						{displayName}
					</span>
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
					<div className="flex flex-wrap gap-1 mt-0.5">
						{visibleLabels.map((label) => (
							<LabelBadge key={label.id} label={label} size="sm" />
						))}
						{overflowCount > 0 ? (
							<span className="text-[10px] text-muted-foreground">
								{moreLabelsLabel({
									count: numberFormatter.format(overflowCount),
								})}
							</span>
						) : null}
					</div>
				) : null}
			</div>
			<div className="flex shrink-0 flex-col items-end gap-1">
				<RelativeTime
					value={conversation.lastMessageAt}
					title="Last message activity"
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
						aria-label={unreadCountLabel({
							count: numberFormatter.format(conversation.unreadCount),
						})}
					/>
				) : (
					<span className="size-1.5" aria-hidden="true" />
				)}
			</div>
		</button>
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
	prev.isSelected === next.isSelected &&
	prev.locale === next.locale &&
	prev.mutedLabel === next.mutedLabel &&
	prev.mutedIndefinitelyLabel === next.mutedIndefinitelyLabel &&
	prev.assignedToLabel === next.assignedToLabel &&
	prev.moreLabelsLabel === next.moreLabelsLabel &&
	prev.unreadCountLabel === next.unreadCountLabel &&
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
