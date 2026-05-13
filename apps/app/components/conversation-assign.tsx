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

type AssignmentMutation =
	| {
			type: "assign";
			operatorId: string;
	  }
	| {
			type: "remove_assignee";
			operatorId: string;
	  }
	| {
			type: "unassign";
	  };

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

const applyMutationToIds = (
	currentIds: readonly string[],
	mutation: AssignmentMutation,
): readonly string[] => {
	switch (mutation.type) {
		case "assign":
			return dedupeIds([...currentIds, mutation.operatorId]);
		case "remove_assignee":
			return currentIds.filter(
				(assigneeId) => assigneeId !== mutation.operatorId,
			);
		case "unassign":
			return [];
		default:
			return currentIds;
	}
};

const mutationToRequestBody = (mutation: AssignmentMutation) => {
	switch (mutation.type) {
		case "assign":
			return { intent: "assign", operatorId: mutation.operatorId };
		case "remove_assignee":
			return { intent: "remove_assignee", operatorId: mutation.operatorId };
		case "unassign":
			return { intent: "unassign" };
		default:
			return { intent: "unassign" };
	}
};

const sortOperatorsForDisplay = (operators: readonly OperatorInfo[]) =>
	[...operators].sort((left, right) => {
		const byName = left.name.localeCompare(right.name, undefined, {
			sensitivity: "base",
		});
		if (byName !== 0) {
			return byName;
		}
		return left.id.localeCompare(right.id);
	});

const mergeOperatorsStable = (
	current: readonly OperatorInfo[],
	incoming: readonly OperatorInfo[],
): OperatorInfo[] => {
	const incomingById = new Map(
		incoming.map((operator) => [operator.id, operator] as const),
	);
	const preservedOrder: OperatorInfo[] = [];
	for (const existingOperator of current) {
		const nextOperator = incomingById.get(existingOperator.id);
		if (!nextOperator) {
			continue;
		}
		preservedOrder.push(nextOperator);
		incomingById.delete(existingOperator.id);
	}
	const appendedOperators = sortOperatorsForDisplay([...incomingById.values()]);
	return preservedOrder.length > 0
		? [...preservedOrder, ...appendedOperators]
		: appendedOperators;
};

const normalizeOperatorList = (
	operators: readonly OperatorInfo[],
): OperatorInfo[] => {
	const uniqueById = new Map<string, OperatorInfo>();
	for (const operator of operators) {
		uniqueById.set(operator.id, operator);
	}
	return sortOperatorsForDisplay([...uniqueById.values()]);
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
	const [saveIndicator, setSaveIndicator] = useState<
		"idle" | "saving" | "saved" | "error"
	>("idle");
	const searchInputRef = useRef<HTMLInputElement>(null);
	const popoverContentRef = useRef<HTMLDivElement | null>(null);

	const pendingAssignment = pendingAssignments[conversationId] ?? null;
	const operatorsRef = useRef<OperatorInfo[]>([]);
	const rosterByIdRef = useRef<ReadonlyMap<string, OperatorInfo>>(new Map());
	const pendingIdsRef = useRef<readonly string[] | null>(null);
	const processingRef = useRef(false);
	const queuedMutationsRef = useRef<AssignmentMutation[]>([]);
	const previousCommittedIdsRef = useRef<readonly string[]>([]);
	const previousCommittedNamesRef = useRef<readonly string[]>([]);
	const latestAssignChangeHandlerRef = useRef(onAssignChange);
	const lastQueuedAssigneeIdsRef = useRef<readonly string[] | null>(null);
	const [inlineAssignmentFeedback, setInlineAssignmentFeedback] = useState<{
		readonly tone: "status" | "error";
		readonly message: string;
	} | null>(null);
	const savedIndicatorTimerRef = useRef<number | null>(null);
	const autoCloseTimerRef = useRef<number | null>(null);
	const autoCloseArmedRef = useRef(false);
	const pointerPositionRef = useRef<{ x: number; y: number } | null>(null);

	const clearSavedIndicatorTimer = useCallback(() => {
		if (savedIndicatorTimerRef.current !== null) {
			window.clearTimeout(savedIndicatorTimerRef.current);
			savedIndicatorTimerRef.current = null;
		}
	}, []);

	const clearAutoCloseTimer = useCallback(() => {
		if (autoCloseTimerRef.current !== null) {
			window.clearTimeout(autoCloseTimerRef.current);
			autoCloseTimerRef.current = null;
		}
	}, []);

	const isPointerOutsideMenuThreshold = useCallback(() => {
		const point = pointerPositionRef.current;
		const rect = popoverContentRef.current?.getBoundingClientRect();
		if (!point || !rect) {
			return false;
		}
		return (
			point.x < rect.left - 10 ||
			point.x > rect.right + 10 ||
			point.y < rect.top - 10 ||
			point.y > rect.bottom + 10
		);
	}, []);

	const closePopover = useCallback(() => {
		autoCloseArmedRef.current = false;
		clearAutoCloseTimer();
		setSearch("");
		setIsOpen(false);
	}, [clearAutoCloseTimer]);

	const maybeAutoClose = useCallback(() => {
		if (!autoCloseArmedRef.current) {
			return;
		}
		if (!isPointerOutsideMenuThreshold()) {
			return;
		}
		closePopover();
	}, [closePopover, isPointerOutsideMenuThreshold]);

	const scheduleAutoClose = useCallback(() => {
		if (!isOpen) {
			return;
		}
		clearAutoCloseTimer();
		autoCloseArmedRef.current = false;
		autoCloseTimerRef.current = window.setTimeout(() => {
			autoCloseArmedRef.current = true;
			maybeAutoClose();
		}, 1000);
	}, [clearAutoCloseTimer, isOpen, maybeAutoClose]);

	const showSavedIndicator = useCallback(() => {
		clearSavedIndicatorTimer();
		setSaveIndicator("saved");
		savedIndicatorTimerRef.current = window.setTimeout(() => {
			setSaveIndicator("idle");
			savedIndicatorTimerRef.current = null;
		}, 1200);
	}, [clearSavedIndicatorTimer]);

	useEffect(() => {
		latestAssignChangeHandlerRef.current = onAssignChange;
	}, [onAssignChange]);

	useEffect(() => {
		operatorsRef.current = operators;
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
			clearSavedIndicatorTimer();
			setSaveIndicator("saving");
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
		[clearSavedIndicatorTimer, conversationId, setPendingAssignment],
	);

	const rollbackToCommittedAssignment = useCallback(
		(error: unknown) => {
			const rollbackIds = previousCommittedIdsRef.current;
			const rollbackNames = previousCommittedNamesRef.current;
			const normalizedError =
				error instanceof Error ? error.message : "assignment_failed";
			clearSavedIndicatorTimer();
			setSaveIndicator("error");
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
		[clearSavedIndicatorTimer, conversationId, setPendingAssignment],
	);

	const runAssignmentQueue = useCallback(
		async (initialMutation: AssignmentMutation) => {
			processingRef.current = true;
			setIsSubmitting(true);
			let mutation: AssignmentMutation | null = initialMutation;

			while (mutation) {
				try {
					const response = await fetch(
						`/api/conversations/${encodeURIComponent(conversationId)}/assign`,
						{
							method: "PATCH",
							headers: { "Content-Type": "application/json" },
							body: JSON.stringify(mutationToRequestBody(mutation)),
						},
					);
					if (!response.ok) {
						throw new Error(`assign_failed_${response.status}`);
					}

					const committedIds = applyMutationToIds(
						previousCommittedIdsRef.current,
						mutation,
					);
					const committedNames = committedIds.length
						? resolveAssigneeNames(committedIds)
						: [];
					previousCommittedIdsRef.current = committedIds;
					previousCommittedNamesRef.current = committedNames;
					lastQueuedAssigneeIdsRef.current = committedIds;

					const hasQueuedMutations = queuedMutationsRef.current.length > 0;
					if (!hasQueuedMutations) {
						pendingIdsRef.current = null;
						clearPendingAssignment(conversationId);
						setInlineAssignmentFeedback(null);
						showSavedIndicator();
					}
				} catch (error) {
					console.error("Assignment error:", error);
					queuedMutationsRef.current = [];
					rollbackToCommittedAssignment(error);
					break;
				}

				mutation = queuedMutationsRef.current.shift() ?? null;
			}

			processingRef.current = false;
			setIsSubmitting(false);
		},
		[
			clearPendingAssignment,
			conversationId,
			resolveAssigneeNames,
			rollbackToCommittedAssignment,
			showSavedIndicator,
		],
	);

	const queueMutation = useCallback(
		(mutation: AssignmentMutation) => {
			const baselineIds = pendingIdsRef.current ?? displayAssigneeIds;
			const nextAssigneeIds = applyMutationToIds(baselineIds, mutation);

			if (areIdsEqual(nextAssigneeIds, baselineIds)) {
				scheduleAutoClose();
				return;
			}
			if (
				processingRef.current &&
				lastQueuedAssigneeIdsRef.current &&
				areIdsEqual(nextAssigneeIds, lastQueuedAssigneeIdsRef.current)
			) {
				scheduleAutoClose();
				return;
			}

			const nextAssigneeNames = nextAssigneeIds.length
				? resolveAssigneeNames(nextAssigneeIds)
				: [];
			applyOptimisticAssignment(nextAssigneeIds, nextAssigneeNames);
			lastQueuedAssigneeIdsRef.current = nextAssigneeIds;
			scheduleAutoClose();

			if (processingRef.current) {
				queuedMutationsRef.current.push(mutation);
				return;
			}
			void runAssignmentQueue(mutation);
		},
		[
			applyOptimisticAssignment,
			displayAssigneeIds,
			resolveAssigneeNames,
			runAssignmentQueue,
			scheduleAutoClose,
		],
	);

	const handleOperatorRowClick = useCallback(
		(operatorId: string, isCurrentAssignee: boolean) => {
			if (isCurrentAssignee) {
				if (displayAssigneeIds.length <= 1) {
					queueMutation({ type: "unassign" });
					return;
				}
				queueMutation({ type: "remove_assignee", operatorId });
				return;
			}
			queueMutation({ type: "assign", operatorId });
		},
		[displayAssigneeIds.length, queueMutation],
	);

	const handleUnassign = useCallback(() => {
		queueMutation({ type: "unassign" });
	}, [queueMutation]);

	useEffect(() => {
		if (!isOpen) {
			return;
		}
		let cancelled = false;

		const fetchOperators = async () => {
			setIsRefreshingOperators(true);
			let visibleOperators = operatorsRef.current;
			try {
				const cached = await operatorCache
					?.readCachedOperators()
					.catch(() => []);
				const cachedOperators = normalizeOperatorList(
					(cached ?? []).map((operator) => sanitizeOperatorInfo(operator)),
				);
				if (!cancelled && cachedOperators.length > 0) {
					visibleOperators = mergeOperatorsStable(
						visibleOperators,
						cachedOperators,
					);
					setOperators(visibleOperators);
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
				const authoritativeOperators = normalizeOperatorList(
					(payload.operators ?? []).map((operator) =>
						sanitizeOperatorInfo(operator),
					),
				);
				const stableOperators = mergeOperatorsStable(
					visibleOperators,
					authoritativeOperators,
				);
				visibleOperators = stableOperators;
				if (!cancelled) {
					setOperators(stableOperators);
					setAuthoritativeOperatorIds(
						new Set(authoritativeOperators.map((operator) => operator.id)),
					);
				}
				await operatorCache.replaceCachedOperators(stableOperators);
			} catch {
				// Keep visible operators stable and retry on next open.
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

	useEffect(() => {
		if (isOpen) {
			return;
		}
		autoCloseArmedRef.current = false;
		clearAutoCloseTimer();
	}, [clearAutoCloseTimer, isOpen]);

	useEffect(() => {
		if (!isOpen) {
			return;
		}
		const handlePointerMove = (event: PointerEvent) => {
			pointerPositionRef.current = {
				x: event.clientX,
				y: event.clientY,
			};
			maybeAutoClose();
		};
		document.addEventListener("pointermove", handlePointerMove, true);
		return () => {
			document.removeEventListener("pointermove", handlePointerMove, true);
		};
	}, [isOpen, maybeAutoClose]);

	useEffect(
		() => () => {
			clearSavedIndicatorTimer();
			clearAutoCloseTimer();
		},
		[clearAutoCloseTimer, clearSavedIndicatorTimer],
	);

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
		<Popover
			open={isOpen}
			onOpenChange={(nextOpen) => {
				if (!nextOpen) {
					closePopover();
					return;
				}
				setIsOpen(true);
			}}
		>
			<PopoverTrigger asChild>
				<Button variant="outline" size="sm" className="gap-2 text-xs">
					<ContactRoundIcon className="size-3.5" />
					{assignLabel}
				</Button>
			</PopoverTrigger>
			<PopoverContent
				ref={popoverContentRef}
				className="relative w-80 p-0"
				align="end"
				sideOffset={8}
				onWheel={() => {
					scheduleAutoClose();
				}}
			>
				{saveIndicator === "saved" ? (
					<div
						data-testid="assignment-saved-indicator"
						className="pointer-events-none absolute right-2 top-2 z-10 rounded-full border border-emerald-200 bg-emerald-50 p-1 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300"
					>
						<CheckIcon className="size-3" />
					</div>
				) : null}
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
									const canInteract = isCurrentAssignee || canAssignOperator;

									return (
										<button
											key={operator.id}
											type="button"
											className={`relative flex min-h-10 w-full items-center gap-2 rounded-md px-2 py-2 text-left text-xs transition-colors hover:bg-accent ${
												isCurrentAssignee
													? "bg-emerald-50 text-emerald-900 before:absolute before:bottom-1.5 before:left-0 before:top-1.5 before:w-[3px] before:rounded-r before:bg-emerald-500 hover:bg-emerald-50 dark:bg-emerald-500/10 dark:text-emerald-100 dark:hover:bg-emerald-500/15"
													: ""
											}`}
											disabled={!canInteract}
											onClick={() => {
												if (!canInteract) {
													return;
												}
												handleOperatorRowClick(operator.id, isCurrentAssignee);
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
