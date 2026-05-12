"use client";

import {
	Avatar,
	AvatarFallback,
} from "@repo/design-system/components/ui/avatar";
import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@repo/design-system/components/ui/popover";
import { ScrollArea } from "@repo/design-system/components/ui/scroll-area";
import type { Operator } from "@repo/domain";
import {
	CheckIcon,
	ContactRoundIcon,
	SearchIcon,
	UserMinusIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CachedOperatorInfo } from "@/lib/inbox-cache";
import { sanitizeOperatorInfo } from "@/lib/inbox-cache";
import { useInboxStore } from "@/stores";
import { useOperatorCache } from "./inbox/operator-cache-context";

type OperatorInfo = Omit<CachedOperatorInfo, "cachedAt">;

interface ConversationAssignProps {
	readonly conversationId: string;
	readonly currentAssigneeId: string | null;
	readonly currentAssigneeIds?: readonly string[];
	readonly currentAssignees?: readonly Operator[];
	readonly workspaceId?: string | null;
	readonly currentOperatorId?: string | null;
	readonly onAssignChange?: (input: {
		readonly assigneeIds: readonly string[];
		readonly assigneeNames: readonly string[];
	}) => Promise<void> | void;
}

const dedupeIds = (ids: readonly string[]) =>
	Array.from(new Set(ids.filter(Boolean)));

const ASSIGNMENT_PENDING_LABEL = "Saving…";
const ASSIGNMENT_ERROR_LABEL = "Sync failed";
const ASSIGNMENT_ERROR_INLINE_MESSAGE =
	"Couldn't save assignment. Showing last saved assignees.";

const areIdsEqual = (left: readonly string[], right: readonly string[]) =>
	left.length === right.length &&
	left.every((id, index) => id === right[index]);

const formatAssignmentError = (error: string | undefined) => {
	if (!error || error === "assignment_failed") {
		return "Couldn't update assignment. Try again.";
	}
	if (error.startsWith("assign_failed_")) {
		const status = Number.parseInt(error.slice("assign_failed_".length), 10);
		if (Number.isFinite(status)) {
			return `Couldn't update assignment (HTTP ${status}). Try again.`;
		}
	}
	return "Couldn't update assignment. Try again.";
};

export const ConversationAssign = ({
	conversationId,
	currentAssigneeId,
	currentAssigneeIds,
	currentAssignees,
	workspaceId,
	currentOperatorId,
	onAssignChange,
}: ConversationAssignProps) => {
	const t = useTranslations("inbox.assign");
	const { pendingAssignments, setPendingAssignment, clearPendingAssignment } =
		useInboxStore();
	const operatorCache = useOperatorCache({
		workspaceId: workspaceId ?? null,
		cacheOwnerId: currentOperatorId ?? null,
	});

	const [operators, setOperators] = useState<OperatorInfo[]>([]);
	const [authoritativeOperatorIds, setAuthoritativeOperatorIds] = useState<
		ReadonlySet<string>
	>(() => new Set());
	const [isRefreshingOperators, setIsRefreshingOperators] = useState(false);
	const [isOpen, setIsOpen] = useState(false);
	const [search, setSearch] = useState("");
	const [isSubmitting, setIsSubmitting] = useState(false);
	const searchInputRef = useRef<HTMLInputElement>(null);

	const pendingAssignment = pendingAssignments[conversationId] ?? null;
	const rosterByIdRef = useRef<ReadonlyMap<string, OperatorInfo>>(new Map());
	const pendingIdsRef = useRef<readonly string[] | null>(null);
	const processingRef = useRef(false);
	const queuedActionsRef = useRef<Array<string | null>>([]);
	const previousCommittedIdsRef = useRef<readonly string[]>([]);
	const previousCommittedNamesRef = useRef<readonly string[]>([]);
	const latestAssignChangeHandlerRef = useRef(onAssignChange);
	const lastQueuedAssigneeIdsRef = useRef<readonly string[] | null>(null);
	const [inlineAssignmentFeedback, setInlineAssignmentFeedback] = useState<{
		readonly tone: "status" | "error";
		readonly message: string;
	} | null>(null);

	useEffect(() => {
		latestAssignChangeHandlerRef.current = onAssignChange;
	}, [onAssignChange]);

	useEffect(() => {
		rosterByIdRef.current = new Map(
			operators.map((operator) => [operator.id, operator]),
		);
	}, [operators]);

	const resolveAssigneeNames = useCallback(
		(assigneeIds: readonly string[]) => {
			const byId = rosterByIdRef.current;
			return assigneeIds.map(
				(assigneeId) =>
					byId.get(assigneeId)?.name ??
					currentAssignees?.find((operator) => operator.id === assigneeId)
						?.name ??
					t("assignedFallback"),
			);
		},
		[currentAssignees, t],
	);

	const committedAssigneeIds = useMemo(
		() =>
			dedupeIds(
				currentAssigneeIds?.length
					? currentAssigneeIds
					: currentAssigneeId
						? [currentAssigneeId]
						: [],
			),
		[currentAssigneeId, currentAssigneeIds],
	);

	const committedAssigneeNames = useMemo(() => {
		if (!committedAssigneeIds.length) return [];
		const namesFromConversation = committedAssigneeIds
			.map(
				(assigneeId) =>
					currentAssignees?.find((operator) => operator.id === assigneeId)
						?.name,
			)
			.filter((name): name is string => Boolean(name));
		if (namesFromConversation.length === committedAssigneeIds.length) {
			return namesFromConversation;
		}
		return resolveAssigneeNames(committedAssigneeIds);
	}, [committedAssigneeIds, currentAssignees, resolveAssigneeNames]);

	useEffect(() => {
		if (pendingAssignment?.status === "pending") return;
		previousCommittedIdsRef.current = committedAssigneeIds;
		previousCommittedNamesRef.current = committedAssigneeNames;
	}, [committedAssigneeIds, committedAssigneeNames, pendingAssignment?.status]);

	const displayAssigneeIds =
		pendingAssignment?.status === "pending"
			? pendingAssignment.assigneeIds
			: committedAssigneeIds;
	const displayAssigneeNames =
		pendingAssignment?.status === "pending"
			? pendingAssignment.assigneeNames
			: committedAssigneeNames;

	const applyOptimisticAssignment = useCallback(
		(
			nextAssigneeIds: readonly string[],
			nextAssigneeNames: readonly string[],
		) => {
			pendingIdsRef.current = nextAssigneeIds;
			setInlineAssignmentFeedback({
				tone: "status",
				message: ASSIGNMENT_PENDING_LABEL,
			});
			setPendingAssignment(conversationId, {
				assigneeIds: nextAssigneeIds,
				assigneeNames: nextAssigneeNames,
				status: "pending",
			});
			void latestAssignChangeHandlerRef.current?.({
				assigneeIds: nextAssigneeIds,
				assigneeNames: nextAssigneeNames,
			});
		},
		[conversationId, setPendingAssignment],
	);

	const rollbackToCommittedAssignment = useCallback(
		(error: unknown) => {
			const rollbackIds = previousCommittedIdsRef.current;
			const rollbackNames = previousCommittedNamesRef.current;
			const normalizedError =
				error instanceof Error ? error.message : "assignment_failed";
			pendingIdsRef.current = null;
			lastQueuedAssigneeIdsRef.current = rollbackIds;
			setPendingAssignment(conversationId, {
				assigneeIds: rollbackIds,
				assigneeNames: rollbackNames,
				status: "error",
				error: normalizedError,
			});
			setInlineAssignmentFeedback({
				tone: "error",
				message:
					ASSIGNMENT_ERROR_LABEL +
					": " +
					ASSIGNMENT_ERROR_INLINE_MESSAGE +
					" " +
					formatAssignmentError(normalizedError),
			});
			void latestAssignChangeHandlerRef.current?.({
				assigneeIds: rollbackIds,
				assigneeNames: rollbackNames,
			});
		},
		[conversationId, setPendingAssignment],
	);

	const runAssignmentQueue = useCallback(
		async (initialOperatorId: string | null) => {
			processingRef.current = true;
			setIsSubmitting(true);
			let operatorId: string | null = initialOperatorId;

			while (true) {
				const idsBeforeRequest =
					pendingIdsRef.current ?? previousCommittedIdsRef.current;
				try {
					const response = await fetch(
						`/api/conversations/${conversationId}/assign`,
						{
							method: "PATCH",
							headers: { "Content-Type": "application/json" },
							body: JSON.stringify(
								operatorId
									? { intent: "assign", operatorId }
									: { intent: "unassign" },
							),
						},
					);

					if (!response.ok) {
						throw new Error(`assign_failed_${response.status}`);
					}

					const committedIds = operatorId
						? dedupeIds([...idsBeforeRequest, operatorId])
						: [];
					const committedNames = committedIds.length
						? resolveAssigneeNames(committedIds)
						: [];
					pendingIdsRef.current = null;
					lastQueuedAssigneeIdsRef.current = committedIds;
					previousCommittedIdsRef.current = committedIds;
					previousCommittedNamesRef.current = committedNames;
					clearPendingAssignment(conversationId);
					setInlineAssignmentFeedback(null);
				} catch (error) {
					console.error("Assignment error:", error);
					rollbackToCommittedAssignment(error);
				}

				const queuedNext = queuedActionsRef.current.shift();
				if (queuedNext === undefined) break;
				operatorId = queuedNext;
			}

			processingRef.current = false;
			setIsSubmitting(false);
		},
		[
			clearPendingAssignment,
			conversationId,
			resolveAssigneeNames,
			rollbackToCommittedAssignment,
		],
	);

	const queueAssignment = useCallback(
		(operatorId: string | null) => {
			const baselineIds = pendingIdsRef.current ?? displayAssigneeIds;
			const nextAssigneeIds = operatorId
				? dedupeIds([...baselineIds, operatorId])
				: [];

			if (processingRef.current && areIdsEqual(nextAssigneeIds, baselineIds)) {
				setIsOpen(false);
				return;
			}

			if (
				processingRef.current &&
				lastQueuedAssigneeIdsRef.current &&
				areIdsEqual(nextAssigneeIds, lastQueuedAssigneeIdsRef.current)
			) {
				setIsOpen(false);
				return;
			}

			const nextAssigneeNames = nextAssigneeIds.length
				? resolveAssigneeNames(nextAssigneeIds)
				: [];

			applyOptimisticAssignment(nextAssigneeIds, nextAssigneeNames);
			lastQueuedAssigneeIdsRef.current = nextAssigneeIds;
			setIsOpen(false);

			if (processingRef.current) {
				queuedActionsRef.current.push(operatorId);
				return;
			}
			void runAssignmentQueue(operatorId);
		},
		[
			applyOptimisticAssignment,
			displayAssigneeIds,
			resolveAssigneeNames,
			runAssignmentQueue,
		],
	);

	const handleUnassign = useCallback(() => {
		queueAssignment(null);
	}, [queueAssignment]);

	useEffect(() => {
		if (!isOpen) return;
		let cancelled = false;

		const fetchOperators = async () => {
			setIsRefreshingOperators(true);
			try {
				const cached = await operatorCache
					?.readCachedOperators()
					.catch(() => []);
				if (!cancelled && cached?.length) {
					setOperators(cached);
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
				if (!response.ok) {
					throw new Error(`fetch_failed_${response.status}`);
				}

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
				// Keep existing roster visible and retry on next open.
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
		const timer = window.setTimeout(() => searchInputRef.current?.focus(), 50);
		return () => window.clearTimeout(timer);
	}, [isOpen]);

	const filteredOperators = useMemo(() => {
		if (!search.trim()) return operators;
		const needle = search.toLowerCase();
		return operators.filter(
			(operator) =>
				operator.name.toLowerCase().includes(needle) ||
				operator.email.toLowerCase().includes(needle),
		);
	}, [operators, search]);

	const assignLabel = displayAssigneeNames.length
		? displayAssigneeNames.join(", ")
		: t("unassigned");
	const shouldShowSearch = operators.length > 15 || search.length > 0;
	const operatorListHeightClass =
		filteredOperators.length > 15 ? "h-[33rem]" : "max-h-[33rem]";
	const enforceAuthoritativeRoster = authoritativeOperatorIds.size > 0;
	const inlineFeedback = inlineAssignmentFeedback;

	return (
		<Popover open={isOpen} onOpenChange={setIsOpen}>
			<PopoverTrigger asChild>
				<Button variant="outline" size="sm" className="gap-2 text-xs">
					<ContactRoundIcon className="size-3.5" />
					{assignLabel}
				</Button>
			</PopoverTrigger>
			<PopoverContent className="w-80 p-0" align="end" sideOffset={8}>
				<div className="space-y-0">
					{shouldShowSearch ? (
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
					) : null}

					<ScrollArea className={operatorListHeightClass}>
						<div className="p-1">
							{filteredOperators.length === 0 && isRefreshingOperators ? (
								<div className="px-2 py-3 text-xs text-muted-foreground">
									{t("loading")}
								</div>
							) : filteredOperators.length === 0 ? (
								<div className="px-2 py-3 text-xs text-muted-foreground">
									{search ? t("noMatching") : t("noneFound")}
								</div>
							) : (
								filteredOperators.map((operator) => {
									const isCurrentAssignee = displayAssigneeIds.includes(
										operator.id,
									);
									const canAssignOperator = enforceAuthoritativeRoster
										? authoritativeOperatorIds.has(operator.id)
										: true;

									return (
										<button
											key={operator.id}
											type="button"
											className={`relative flex min-h-10 w-full items-center gap-2 rounded-md px-2 py-2 text-left text-xs transition-colors hover:bg-accent ${
												isCurrentAssignee
													? "bg-emerald-50 text-emerald-900 before:absolute before:left-0 before:bottom-1.5 before:top-1.5 before:w-[3px] before:rounded-r before:bg-emerald-500 hover:bg-emerald-50 dark:bg-emerald-500/10 dark:text-emerald-100 dark:hover:bg-emerald-500/15"
													: ""
											}`}
											disabled={!canAssignOperator}
											onClick={() => {
												if (canAssignOperator) queueAssignment(operator.id);
											}}
										>
											<Avatar className="size-6">
												<AvatarFallback className="text-[0.6rem]">
													{operator.name.slice(0, 2).toUpperCase()}
												</AvatarFallback>
											</Avatar>
											<div className="min-w-0 flex-1">
												<div className="truncate font-medium">
													{operator.name}
												</div>
											</div>
											{isCurrentAssignee ? (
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
							<span className="size-1 animate-bounce rounded-full bg-current [animation-delay:-0.2s]" />
							<span className="size-1 animate-bounce rounded-full bg-current [animation-delay:-0.1s]" />
							<span className="size-1 animate-bounce rounded-full bg-current" />
							<span className="sr-only">{t("refreshing")}</span>
						</div>
					) : null}

					{displayAssigneeIds.length > 0 ? (
						<div className="border-t border-border p-1">
							<button
								type="button"
								className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
								onClick={handleUnassign}
							>
								<UserMinusIcon className="size-3.5" />
								{t("unassign")}
							</button>
						</div>
					) : null}

					{inlineFeedback ? (
						<div
							className={`border-t px-2 py-1.5 text-[10px] ${
								inlineFeedback.tone === "error"
									? "border-red-200/60 text-red-700 dark:border-red-500/30 dark:text-red-300"
									: "border-border text-muted-foreground"
							}`}
						>
							{inlineFeedback.message}
						</div>
					) : null}

					{isSubmitting ? (
						<div className="sr-only" aria-live="polite">
							{t("refreshing")}
						</div>
					) : null}
				</div>
			</PopoverContent>
		</Popover>
	);
};
