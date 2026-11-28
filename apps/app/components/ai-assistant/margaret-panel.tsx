"use client";

import { useChat } from "@ai-sdk/react";
import type { PageContext } from "@repo/ai";
import { supportsReasoning } from "@repo/ai/src/providers";
import type { ThinkingLevel } from "@repo/ai/src/reasoning";
import { Button } from "@repo/design-system/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@repo/design-system/components/ui/dropdown-menu";
import { ScrollArea } from "@repo/design-system/components/ui/scroll-area";
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
} from "@repo/design-system/components/ui/sheet";
import { Skeleton } from "@repo/design-system/components/ui/skeleton";
import { Textarea } from "@repo/design-system/components/ui/textarea";
import {
	DefaultChatTransport,
	lastAssistantMessageIsCompleteWithApprovalResponses,
	type UIMessage,
} from "ai";
import {
	Bot,
	ChevronDown,
	MessageSquare,
	Plus,
	Search,
	Send,
	Sparkles,
	Square,
	Zap,
} from "lucide-react";
import {
	type FormEvent,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import { toast } from "sonner";
import { ModelCombobox } from "@/components/model-combobox";
import { useMargaretContext } from "@/hooks/use-margaret-context";
import { ArtefactApprovalFooter } from "./artefact-approval-footer";
import { renderArtefact } from "./artefact-renderers";
import {
	type SlashCommand,
	SlashCommandsPopover,
	useSlashCommandsKeyboard,
} from "./slash-commands";
import { ThinkingBlock } from "./thinking-block";
import { ThinkingLevelDropdown } from "./thinking-level-dropdown";

const DEFAULT_MODEL = "openrouter/anthropic/claude-sonnet-4.5";
const MODEL_STORAGE_KEY = "margaret:model-ref";
const THINKING_STORAGE_KEY = "margaret:thinking-level";
const DEFAULT_THINKING: ThinkingLevel = "auto";

interface MargaretPanelProps {
	isOpen: boolean;
	onClose: () => void;
}

interface Thread {
	id: string;
	title: string | null;
	context_type: string | null;
	context_id: string | null;
	message_count: number;
	created_at: string;
	updated_at: string;
}

interface ThreadMessage {
	id: string;
	role: "user" | "assistant" | "tool";
	content: string;
	tool_name: string | null;
	tool_call_id: string | null;
	created_at: string;
}

const SUGGESTIONS = [
	{ icon: MessageSquare, text: "Summarize recent conversations" },
	{ icon: Search, text: "Find a contact by phone number" },
	{ icon: Zap, text: "Draft a reply for the current conversation" },
	{ icon: Bot, text: "Show workspace usage stats" },
];

function truncateTitle(title: string, maxLen = 50): string {
	if (title.length <= maxLen) return title;
	return `${title.slice(0, maxLen - 3)}...`;
}

function generateTitle(firstMessage: string): string {
	const clean = firstMessage.replace(/\s+/g, " ").trim();
	return truncateTitle(clean, 50);
}

/**
 * BORD-326: Human-readable label for the current `PageContext`, used in
 * the panel header as a "Viewing: …" hint.
 */
function describePageContext(ctx: PageContext): string {
	switch (ctx.kind) {
		case "inbox":
			return ctx.selectedConversationId
				? `Inbox · conversation ${ctx.selectedConversationId.slice(0, 8)}…`
				: "Inbox";
		case "conversation": {
			const who = ctx.contact.name ?? ctx.contact.phone;
			return `Conversation with ${who}`;
		}
		case "template-editor":
			return ctx.templateId
				? `Template editor · ${ctx.draft.name ?? ctx.templateId}`
				: "Template editor · new";
		case "journey-editor":
			return ctx.journeyId
				? `Journey editor (${ctx.status})`
				: "Journey editor · new";
		case "campaign-composer":
			return ctx.campaignId
				? `Campaign composer · ${ctx.draft.name ?? ctx.campaignId}`
				: "Campaign composer · new";
		case "contacts":
			return ctx.selectedContactId
				? `Contacts · ${ctx.selectedContactId.slice(0, 8)}…`
				: "Contacts";
		case "settings":
			return `Settings · ${ctx.tab}`;
		case "setup":
			return "Setup";
		case "dashboard":
			return "Home";
		case "other":
			return ctx.pathname;
		default: {
			const _exhaustive: never = ctx;
			return _exhaustive;
		}
	}
}

export function MargaretPanel({ isOpen, onClose }: MargaretPanelProps) {
	// BORD-326: the page context published via `usePublishMargaretContext`.
	// Read here, not in MargaretProvider, so a publish re-renders this panel
	// and not the OperatorSidebar.
	const pageContext = useMargaretContext();
	const [threads, setThreads] = useState<Thread[]>([]);
	const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
	const [initialMessages, setInitialMessages] = useState<UIMessage[]>([]);
	const [pendingSaveMessages, setPendingSaveMessages] = useState<
		{ role: "user" | "assistant"; content: string }[]
	>([]);
	const [selectedModel, setSelectedModel] = useState<string>(DEFAULT_MODEL);
	const [thinkingLevel, setThinkingLevel] =
		useState<ThinkingLevel>(DEFAULT_THINKING);
	// chatKey is bumped to force useChat to re-initialise (clearing messages)
	// without a full page reload when the user starts a new chat.
	const [chatKey, setChatKey] = useState(0);

	const modelSupportsReasoning = supportsReasoning(selectedModel);

	// Hydrate selected model + thinking level from localStorage on mount
	useEffect(() => {
		try {
			const storedModel = window.localStorage.getItem(MODEL_STORAGE_KEY);
			if (storedModel) setSelectedModel(storedModel);
			const storedThinking = window.localStorage.getItem(THINKING_STORAGE_KEY);
			if (
				storedThinking === "auto" ||
				storedThinking === "off" ||
				storedThinking === "fast" ||
				storedThinking === "balanced" ||
				storedThinking === "deep"
			) {
				setThinkingLevel(storedThinking);
			}
		} catch {
			// ignore
		}
	}, []);

	// Persist selected model to localStorage whenever it changes
	useEffect(() => {
		try {
			window.localStorage.setItem(MODEL_STORAGE_KEY, selectedModel);
		} catch {
			// ignore
		}
	}, [selectedModel]);

	// Persist thinking level to localStorage whenever it changes
	useEffect(() => {
		try {
			window.localStorage.setItem(THINKING_STORAGE_KEY, thinkingLevel);
		} catch {
			// ignore
		}
	}, [thinkingLevel]);

	// Reset thinking level to 'auto' when the user switches to a model that
	// does not support extended reasoning. Show a subtle toast on transition.
	useEffect(() => {
		if (!modelSupportsReasoning && thinkingLevel !== "auto") {
			setThinkingLevel("auto");
			toast("Thinking disabled for this model.", { duration: 2500 });
		}
	}, [modelSupportsReasoning, thinkingLevel]);

	const { messages, sendMessage, status, stop, addToolApprovalResponse } =
		useChat({
			id: `margaret-${chatKey}`,
			messages: initialMessages,
			// BORD-327: Automatically resume the agent loop after the user
			// responds to tool-approval cards, so the approved tools execute
			// without the user having to send another message.
			sendAutomaticallyWhen:
				lastAssistantMessageIsCompleteWithApprovalResponses,
			transport: new DefaultChatTransport({
				api: "/api/ai-assistant",
				body: () => ({
					context: pageContext,
					threadId: activeThreadId,
					modelRef: selectedModel,
					thinkingLevel: modelSupportsReasoning ? thinkingLevel : "auto",
				}),
			}),
		});

	const [input, setInput] = useState("");
	// BORD-328: Slash-command popover state. Visibility is derived from
	// `input` inside the hook; we only own the active-row index here.
	const [slashActiveIndex, setSlashActiveIndex] = useState(0);
	const textareaRef = useRef<HTMLTextAreaElement>(null);
	const scrollRef = useRef<HTMLDivElement>(null);
	const msgCount = messages.length;

	// Load threads when panel opens
	useEffect(() => {
		if (isOpen) {
			loadThreads();
		}
	}, [isOpen]);

	// Auto-scroll on new messages
	useEffect(() => {
		if (scrollRef.current) {
			scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
		}
	}, [msgCount]);

	// Save messages after streaming completes
	useEffect(() => {
		if (
			status === "ready" &&
			activeThreadId &&
			pendingSaveMessages.length > 0
		) {
			saveMessagesToThread(activeThreadId, pendingSaveMessages);
			setPendingSaveMessages([]);
		}
	}, [status, activeThreadId, pendingSaveMessages, saveMessagesToThread]);

	async function loadThreads() {
		try {
			const res = await fetch("/api/ai-assistant/threads");
			if (!res.ok) return;
			const data = await res.json();
			const threadList: Thread[] = data.threads ?? [];
			setThreads(threadList);

			// Load most recent thread if none active
			if (!activeThreadId && threadList.length > 0) {
				await loadThreadMessages(threadList[0].id);
			}
		} catch (err) {
			console.error("[margaret] Failed to load threads:", err);
		}
	}

	async function loadThreadMessages(threadId: string) {
		try {
			const res = await fetch(`/api/ai-assistant/threads/${threadId}/messages`);
			if (!res.ok) return;
			const data = await res.json();
			const msgs: ThreadMessage[] = data.messages ?? [];

			// Convert to initialMessages format for useChat.
			// Allow role='tool' through so replay includes tool-call turns.
			// Tool messages are rendered as a muted collapsed line for now
			// (proper tool-part replay is tracked in Ship 3).
			const converted = msgs
				.filter(
					(m) =>
						m.role === "user" || m.role === "assistant" || m.role === "tool",
				)
				.map((m) => {
					if (m.role === "tool") {
						const label = m.tool_name
							? `(tool: ${m.tool_name})`
							: "(tool call)";
						return {
							id: m.id,
							role: "assistant" as const,
							parts: [
								{
									type: "text" as const,
									text: `${label} ${m.content}`.trim(),
								},
							],
						};
					}
					return {
						id: m.id,
						role: m.role as "user" | "assistant",
						parts: [{ type: "text" as const, text: m.content }],
					};
				});

			setInitialMessages(converted);
			setActiveThreadId(threadId);
		} catch (err) {
			console.error("[margaret] Failed to load messages:", err);
		}
	}

	async function createNewThread(
		firstMessage?: string,
	): Promise<string | null> {
		try {
			const title = firstMessage ? generateTitle(firstMessage) : null;
			const res = await fetch("/api/ai-assistant/threads", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ title }),
			});
			if (!res.ok) return null;
			const data = await res.json();
			const newThread: Thread = data.thread;
			setThreads((prev) => [newThread, ...prev]);
			setActiveThreadId(newThread.id);
			setInitialMessages([]);
			return newThread.id;
		} catch (err) {
			console.error("[margaret] Failed to create thread:", err);
			return null;
		}
	}

	async function saveMessagesToThread(
		threadId: string,
		msgs: { role: "user" | "assistant"; content: string }[],
	) {
		try {
			await fetch(`/api/ai-assistant/threads/${threadId}/messages`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ messages: msgs }),
			});
		} catch (err) {
			console.error("[margaret] Failed to save messages:", err);
		}
	}

	const handleNewChat = useCallback(async () => {
		setActiveThreadId(null);
		setInitialMessages([]);
		setPendingSaveMessages([]);
		// Force useChat to re-initialise with empty messages by bumping the
		// chat key. The `id` on useChat changes, which remounts the chat
		// state internally without a full page reload.
		setChatKey((k) => k + 1);
	}, []);

	const handleSubmit = useCallback(
		async (e: FormEvent) => {
			e.preventDefault();
			if (!input.trim() || status === "streaming" || status === "submitted")
				return;

			const userContent = input.trim();

			// Create thread on first message if needed
			let threadId = activeThreadId;
			if (!threadId) {
				threadId = await createNewThread(userContent);
			}

			// Queue message for saving after round-trip
			if (threadId) {
				setPendingSaveMessages((prev) => [
					...prev,
					{ role: "user", content: userContent },
				]);
			}

			sendMessage({ text: userContent });
			setInput("");
		},
		[input, status, sendMessage, activeThreadId, createNewThread],
	);

	// BORD-328: Slash-command pick handler. Either inserts a prompt stub
	// into the composer or triggers a side effect (new chat).
	const handleSlashPick = useCallback(
		(cmd: SlashCommand) => {
			if (cmd.action.kind === "new-chat") {
				setInput("");
				setSlashActiveIndex(0);
				void handleNewChat();
				return;
			}
			setInput(cmd.action.text);
			setSlashActiveIndex(0);
			// Defer focus so the controlled input value is in place before we
			// move the caret.
			requestAnimationFrame(() => {
				const ta = textareaRef.current;
				if (!ta) return;
				ta.focus();
				if (cmd.action.kind === "insert" && cmd.action.placeCursorAtEnd) {
					const end = cmd.action.text.length;
					ta.setSelectionRange(end, end);
				}
			});
		},
		[handleNewChat],
	);

	const slashKeyboard = useSlashCommandsKeyboard({
		input,
		activeIndex: slashActiveIndex,
		setActiveIndex: setSlashActiveIndex,
		onPick: handleSlashPick,
		onDismiss: () => setInput(""),
	});

	const handleKeyDown = useCallback(
		(e: React.KeyboardEvent) => {
			// BORD-328: Slash commands intercept arrow keys / Enter / Esc
			// while the popover is open. Returned `true` means "handled".
			if (slashKeyboard.onKeyDown(e)) return;
			if (e.key === "Enter" && !e.shiftKey) {
				e.preventDefault();
				handleSubmit(e);
			}
		},
		[handleSubmit, slashKeyboard],
	);

	const handleSuggestionClick = useCallback(
		async (text: string) => {
			if (status === "streaming" || status === "submitted") return;

			const userContent = text;

			// Create thread on first message if needed
			let threadId = activeThreadId;
			if (!threadId) {
				threadId = await createNewThread(userContent);
			}

			// Queue message for saving after round-trip
			if (threadId) {
				setPendingSaveMessages((prev) => [
					...prev,
					{ role: "user", content: userContent },
				]);
			}

			sendMessage({ text: userContent });
		},
		[status, sendMessage, activeThreadId, createNewThread],
	);

	const handleApprove = useCallback(
		(approvalId: string) => {
			addToolApprovalResponse({ id: approvalId, approved: true });
		},
		[addToolApprovalResponse],
	);

	const handleReject = useCallback(
		(approvalId: string) => {
			addToolApprovalResponse({ id: approvalId, approved: false });
		},
		[addToolApprovalResponse],
	);

	const isStreaming = status === "streaming" || status === "submitted";

	const activeThread = threads.find((t) => t.id === activeThreadId);

	return (
		<Sheet open={isOpen} onOpenChange={(open) => !open && onClose()}>
			<SheetContent
				side="right"
				className="w-[512px] max-w-[90vw] sm:max-w-[512px] flex flex-col p-0"
			>
				<SheetHeader className="border-b px-4 py-3">
					<div className="flex items-center gap-2">
						<div className="flex size-7 items-center justify-center rounded-lg bg-emerald-100 dark:bg-emerald-950/30">
							<Sparkles className="size-4 text-emerald-600 dark:text-emerald-400" />
						</div>
						<SheetTitle className="text-sm">Margaret</SheetTitle>
						<SheetDescription className="sr-only">
							Margaret is your AI assistant for managing workspace
							conversations, contacts, templates, and journeys.
						</SheetDescription>

						{/* Thread dropdown */}
						{threads.length > 0 && (
							<DropdownMenu>
								<DropdownMenuTrigger asChild>
									<Button
										variant="ghost"
										size="sm"
										className="h-6 px-2 text-xs gap-1 ml-auto max-w-[180px]"
									>
										<span className="truncate">
											{activeThread?.title ?? "Select thread"}
										</span>
										<ChevronDown className="size-3 shrink-0" />
									</Button>
								</DropdownMenuTrigger>
								<DropdownMenuContent align="end" className="w-[200px]">
									{threads.map((thread) => (
										<DropdownMenuItem
											key={thread.id}
											onClick={() => loadThreadMessages(thread.id)}
											className={thread.id === activeThreadId ? "bg-muted" : ""}
										>
											<span className="truncate">
												{thread.title ?? "Untitled thread"}
											</span>
										</DropdownMenuItem>
									))}
								</DropdownMenuContent>
							</DropdownMenu>
						)}

						{/* New chat button */}
						<Button
							variant="ghost"
							size="icon"
							className="size-6"
							onClick={handleNewChat}
							title="New chat"
						>
							<Plus className="size-3.5" />
						</Button>
					</div>
					<div className="mt-2 flex items-center gap-2">
						<div className="min-w-0 flex-1">
							<ModelCombobox
								value={selectedModel}
								onChange={setSelectedModel}
								disabled={isStreaming}
							/>
						</div>
						<ThinkingLevelDropdown
							value={thinkingLevel}
							onChange={setThinkingLevel}
							disabled={isStreaming}
							supported={modelSupportsReasoning}
						/>
					</div>
					{pageContext ? (
						<p className="text-xs text-muted-foreground mt-1">
							Viewing: {describePageContext(pageContext)}
						</p>
					) : null}
				</SheetHeader>

				<ScrollArea ref={scrollRef} className="flex-1 px-4 py-3">
					{messages.length === 0 ? (
						<div className="flex flex-col items-center justify-center gap-6 py-12 text-center">
							<div className="rounded-full bg-emerald-50 p-4 dark:bg-emerald-950/30">
								<Sparkles className="size-8 text-emerald-600 dark:text-emerald-400" />
							</div>
							<div className="space-y-1">
								<h3 className="text-sm font-semibold">
									Hey — I&apos;m Margaret.
								</h3>
								<p className="text-xs text-muted-foreground max-w-[260px]">
									I know every corner of this workspace. Ask me anything about
									your conversations, contacts, or just say &quot;help&quot; to
									get started.
								</p>
							</div>
							<div className="grid grid-cols-1 gap-2 w-full max-w-[280px]">
								{SUGGESTIONS.map((s) => (
									<button
										type="button"
										key={s.text}
										className="flex items-center gap-2 rounded-lg border border-border/70 px-3 py-2 text-xs text-left hover:bg-muted transition-colors"
										onClick={() => handleSuggestionClick(s.text)}
									>
										<s.icon className="size-3.5 text-muted-foreground" />
										{s.text}
									</button>
								))}
							</div>
						</div>
					) : (
						<div className="flex flex-col gap-3">
							{messages.map((message) => (
								<div
									key={message.id}
									className={`flex flex-col gap-px w-full ${
										message.role === "user" ? "items-end" : "items-start"
									}`}
								>
									<div
										className={`max-w-[85%] rounded-lg border px-3 py-2 text-sm ${
											message.role === "user"
												? "bg-emerald-600 text-white border-emerald-600 font-medium"
												: "bg-background"
										}`}
									>
										{message.parts.map((part, i) => {
											if (part.type === "text") {
												return (
													<p
														// biome-ignore lint/suspicious/noArrayIndexKey: AI SDK message parts lack stable IDs
														key={`${message.id}-${i}`}
														className="whitespace-pre-wrap"
													>
														{part.text}
													</p>
												);
											}

											if (part.type === "reasoning") {
												const rp = part as unknown as {
													text?: string;
													state?: "streaming" | "done";
												};
												return (
													<ThinkingBlock
														// biome-ignore lint/suspicious/noArrayIndexKey: AI SDK message parts lack stable IDs
														key={`${message.id}-reasoning-${i}`}
														text={rp.text ?? ""}
														state={rp.state}
													/>
												);
											}

											if (part.type.startsWith("tool-") && "state" in part) {
												const p = part as Record<string, unknown>;
												const st = p.state as string;
												const toolKey = `${message.id}-tool-${i}`;
												const toolName = part.type.replace("tool-", "");

												if (
													st === "input-streaming" ||
													st === "input-available"
												) {
													return (
														<p
															key={toolKey}
															className="text-xs text-muted-foreground flex items-center gap-1"
														>
															<Skeleton className="size-3 rounded-full bg-emerald-400 dark:bg-emerald-500" />
															{toolName}…
														</p>
													);
												}

												if (st === "approval-requested" && "approval" in p) {
													const approval = p.approval as { id: string };
													const input = (p.input ?? {}) as Record<
														string,
														unknown
													>;
													return (
														<div key={toolKey} className="w-full">
															{renderArtefact({
																toolName,
																input,
																footer: (
																	<ArtefactApprovalFooter
																		approvalId={approval.id}
																		onApprove={handleApprove}
																		onReject={handleReject}
																	/>
																),
															})}
														</div>
													);
												}

												if (st === "output-denied") {
													return (
														<p
															key={toolKey}
															className="text-xs text-amber-600 dark:text-amber-400"
														>
															⊘ {toolName} — rejected
														</p>
													);
												}

												if (
													st === "output-available" &&
													p.output !== undefined
												) {
													return (
														<div
															key={toolKey}
															className="rounded-md border bg-muted/30 p-2 text-xs"
														>
															<p className="font-medium text-muted-foreground mb-1">
																✓ {toolName}
															</p>
															<pre className="whitespace-pre-wrap text-[11px] max-h-32 overflow-y-auto">
																{typeof p.output === "string"
																	? (p.output as string)
																	: JSON.stringify(p.output, null, 2)}
															</pre>
														</div>
													);
												}

												if (st === "output-error" && p.errorText) {
													return (
														<p
															key={toolKey}
															className="text-xs text-destructive"
														>
															Error: {String(p.errorText)}
														</p>
													);
												}
											}

											return null;
										})}
									</div>
								</div>
							))}
							{isStreaming &&
								messages[messages.length - 1]?.role === "user" && (
									<div className="flex items-start">
										<div className="rounded-lg border bg-background px-3 py-2">
											<div className="flex items-center gap-1.5">
												<Skeleton className="size-2 rounded-full bg-emerald-400 dark:bg-emerald-500" />
												<span className="text-xs text-muted-foreground">
													Margaret is thinking…
												</span>
											</div>
										</div>
									</div>
								)}
						</div>
					)}
				</ScrollArea>

				<div className="border-t p-3">
					<form onSubmit={handleSubmit} className="relative flex gap-2">
						{/* BORD-328: Slash-command popover sits above the composer. */}
						<SlashCommandsPopover
							input={input}
							activeIndex={slashActiveIndex}
							onActiveIndexChange={setSlashActiveIndex}
							onPick={handleSlashPick}
						/>
						<Textarea
							ref={textareaRef}
							value={input}
							onChange={(e) => setInput(e.target.value)}
							onKeyDown={handleKeyDown}
							placeholder="Ask Margaret anything… (type / for commands)"
							rows={2}
							className="resize-none text-sm"
							disabled={isStreaming}
						/>
						<div className="flex flex-col gap-1">
							{isStreaming ? (
								<Button
									size="icon"
									variant="ghost"
									type="button"
									onClick={stop}
									className="size-8"
								>
									<Square className="size-3" />
								</Button>
							) : (
								<Button
									size="icon"
									type="submit"
									disabled={!input.trim()}
									className="size-8"
								>
									<Send className="size-3" />
								</Button>
							)}
						</div>
					</form>
					<p className="mt-1.5 text-[10px] text-muted-foreground text-center">
						Shift+Enter for new line · Enter to send
					</p>
				</div>
			</SheetContent>
		</Sheet>
	);
}
