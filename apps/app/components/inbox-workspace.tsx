"use client";

import { Button } from "@repo/design-system/components/ui/button";
import {
	Card,
	CardContent,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import { Input } from "@repo/design-system/components/ui/input";
import { ScrollArea } from "@repo/design-system/components/ui/scroll-area";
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
import { createClient } from "@supabase/supabase-js";
import {
	ActivityIcon,
	AlertTriangleIcon,
	Clock3Icon,
	ContactRoundIcon,
	MessageSquareIcon,
	SendIcon,
	ShieldCheckIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

// Build a browser-only Supabase client without importing @repo/database,
// which chains to vault-store.ts → pg (a Node.js-only module that breaks
// client bundle compilation).
const createBrowserSupabaseClient = () =>
	createClient(
		process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321",
		process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
			process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
			"local-development-publishable-key",
	);

const formatCurrency = (value: number) =>
	new Intl.NumberFormat("en-US", {
		style: "currency",
		currency: "USD",
		maximumFractionDigits: 0,
	}).format(value);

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
	const [draft, setDraft] = useState("");
	const [selectedTemplateId, setSelectedTemplateId] = useState<string>("");
	const [localConversations, setLocalConversations] =
		useState(initialConversations);
	const [isSending, setIsSending] = useState(false);
	const [sendError, setSendError] = useState<string | null>(null);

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
		filteredConversations.find(
			(conversation) => conversation.id === selectedId,
		) ??
		filteredConversations[0] ??
		null;

	// Realtime subscription: refresh messages when conversation messages change
	useEffect(() => {
		if (!workspaceId) return;

		const supabase = createBrowserSupabaseClient();

		const handleMessageChange = (event: {
			new?: Record<string, unknown>;
			old?: Record<string, unknown>;
		}) => {
			const record = event.new ?? event.old;
			const conversationId =
				record && typeof record.conversation_id === "string"
					? record.conversation_id
					: null;
			if (!conversationId) return;

			// Refresh from API to get updated messages for affected conversation
			const apiBase =
				process.env.NEXT_PUBLIC_API_URL ??
				(typeof window !== "undefined" ? window.location.origin : "");

			fetch(`${apiBase}/internal/conversations/${conversationId}`)
				.then((res) => (res.ok ? res.json() : null))
				.then((data: { conversation?: Conversation } | null) => {
					if (!data?.conversation) return;
					setLocalConversations((current) =>
						current.map((conv) =>
							conv.id === conversationId ? (data.conversation ?? conv) : conv,
						),
					);
				})
				.catch(() => {
					// Silently ignore refresh errors
				});
		};

		const realtimeChannel = supabase
			.channel(`workspace-messages:${workspaceId}`)
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			.on(
				"postgres_changes" as any,
				{
					event: "*",
					schema: "public",
					table: "messages",
					filter: `workspace_id=eq.${workspaceId}`,
				},
				handleMessageChange,
			)
			.subscribe();

		return () => {
			void supabase.removeChannel(realtimeChannel);
		};
	}, [workspaceId]);

	const sendDraft = useCallback(
		async (mode: "freeform" | "template") => {
			if (!selectedConversation || !draft.trim() || isSending) {
				return;
			}

			const selectedTemplate =
				mode === "template"
					? templates.find((template) => template.id === selectedTemplateId)
					: undefined;

			const optimisticMessage: Message = {
				id: `local-${Date.now()}`,
				direction: "outbound",
				deliveryStatus: "queued",
				sendMode: mode,
				authorLabel: "Operator",
				body: draft.trim(),
				createdAt: new Date().toISOString(),
				templateName: selectedTemplate?.name,
			};

			// Optimistically add message and clear draft
			setLocalConversations((current) =>
				current.map((conversation) =>
					conversation.id === selectedConversation.id
						? {
								...conversation,
								lastMessageAt: optimisticMessage.createdAt,
								messages: [...conversation.messages, optimisticMessage],
							}
						: conversation,
				),
			);
			setDraft("");
			setSendError(null);
			setIsSending(true);

			try {
				const apiBase =
					process.env.NEXT_PUBLIC_API_URL ??
					(typeof window !== "undefined" ? window.location.origin : "");

				const response = await fetch(
					`${apiBase}/internal/conversations/${selectedConversation.id}/messages`,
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
			} catch (error) {
				// Rollback optimistic message on failure
				setLocalConversations((current) =>
					current.map((conversation) =>
						conversation.id === selectedConversation.id
							? {
									...conversation,
									messages: conversation.messages.filter(
										(m) => m.id !== optimisticMessage.id,
									),
								}
							: conversation,
					),
				);
				setDraft(optimisticMessage.body);
				setSendError(
					error instanceof Error ? error.message : "Failed to send message",
				);
			} finally {
				setIsSending(false);
			}
		},
		[selectedConversation, draft, isSending, templates, selectedTemplateId],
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
						<div className="flex items-center justify-between">
							<CardTitle>Queue</CardTitle>
							<Button size="sm" variant="outline">
								Filter
							</Button>
						</div>
						<Input
							onChange={(event) => setQuery(event.target.value)}
							placeholder="Search contact, phone, queue"
							value={query}
						/>
					</CardHeader>
					<ScrollArea className="h-[720px]">
						<CardContent className="space-y-3">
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
									<select
										className="h-10 w-full rounded-md border bg-background px-3 text-sm"
										disabled={isSending}
										onChange={(event) =>
											setSelectedTemplateId(event.target.value)
										}
										value={selectedTemplateId}
									>
										<option value="">No template</option>
										{templates.map((template) => (
											<option key={template.id} value={template.id}>
												{template.name} · {template.locale}
											</option>
										))}
									</select>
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
											disabled={isSending}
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
