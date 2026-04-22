"use client";

import { EmptyState } from "@repo/design-system/components/empty-state";
import { Button } from "@repo/design-system/components/ui/button";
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
import { formatRelativeTime } from "@repo/design-system/lib/format-time";
import { cn } from "@repo/design-system/lib/utils";
import type { Conversation, Template } from "@repo/domain";
import {
	ArrowLeftIcon,
	ChevronRightIcon,
	Clock,
	Inbox,
	InboxIcon,
	MessageSquare,
	MessageSquareIcon,
	SendIcon,
	ShieldCheckIcon,
	User,
} from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { ImageLightbox } from "./inbox/image-lightbox";
import { collectLightboxMedia, groupMessages } from "./inbox/media-grouping";
import { MessageBubble, sameRun } from "./inbox/message-bubble";
import { MediaGrid } from "./inbox/message-media";

// ── Types ─────────────────────────────────────────────────────────────

type Pane = "list" | "detail" | "contact";

const NO_TEMPLATE_VALUE = "__none__";

// ── Helpers ───────────────────────────────────────────────────────────

type Section = {
	id: string;
	title: string;
	icon: typeof MessageSquare;
};

const sections: Section[] = [
	{ id: "all", title: "All", icon: MessageSquare },
	{ id: "open", title: "Open", icon: Inbox },
	{ id: "mine", title: "Assigned to me", icon: User },
	{ id: "awaiting", title: "Awaiting reply", icon: Clock },
];

const filterConversations = (
	conversations: Conversation[],
	sectionId: string,
): Conversation[] => {
	switch (sectionId) {
		case "open":
			return conversations.filter((c) => c.status === "open");
		case "mine":
			return conversations.filter((c) => c.assignmentStatus === "assigned");
		case "awaiting":
			return conversations.filter((c) => c.serviceWindowState === "open");
		default:
			return conversations;
	}
};

// ── Sub-components ────────────────────────────────────────────────────

const ConversationListPane = ({
	conversations,
	selectedId,
	onSelect,
	unreadOnly,
	onUnreadToggle,
}: {
	conversations: Conversation[];
	selectedId: string | null;
	onSelect: (id: string) => void;
	unreadOnly: boolean;
	onUnreadToggle: (v: boolean) => void;
}) => {
	const [activeSection, setActiveSection] = useState("all");
	const [query, setQuery] = useState("");

	const sectionConversations = filterConversations(
		conversations,
		activeSection,
	);
	const filtered = sectionConversations.filter((c) => {
		if (unreadOnly && c.unreadCount === 0) return false;
		if (!query) return true;
		const target = [c.contact.name, c.subject, c.queue, c.contact.phoneNumber]
			.join(" ")
			.toLowerCase();
		return target.includes(query.toLowerCase());
	});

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
							{section.title}
						</button>
					);
				})}
				<button
					type="button"
					onClick={() => onUnreadToggle(!unreadOnly)}
					className={cn(
						"ml-auto rounded-full px-2 py-1 text-[10px] font-medium transition-colors whitespace-nowrap",
						unreadOnly
							? "bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-800"
							: "text-muted-foreground hover:text-foreground",
					)}
				>
					Unread
				</button>
			</div>

			{/* Search */}
			<div className="px-3 py-2 border-b border-border/60 shrink-0">
				<input
					type="text"
					placeholder="Search conversations…"
					value={query}
					onChange={(e) => setQuery(e.target.value)}
					className="h-8 w-full rounded-md border border-border bg-background px-3 text-xs placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-emerald-500"
				/>
			</div>

			{/* Conversation list */}
			<div className="flex-1 overflow-y-auto">
				{filtered.length === 0 ? (
					<EmptyState
						icon={MessageSquareIcon}
						title="No conversations yet"
						description="When customers message you, their conversations will appear here."
						className="px-6 py-12"
					/>
				) : null}
				{filtered.map((conversation) => {
					const isSelected = conversation.id === selectedId;
					const lastMsg =
						conversation.messages[conversation.messages.length - 1];
					const preview = lastMsg?.body ?? conversation.subject;
					const hasUnread = conversation.unreadCount > 0;

					return (
						<button
							key={conversation.id}
							type="button"
							onClick={() => onSelect(conversation.id)}
							className={cn(
								"flex w-full items-center gap-3 border-b border-border/40 px-4 py-3 text-left transition-colors active:bg-muted/50",
								isSelected && "bg-emerald-50/50 dark:bg-emerald-950/10",
							)}
						>
							<div className="flex min-w-0 flex-1 flex-col gap-0.5">
								<span
									className={cn(
										"truncate text-sm leading-tight",
										hasUnread
											? "font-semibold text-foreground"
											: "text-foreground/80",
									)}
								>
									{conversation.contact.name}
								</span>
								<span className="line-clamp-1 text-xs text-muted-foreground">
									{preview}
								</span>
							</div>
							<div className="flex shrink-0 flex-col items-end gap-1">
								<time className="text-[10px] tabular-nums text-muted-foreground/60">
									{formatRelativeTime(conversation.lastMessageAt)}
								</time>
								{hasUnread ? (
									<span className="size-2 rounded-full bg-emerald-500 dark:bg-emerald-400" />
								) : null}
							</div>
						</button>
					);
				})}
			</div>
		</div>
	);
};

const MobileMessageList = ({
	conversation,
}: {
	conversation: Conversation;
}) => {
	const [lightboxMessageId, setLightboxMessageId] = useState<string | null>(
		null,
	);
	const groups = useMemo(
		() => groupMessages(conversation.messages),
		[conversation.messages],
	);
	const lightboxItems = useMemo(
		() => collectLightboxMedia(conversation.messages),
		[conversation.messages],
	);
	const lightboxIndex = lightboxMessageId
		? lightboxItems.findIndex((m) => m.id === lightboxMessageId)
		: -1;
	const flat = conversation.messages;
	return (
		<>
			{groups.map((group) => {
				if (group.kind === "image-group") {
					const last = group.messages[group.messages.length - 1];
					return (
						<MessageBubble
							key={`group-${group.messages[0].id}`}
							message={last}
							isRunStart
							isRunEnd
							mediaOverride={
								<MediaGrid
									messages={group.messages}
									onOpenAt={(i) => setLightboxMessageId(group.messages[i].id)}
								/>
							}
						/>
					);
				}
				const msg = group.message;
				const idx = flat.findIndex((m) => m.id === msg.id);
				const prev = idx > 0 ? flat[idx - 1] : null;
				const next = idx >= 0 && idx < flat.length - 1 ? flat[idx + 1] : null;
				const isRunStart = !prev || !sameRun(prev, msg);
				const isRunEnd = !next || !sameRun(msg, next);
				return (
					<MessageBubble
						key={msg.id}
						message={msg}
						isRunStart={isRunStart}
						isRunEnd={isRunEnd}
						onOpenLightbox={
							msg.media?.url &&
							(msg.media.type === "image" ||
								msg.media.type === "sticker" ||
								msg.media.type === "video" ||
								msg.media.type === "audio")
								? () => setLightboxMessageId(msg.id)
								: undefined
						}
					/>
				);
			})}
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

const ConversationDetailPane = ({
	conversation,
	draft,
	onDraftChange,
	onSend,
	onBack,
	onOpenContact,
	isSending,
	sendError,
	selectedTemplateId,
	onTemplateChange,
	templates,
}: {
	conversation: Conversation;
	draft: string;
	onDraftChange: (text: string) => void;
	onSend: (mode: "freeform" | "template") => void;
	onBack: () => void;
	onOpenContact: () => void;
	isSending: boolean;
	sendError: string | null;
	selectedTemplateId: string;
	onTemplateChange: (id: string) => void;
	templates: Template[];
}) => (
	<div className="flex h-full flex-col">
		{/* Header */}
		<div className="flex items-center gap-2 border-b border-border px-3 py-2 shrink-0">
			<button
				type="button"
				onClick={onBack}
				className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
				aria-label="Back to conversation list"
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
				<span className="truncate text-xs text-muted-foreground">
					{conversation.subject}
				</span>
			</div>
			<button
				type="button"
				onClick={onOpenContact}
				className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
				aria-label="View contact info"
			>
				<ChevronRightIcon className="size-5" />
			</button>
		</div>

		{/* Messages */}
		<div className="flex-1 overflow-y-auto">
			<div className="space-y-1 p-3">
				<MobileMessageList conversation={conversation} />
			</div>
		</div>

		{/* Compose */}
		<div className="shrink-0 border-t border-border bg-muted/10 p-3">
			{(conversation.draftError ?? sendError) ? (
				<div className="mb-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
					{conversation.draftError ?? sendError}
				</div>
			) : null}
			<Textarea
				disabled={isSending}
				onChange={(event) => onDraftChange(event.target.value)}
				placeholder="Compose reply…"
				value={draft}
				className="resize-none text-sm"
				rows={2}
			/>
			<div className="mt-2 flex items-center gap-2">
				<Select
					disabled={isSending}
					onValueChange={onTemplateChange}
					value={selectedTemplateId}
				>
					<SelectTrigger className="h-8 flex-1 bg-background text-xs">
						<SelectValue placeholder="No template" />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value={NO_TEMPLATE_VALUE}>No template</SelectItem>
						{templates.map((template) => (
							<SelectItem key={template.id} value={template.id}>
								{template.name} · {template.locale}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
				<Button
					size="sm"
					variant="outline"
					disabled={isSending}
					onClick={() => onSend("freeform")}
					className="gap-1"
				>
					<SendIcon className="size-3.5" />
					{isSending ? "…" : "Send"}
				</Button>
				<Button
					size="sm"
					disabled={isSending || selectedTemplateId === NO_TEMPLATE_VALUE}
					onClick={() => onSend("template")}
					className="gap-1"
				>
					<ShieldCheckIcon className="size-3.5" />
					{isSending ? "…" : "Template"}
				</Button>
			</div>
		</div>
	</div>
);

const ContactInfoPane = ({
	conversation,
	onBack,
}: {
	conversation: Conversation;
	onBack: () => void;
}) => (
	<div className="flex h-full flex-col">
		{/* Header */}
		<div className="flex items-center gap-2 border-b border-border px-3 py-2 shrink-0">
			<button
				type="button"
				onClick={onBack}
				className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
				aria-label="Back to conversation"
			>
				<ArrowLeftIcon className="size-5" />
			</button>
			<span className="text-sm font-semibold">Contact Info</span>
		</div>

		<ScrollArea className="flex-1">
			<div className="space-y-4 p-4">
				<section className="space-y-1">
					<div className="text-sm font-medium">Profile</div>
					<div className="text-sm text-muted-foreground">
						{conversation.contact.name}
					</div>
					<div className="text-sm text-muted-foreground">
						{conversation.contact.phoneNumber}
					</div>
					<div className="text-sm text-muted-foreground">
						{conversation.contact.email ?? "No email"}
					</div>
					<div className="text-sm text-muted-foreground">
						Subscriber status: {conversation.contact.subscriberStatus}
					</div>
				</section>

				<Separator />

				<section className="grid grid-cols-2 gap-3">
					<div className="rounded-lg border border-border/70 p-3">
						<div className="text-xs text-muted-foreground">Orders</div>
						<div className="text-xl font-semibold">
							{conversation.contact.totalOrders}
						</div>
					</div>
					<div className="rounded-lg border border-border/70 p-3">
						<div className="text-xs text-muted-foreground">LTV</div>
						<div className="text-xl font-semibold">
							{new Intl.NumberFormat("en-US", {
								style: "currency",
								currency: "USD",
								maximumFractionDigits: 0,
							}).format(conversation.contact.lifetimeValue)}
						</div>
					</div>
				</section>

				<Separator />

				<section className="space-y-2">
					<div className="text-sm font-medium">Tags</div>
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
					<div className="text-sm font-medium">Notes</div>
					{conversation.notes.map((note) => (
						<div
							key={note.id}
							className="rounded-xl border border-border/70 p-3"
						>
							<div className="text-xs text-muted-foreground">
								{note.authorName} · {new Date(note.createdAt).toLocaleString()}
							</div>
							<div className="mt-2 text-sm leading-6">{note.body}</div>
						</div>
					))}
				</section>
			</div>
		</ScrollArea>
	</div>
);

// ── Main mobile layout ────────────────────────────────────────────────

export const InboxMobileLayout = ({
	conversations,
	templates,
}: {
	conversations: Conversation[];
	templates: Template[];
}) => {
	const [selectedId, setSelectedId] = useState(conversations[0]?.id ?? "");
	const [activePane, setActivePane] = useState<Pane>("list");
	const [draft, setDraft] = useState("");
	const [selectedTemplateId, setSelectedTemplateId] =
		useState<string>(NO_TEMPLATE_VALUE);
	const [isSending, setIsSending] = useState(false);
	const [sendError, setSendError] = useState<string | null>(null);
	const [unreadOnly, setUnreadOnly] = useState(false);

	const selectedConversation = useMemo(
		() =>
			conversations.find((c) => c.id === selectedId) ??
			conversations[0] ??
			null,
		[conversations, selectedId],
	);

	const handleSelect = useCallback((id: string) => {
		setSelectedId(id);
		setActivePane("detail");
	}, []);

	const handleOpenContact = useCallback(() => {
		setActivePane("contact");
	}, []);

	const handleBack = useCallback(() => {
		setActivePane((prev) => {
			if (prev === "contact") return "detail";
			return "list";
		});
	}, []);

	const sendDraft = useCallback(
		async (mode: "freeform" | "template") => {
			const cid = selectedId;
			const trimmedDraft = draft.trim();
			if (!cid || !trimmedDraft || isSending) return;

			const selectedTemplate =
				mode === "template" && selectedTemplateId !== NO_TEMPLATE_VALUE
					? templates.find((t) => t.id === selectedTemplateId)
					: undefined;

			if (mode === "template" && !selectedTemplate) {
				setSendError("Select a template before sending.");
				return;
			}

			setIsSending(true);
			setSendError(null);

			try {
				const response = await fetch(
					`/api/inbox/conversations/${cid}/messages`,
					{
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({
							body: trimmedDraft,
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

				setDraft("");
				setSelectedTemplateId(NO_TEMPLATE_VALUE);
			} catch (error) {
				setSendError(
					error instanceof Error ? error.message : "Failed to send message",
				);
			} finally {
				setIsSending(false);
			}
		},
		[draft, isSending, selectedId, selectedTemplateId, templates],
	);

	// Slide direction for CSS transition classes
	const _paneOrder: Pane[] = ["list", "detail", "contact"];
	const _slideDirection =
		activePane === "list"
			? "slide-left"
			: activePane === "contact"
				? "slide-right"
				: "slide-center";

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
					unreadOnly={unreadOnly}
					onUnreadToggle={setUnreadOnly}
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
						conversation={selectedConversation}
						draft={draft}
						onDraftChange={setDraft}
						onSend={sendDraft}
						onBack={handleBack}
						onOpenContact={handleOpenContact}
						isSending={isSending}
						sendError={sendError}
						selectedTemplateId={selectedTemplateId}
						onTemplateChange={setSelectedTemplateId}
						templates={templates}
					/>
				) : (
					<EmptyState
						icon={InboxIcon}
						title="Select a conversation"
						description="Choose a conversation from the list to view messages."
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
						onBack={handleBack}
					/>
				) : null}
			</div>
		</div>
	);
};
