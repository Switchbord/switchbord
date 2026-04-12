"use client";

import { createBrowserSupabaseClient } from "@repo/auth/client";
import { Button } from "@repo/design-system/components/ui/button";
import {
	Card,
	CardContent,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import { Input } from "@repo/design-system/components/ui/input";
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
import { DeliveryStatusBadge } from "@repo/design-system/components/whatsapp/delivery-status-badge";
import { MetricCard } from "@repo/design-system/components/whatsapp/metric-card";
import { ServiceWindowBadge } from "@repo/design-system/components/whatsapp/service-window-badge";
import type {
	Conversation,
	Message,
	RuntimeStatus,
	Template,
} from "@repo/domain";
import {
	ActivityIcon,
	AlertTriangleIcon,
	Clock3Icon,
	ContactRoundIcon,
	MessageSquareIcon,
	SendIcon,
	ShieldCheckIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

const formatCurrency = (value: number) =>
	new Intl.NumberFormat("en-US", {
		style: "currency",
		currency: "USD",
		maximumFractionDigits: 0,
	}).format(value);

const DEFAULT_INBOX_PAGE_SIZE = 200;
const NO_TEMPLATE_VALUE = "__none__";

const toTimestamp = (value: string) => {
	const timestamp = new Date(value).getTime();
	return Number.isNaN(timestamp) ? 0 : timestamp;
};

const mergeConversations = (
	current: Conversation[],
	incoming: Conversation[],
): Conversation[] => {
	if (incoming.length === 0) {
		return current;
	}

	const incomingById = new Map(
		incoming.map((conversation) => [conversation.id, conversation]),
	);
	const existingIds = new Set(current.map((conversation) => conversation.id));
	const merged = current.map(
		(conversation) => incomingById.get(conversation.id) ?? conversation,
	);

	for (const conversation of incoming) {
		if (!existingIds.has(conversation.id)) {
			merged.push(conversation);
		}
	}

	return merged.sort(
		(a, b) => toTimestamp(b.lastMessageAt) - toTimestamp(a.lastMessageAt),
	);
};

export const InboxWorkspace = ({
	initialConversations,
	templates,
	runtimeStatus,
	workspaceId,
}: {
	initialConversations: Conversation[];
	templates: Template[];
	runtimeStatus: RuntimeStatus;
	workspaceId?: string;
}) => {
	const [query, setQuery] = useState("");
	const [selectedId, setSelectedId] = useState(
		initialConversations[0]?.id ?? "",
	);
	const selectedConversationIdRef = useRef(selectedId);
	const [draft, setDraft] = useState("");
	const [selectedTemplateId, setSelectedTemplateId] =
		useState<string>(NO_TEMPLATE_VALUE);
	const [localConversations, setLocalConversations] =
		useState(initialConversations);
	const [isSending, setIsSending] = useState(false);
	const [sendError, setSendError] = useState<string | null>(null);
	const [isRefreshingConversation, setIsRefreshingConversation] =
		useState(false);
	const isMountedRef = useRef(true);
	const refreshDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const pendingConversationRefreshIdsRef = useRef<Set<string>>(new Set());
	const refreshInFlightCountRef = useRef(0);
	const latestRefreshRequestRef = useRef(0);

	const filteredConversations = useMemo(
		() =>
			localConversations.filter((conversation) => {
				const target = [
					conversation.contact.name,
					conversation.subject,
					conversation.queue,
					conversation.contact.phoneNumber,
				]
					.join(" ")
					.toLowerCase();

				return target.includes(query.toLowerCase());
			}),
		[localConversations, query],
	);

	const selectedConversation =
		localConversations.find((conversation) => conversation.id === selectedId) ??
		filteredConversations[0] ??
		null;

	const refreshConversations = useCallback(
		async (conversationIds?: readonly string[]) => {
			const uniqueConversationIds = Array.from(new Set(conversationIds ?? []));
			const requestId = latestRefreshRequestRef.current + 1;
			latestRefreshRequestRef.current = requestId;
			refreshInFlightCountRef.current += 1;
			if (isMountedRef.current) {
				setIsRefreshingConversation(true);
			}

			try {
				const params = new URLSearchParams({
					limit: String(DEFAULT_INBOX_PAGE_SIZE),
					offset: "0",
				});

				if (uniqueConversationIds.length > 0) {
					params.set("ids", uniqueConversationIds.join(","));
				}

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
				};
				const refreshedConversations = payload.conversations ?? [];

				if (
					!isMountedRef.current ||
					latestRefreshRequestRef.current !== requestId
				) {
					return;
				}

				if (uniqueConversationIds.length > 0) {
					setLocalConversations((current) =>
						mergeConversations(current, refreshedConversations),
					);
				} else {
					setLocalConversations(refreshedConversations);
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
		[],
	);

	useEffect(() => {
		return () => {
			isMountedRef.current = false;
		};
	}, []);

	// Keep local state aligned with server-rendered data from route transitions.
	useEffect(() => {
		setLocalConversations(initialConversations);
		setSelectedId((current) => {
			const nextSelectedId = initialConversations.some(
				(conversation) => conversation.id === current,
			)
				? current
				: (initialConversations[0]?.id ?? "");
			selectedConversationIdRef.current = nextSelectedId;
			return nextSelectedId;
		});
	}, [initialConversations]);

	useEffect(() => {
		selectedConversationIdRef.current = selectedId;
	}, [selectedId]);

	useEffect(() => {
		if (
			selectedTemplateId === NO_TEMPLATE_VALUE ||
			templates.some((template) => template.id === selectedTemplateId)
		) {
			return;
		}

		setSelectedTemplateId(NO_TEMPLATE_VALUE);
	}, [selectedTemplateId, templates]);

	// Refresh selected conversation when switching in case data changed while idle.
	useEffect(() => {
		if (!selectedConversation?.id) {
			return;
		}

		void refreshConversations([selectedConversation.id]);
	}, [refreshConversations, selectedConversation?.id]);

	// Realtime subscription: refresh conversation list/detail for message + status changes.
	useEffect(() => {
		if (!workspaceId) {
			return;
		}

		const supabase = createBrowserSupabaseClient();

		const queueConversationRefresh = (conversationId: string | null) => {
			if (!conversationId) {
				void refreshConversations();
				return;
			}

			pendingConversationRefreshIdsRef.current.add(conversationId);
			if (refreshDebounceRef.current) {
				clearTimeout(refreshDebounceRef.current);
			}

			refreshDebounceRef.current = setTimeout(() => {
				const pendingIds = Array.from(pendingConversationRefreshIdsRef.current);
				pendingConversationRefreshIdsRef.current.clear();
				refreshDebounceRef.current = null;
				void refreshConversations(pendingIds);
			}, 120);
		};

		const handleMessageChange = (event: {
			new?: Record<string, unknown>;
			old?: Record<string, unknown>;
		}) => {
			const record = event.new ?? event.old;
			const conversationId =
				record && typeof record.conversation_id === "string"
					? record.conversation_id
					: null;
			queueConversationRefresh(conversationId);
		};

		const handleConversationChange = (event: {
			new?: Record<string, unknown>;
			old?: Record<string, unknown>;
		}) => {
			const record = event.new ?? event.old;
			const conversationId =
				record && typeof record.id === "string" ? record.id : null;
			queueConversationRefresh(conversationId);
		};

		const realtimeChannel = supabase
			.channel(`workspace-inbox:${workspaceId}`)
			.on(
				"postgres_changes",
				{
					event: "*",
					schema: "public",
					table: "messages",
					filter: `workspace_id=eq.${workspaceId}`,
				},
				handleMessageChange,
			)
			.on(
				"postgres_changes",
				{
					event: "*",
					schema: "public",
					table: "conversations",
					filter: `workspace_id=eq.${workspaceId}`,
				},
				handleConversationChange,
			)
			.subscribe();

		return () => {
			if (refreshDebounceRef.current) {
				clearTimeout(refreshDebounceRef.current);
				refreshDebounceRef.current = null;
			}
			pendingConversationRefreshIdsRef.current.clear();
			void supabase.removeChannel(realtimeChannel);
		};
	}, [workspaceId, refreshConversations]);

	const sendDraft = useCallback(
		async (mode: "freeform" | "template") => {
			const selectedConversationId = selectedConversationIdRef.current;
			const trimmedDraft = draft.trim();
			if (!selectedConversationId || !trimmedDraft || isSending) {
				return;
			}

			const selectedTemplate =
				mode === "template" && selectedTemplateId !== NO_TEMPLATE_VALUE
					? templates.find((template) => template.id === selectedTemplateId)
					: undefined;

			if (mode === "template" && !selectedTemplate) {
				setSendError("Select a template before sending.");
				return;
			}

			const optimisticMessage: Message = {
				id: `local-${Date.now()}`,
				direction: "outbound",
				deliveryStatus: "queued",
				sendMode: mode,
				authorLabel: "Operator",
				body: trimmedDraft,
				createdAt: new Date().toISOString(),
				templateName: selectedTemplate?.name,
			};

			let rollbackSnapshot: {
				readonly lastMessageAt: string;
			} | null = null;

			// Optimistically add message and clear draft.
			setLocalConversations((current) =>
				current.map((conversation) => {
					if (conversation.id !== selectedConversationId) {
						return conversation;
					}

					rollbackSnapshot = {
						lastMessageAt: conversation.lastMessageAt,
					};

					return {
						...conversation,
						lastMessageAt: optimisticMessage.createdAt,
						messages: [...conversation.messages, optimisticMessage],
					};
				}),
			);
			setDraft("");
			setSendError(null);
			setIsSending(true);
			setIsRefreshingConversation(true);

			try {
				const response = await fetch(
					`/api/inbox/conversations/${selectedConversationId}/messages`,
					{
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({
							body: optimisticMessage.body,
							sendMode: mode,
							templateName: selectedTemplate?.name,
						}),
					},
				);

				if (!response.ok) {
					const errorData = (await response.json().catch(() => ({}))) as {
						error?: string;
					};
					throw new Error(
						errorData.error ?? `Request failed with status ${response.status}`,
					);
				}

				await refreshConversations([selectedConversationId]);
			} catch (error) {
				// Rollback optimistic message on failure.
				setLocalConversations((current) =>
					current.map((conversation) => {
						if (conversation.id !== selectedConversationId) {
							return conversation;
						}
						return {
							...conversation,
							lastMessageAt:
								rollbackSnapshot?.lastMessageAt ?? conversation.lastMessageAt,
							messages: conversation.messages.filter(
								(message) => message.id !== optimisticMessage.id,
							),
						};
					}),
				);
				setDraft(optimisticMessage.body);
				setSendError(
					error instanceof Error ? error.message : "Failed to send message",
				);
			} finally {
				setIsSending(false);
				setIsRefreshingConversation(false);
			}
		},
		[draft, isSending, refreshConversations, selectedTemplateId, templates],
	);

	return (
		<div className="space-y-6">
			<div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
				<MetricCard
					detail="Operator-facing open and pending threads."
					icon={<MessageSquareIcon className="size-4" />}
					title="Active Threads"
					value={String(localConversations.length)}
				/>
				<MetricCard
					detail="Messages waiting on queue drain or provider retry."
					icon={<Clock3Icon className="size-4" />}
					title="Queue Backlog"
					value={String(runtimeStatus.queueBacklog)}
				/>
				<MetricCard
					detail="Rejected or malformed payloads requiring replay review."
					icon={<AlertTriangleIcon className="size-4" />}
					title="Webhook Failures"
					value={String(runtimeStatus.failedWebhookCount)}
				/>
				<MetricCard
					detail="Current p95 provider latency from status reconciliation."
					icon={<ActivityIcon className="size-4" />}
					title="Provider P95"
					value={`${runtimeStatus.providerLatencyMsP95} ms`}
				/>
			</div>

			<div className="grid gap-4 xl:grid-cols-[360px_minmax(0,1fr)_320px]">
				<Card className="overflow-hidden">
					<CardHeader className="space-y-3">
						<div className="flex items-center justify-between gap-2">
							<CardTitle>Queue</CardTitle>
							{isRefreshingConversation ? (
								<span className="text-xs text-muted-foreground">
									Refreshing…
								</span>
							) : null}
						</div>
						<Input
							onChange={(event) => setQuery(event.target.value)}
							placeholder="Search contact, phone, queue"
							value={query}
						/>
					</CardHeader>
					<ScrollArea className="h-[720px]">
						<CardContent className="space-y-3">
							{filteredConversations.length === 0 ? (
								<div className="rounded-xl border border-dashed p-6 text-sm text-muted-foreground">
									No conversations match your filters yet.
								</div>
							) : null}
							{filteredConversations.map((conversation) => (
								<button
									className={`w-full rounded-xl border p-4 text-left transition ${
										selectedConversation?.id === conversation.id
											? "border-primary bg-primary/5"
											: "hover:bg-muted/50"
									}`}
									key={conversation.id}
									onClick={() => setSelectedId(conversation.id)}
									type="button"
								>
									<div className="flex items-start justify-between gap-3">
										<div className="min-w-0 space-y-1">
											<div className="truncate font-medium">
												{conversation.contact.name}
											</div>
											<div className="truncate text-sm text-muted-foreground">
												{conversation.subject}
											</div>
										</div>
										<div className="text-xs text-muted-foreground">
											{conversation.unreadCount > 0
												? `${conversation.unreadCount} new`
												: "quiet"}
										</div>
									</div>
									<div className="mt-3 flex flex-wrap items-center gap-2">
										<ConversationStatusBadge status={conversation.status} />
										<ServiceWindowBadge
											state={conversation.serviceWindowState}
										/>
										<span className="text-xs text-muted-foreground">
											{conversation.queue}
										</span>
									</div>
								</button>
							))}
						</CardContent>
					</ScrollArea>
				</Card>

				{selectedConversation ? (
					<Card className="overflow-hidden">
						<CardHeader className="space-y-3">
							<div className="flex items-start justify-between gap-4">
								<div className="space-y-2">
									<div className="flex flex-wrap items-center gap-2">
										<CardTitle>{selectedConversation.contact.name}</CardTitle>
										<ConversationStatusBadge
											status={selectedConversation.status}
										/>
										<ServiceWindowBadge
											state={selectedConversation.serviceWindowState}
										/>
									</div>
									<p className="text-sm text-muted-foreground">
										{selectedConversation.subject} ·{" "}
										{selectedConversation.contact.phoneNumber}
									</p>
								</div>
								<div className="flex flex-wrap gap-2">
									{selectedConversation.quickActions.map((action) => (
										<Button key={action.id} size="sm" variant="outline">
											{action.label}
										</Button>
									))}
								</div>
							</div>
						</CardHeader>
						<Separator />
						<ScrollArea className="h-[460px]">
							<CardContent className="space-y-4 py-4">
								{selectedConversation.messages.map((message) => (
									<div
										className={`flex ${
											message.direction === "outbound"
												? "justify-end"
												: "justify-start"
										}`}
										key={message.id}
									>
										<div className="max-w-[80%] space-y-2 rounded-2xl border bg-card px-4 py-3 shadow-sm">
											<div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
												<span>{message.authorLabel}</span>
												<span>
													{new Date(message.createdAt).toLocaleString()}
												</span>
												<DeliveryStatusBadge status={message.deliveryStatus} />
											</div>
											<div className="whitespace-pre-wrap text-sm leading-6">
												{message.body}
											</div>
										</div>
									</div>
								))}
							</CardContent>
						</ScrollArea>
						<Separator />
						<CardContent className="space-y-4 py-4">
							{(selectedConversation.draftError ?? sendError) ? (
								<div className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">
									{selectedConversation.draftError ?? sendError}
								</div>
							) : null}
							<div className="grid gap-3 md:grid-cols-[1fr_220px]">
								<Textarea
									disabled={isSending}
									onChange={(event) => setDraft(event.target.value)}
									placeholder="Compose operator reply, note, or template seed..."
									value={draft}
								/>
								<div className="space-y-3">
									<Select
										disabled={isSending}
										onValueChange={setSelectedTemplateId}
										value={selectedTemplateId}
									>
										<SelectTrigger className="w-full">
											<SelectValue placeholder="No template" />
										</SelectTrigger>
										<SelectContent>
											<SelectItem value={NO_TEMPLATE_VALUE}>
												No template
											</SelectItem>
											{templates.map((template) => (
												<SelectItem key={template.id} value={template.id}>
													{template.name} · {template.locale}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
									<div className="grid grid-cols-2 gap-2">
										<Button
											className="gap-2"
											disabled={isSending}
											onClick={() => void sendDraft("freeform")}
											type="button"
											variant="outline"
										>
											<SendIcon className="size-4" />
											{isSending ? "Sending…" : "Freeform"}
										</Button>
										<Button
											className="gap-2"
											disabled={
												isSending || selectedTemplateId === NO_TEMPLATE_VALUE
											}
											onClick={() => void sendDraft("template")}
											type="button"
										>
											<ShieldCheckIcon className="size-4" />
											{isSending ? "Sending…" : "Template"}
										</Button>
									</div>
								</div>
							</div>
						</CardContent>
					</Card>
				) : null}

				{selectedConversation ? (
					<Card className="overflow-hidden">
						<CardHeader>
							<CardTitle>Contact Drawer</CardTitle>
						</CardHeader>
						<ScrollArea className="h-[720px]">
							<CardContent className="space-y-6">
								<section className="space-y-2">
									<div className="text-sm font-medium">Profile</div>
									<div className="text-sm text-muted-foreground">
										{selectedConversation.contact.name}
									</div>
									<div className="text-sm text-muted-foreground">
										{selectedConversation.contact.phoneNumber}
									</div>
									<div className="text-sm text-muted-foreground">
										{selectedConversation.contact.email ?? "No email"}
									</div>
									<div className="text-sm text-muted-foreground">
										Subscriber status:{" "}
										{selectedConversation.contact.subscriberStatus}
									</div>
								</section>
								<Separator />
								<section className="grid grid-cols-2 gap-3">
									<div className="rounded-lg border p-3">
										<div className="text-xs text-muted-foreground">Orders</div>
										<div className="text-xl font-semibold">
											{selectedConversation.contact.totalOrders}
										</div>
									</div>
									<div className="rounded-lg border p-3">
										<div className="text-xs text-muted-foreground">LTV</div>
										<div className="text-xl font-semibold">
											{formatCurrency(
												selectedConversation.contact.lifetimeValue,
											)}
										</div>
									</div>
								</section>
								<Separator />
								<section className="space-y-2">
									<div className="flex items-center gap-2 text-sm font-medium">
										<ContactRoundIcon className="size-4" />
										Tags
									</div>
									<div className="flex flex-wrap gap-2">
										{selectedConversation.tags.map((tag) => (
											<span
												className="rounded-full border px-2 py-1 text-xs text-muted-foreground"
												key={tag.id}
											>
												{tag.label}
											</span>
										))}
									</div>
								</section>
								<Separator />
								<section className="space-y-3">
									<div className="text-sm font-medium">Notes</div>
									{selectedConversation.notes.map((note) => (
										<div className="rounded-xl border p-3" key={note.id}>
											<div className="text-xs text-muted-foreground">
												{note.authorName} ·{" "}
												{new Date(note.createdAt).toLocaleString()}
											</div>
											<div className="mt-2 text-sm leading-6">{note.body}</div>
										</div>
									))}
								</section>
							</CardContent>
						</ScrollArea>
					</Card>
				) : null}
			</div>
		</div>
	);
};
