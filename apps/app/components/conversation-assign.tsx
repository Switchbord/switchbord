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
import { useOperatorCache } from "./inbox/operator-cache-context";

// ── Types ──────────────────────────────────────────────────────────────

type OperatorInfo = Omit<CachedOperatorInfo, "cachedAt">;

interface ConversationAssignProps {
	readonly conversationId: string;
	readonly currentAssigneeId: string | null;
	readonly currentAssigneeIds?: readonly string[];
	readonly workspaceId?: string | null;
	readonly currentOperatorId?: string | null;
	readonly onAssignChange?: (operatorId: string | null) => void;
}

// ── Component ──────────────────────────────────────────────────────────

export const ConversationAssign = ({
	conversationId,
	currentAssigneeId,
	currentAssigneeIds,
	workspaceId,
	currentOperatorId,
	onAssignChange,
}: ConversationAssignProps) => {
	const t = useTranslations("inbox.assign");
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

	// Cached-first operators: show the historical list immediately, then refresh
	// from the authoritative workspace route in the background every time the
	// assignment menu opens.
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
				// Keep the cached list visible; retry next open.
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

	// Focus search input when popover opens
	useEffect(() => {
		if (isOpen) {
			const timer = setTimeout(() => {
				searchInputRef.current?.focus();
			}, 50);
			return () => clearTimeout(timer);
		}
	}, [isOpen]);

	// Filter operators by search
	const filteredOperators = useMemo(() => {
		if (!search.trim()) return operators;
		const lower = search.toLowerCase();
		return operators.filter(
			(op) =>
				op.name.toLowerCase().includes(lower) ||
				op.email.toLowerCase().includes(lower),
		);
	}, [operators, search]);

	const handleAssign = useCallback(
		async (operatorId: string | null) => {
			if (isSubmitting) return;
			if (operatorId && !authoritativeOperatorIds.has(operatorId)) return;
			setIsSubmitting(true);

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

				onAssignChange?.(operatorId);
				setIsOpen(false);
			} catch (error) {
				console.error("Assignment error:", error);
			} finally {
				setIsSubmitting(false);
			}
		},
		[conversationId, authoritativeOperatorIds, isSubmitting, onAssignChange],
	);

	const handleUnassign = useCallback(() => {
		void handleAssign(null);
	}, [handleAssign]);

	const selectedAssigneeIds = currentAssigneeIds?.length
		? currentAssigneeIds
		: currentAssigneeId
			? [currentAssigneeId]
			: [];
	const currentAssignees = useMemo(
		() =>
			selectedAssigneeIds.map(
				(id) =>
					operators.find((op) => op.id === id) ?? {
						id,
						name: t("assignedFallback"),
						email: "",
						avatar: null,
						role: "user",
						openConversationCount: 0,
					},
			),
		[operators, selectedAssigneeIds, t],
	);

	const assignLabel = currentAssignees.length
		? currentAssignees.map((operator) => operator.name).join(", ")
		: t("unassigned");
	const shouldShowSearch = operators.length > 15 || search.length > 0;
	const operatorListHeightClass =
		filteredOperators.length > 15 ? "h-[33rem]" : "max-h-[33rem]";
	const canAssignOperators = authoritativeOperatorIds.size > 0;

	return (
		<Popover open={isOpen} onOpenChange={setIsOpen}>
			<PopoverTrigger asChild>
				<Button
					variant="outline"
					size="sm"
					className="gap-2 text-xs"
					disabled={isSubmitting}
				>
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
									onChange={(e) => setSearch(e.target.value)}
									placeholder={t("searchPlaceholder")}
									className="flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
								/>
							</div>
						</div>
					) : null}

					{/* Operator list */}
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
									const isCurrentAssignee = selectedAssigneeIds.includes(
										operator.id,
									);
									const canAssignOperator =
										canAssignOperators &&
										authoritativeOperatorIds.has(operator.id);

									return (
										<button
											key={operator.id}
											type="button"
											className={`relative flex min-h-10 w-full items-center gap-2 rounded-md px-2 py-2 text-left text-xs transition-colors hover:bg-accent ${
												isCurrentAssignee
													? "bg-emerald-50 text-emerald-900 before:absolute before:left-0 before:top-1.5 before:bottom-1.5 before:w-[3px] before:rounded-r before:bg-emerald-500 hover:bg-emerald-50 dark:bg-emerald-500/10 dark:text-emerald-100 dark:hover:bg-emerald-500/15"
													: ""
											}`}
											disabled={isSubmitting || !canAssignOperator}
											onClick={() => {
												if (canAssignOperator) void handleAssign(operator.id);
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
							<span className="size-1 rounded-full bg-current animate-bounce [animation-delay:-0.2s]" />
							<span className="size-1 rounded-full bg-current animate-bounce [animation-delay:-0.1s]" />
							<span className="size-1 rounded-full bg-current animate-bounce" />
							<span className="sr-only">{t("refreshing")}</span>
						</div>
					) : null}

					{/* Unassign option */}
					{selectedAssigneeIds.length > 0 && (
						<div className="border-t border-border p-1">
							<button
								type="button"
								className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
								disabled={isSubmitting}
								onClick={handleUnassign}
							>
								<UserMinusIcon className="size-3.5" />
								{t("unassign")}
							</button>
						</div>
					)}
				</div>
			</PopoverContent>
		</Popover>
	);
};
