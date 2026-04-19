"use client";

import { Button } from "@repo/design-system/components/ui/button";
import {
	Card,
	CardContent,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@repo/design-system/components/ui/collapsible";
import { Input } from "@repo/design-system/components/ui/input";
import { ScrollArea } from "@repo/design-system/components/ui/scroll-area";
import { cn } from "@repo/design-system/lib/utils";
import {
	ChevronDownIcon,
	EraserIcon,
	SendIcon,
	StopCircleIcon,
} from "lucide-react";
import { useCallback, useRef, useState } from "react";

type ChatMessage = {
	role: "user" | "assistant";
	content: string;
};

type AgentTestChatProps = {
	agentId: string;
	agentName: string;
	systemPrompt: string;
	onClose?: () => void;
};

export const AgentTestChat = ({
	agentId,
	agentName,
	systemPrompt,
	onClose,
}: AgentTestChatProps) => {
	const [messages, setMessages] = useState<ChatMessage[]>([]);
	const [input, setInput] = useState("");
	const [isLoading, setIsLoading] = useState(false);
	const [isPromptOpen, setIsPromptOpen] = useState(false);
	const abortRef = useRef<AbortController | null>(null);
	const scrollRef = useRef<HTMLDivElement>(null);

	const scrollToBottom = useCallback(() => {
		requestAnimationFrame(() => {
			if (scrollRef.current) {
				scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
			}
		});
	}, []);

	const handleSend = useCallback(async () => {
		const text = input.trim();
		if (!text || isLoading) return;

		const userMessage: ChatMessage = { role: "user", content: text };
		const newMessages = [...messages, userMessage];
		setMessages(newMessages);
		setInput("");
		setIsLoading(true);
		scrollToBottom();

		const controller = new AbortController();
		abortRef.current = controller;

		try {
			const res = await fetch(`/api/agents/${agentId}/chat`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ messages: newMessages }),
				signal: controller.signal,
			});

			if (!res.ok) {
				const body = await res.json().catch(() => null);
				const errMsg =
					(body as { error?: string } | null)?.error ??
					"request_failed";
				setMessages((prev) => [
					...prev,
					{
						role: "assistant",
						content: `⚠️ Error: ${errMsg}`,
					},
				]);
				setIsLoading(false);
				scrollToBottom();
				return;
			}

			// Read the streaming text response
			const reader = res.body?.getReader();
			if (!reader) {
				setIsLoading(false);
				return;
			}

			const decoder = new TextDecoder();
			let assistantContent = "";

			setMessages((prev) => [
				...prev,
				{ role: "assistant", content: "" },
			]);

			while (true) {
				const { done, value } = await reader.read();
				if (done) break;

				assistantContent += decoder.decode(value, { stream: true });
				setMessages((prev) => {
					const updated = [...prev];
					updated[updated.length - 1] = {
						role: "assistant",
						content: assistantContent,
					};
					return updated;
				});
				scrollToBottom();
			}
		} catch (err) {
			if (err instanceof DOMException && err.name === "AbortError") {
				// User cancelled — that's fine
			} else {
				console.error("[agent-test-chat] Error:", err);
			}
		} finally {
			setIsLoading(false);
			abortRef.current = null;
		}
	}, [input, isLoading, messages, agentId, scrollToBottom]);

	const handleStop = useCallback(() => {
		abortRef.current?.abort();
	}, []);

	const handleClear = useCallback(() => {
		setMessages([]);
		setInput("");
	}, []);

	const handleKeyDown = useCallback(
		(e: React.KeyboardEvent<HTMLInputElement>) => {
			if (e.key === "Enter" && !e.shiftKey) {
				e.preventDefault();
				void handleSend();
			}
		},
		[handleSend],
	);

	return (
		<Card className="border-border/70 flex h-full flex-col">
			<CardHeader className="pb-3">
				<div className="flex items-center justify-between">
					<CardTitle className="text-base">
						Test: {agentName}
					</CardTitle>
					{onClose && (
						<Button
							variant="ghost"
							size="sm"
							onClick={onClose}
							className="text-muted-foreground h-7 px-2 text-xs"
						>
							Close
						</Button>
					)}
				</div>
			</CardHeader>

			<CardContent className="flex flex-1 flex-col gap-3 overflow-hidden pt-0">
				{/* Collapsible system prompt */}
				<Collapsible open={isPromptOpen} onOpenChange={setIsPromptOpen}>
					<CollapsibleTrigger className="flex w-full items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors">
						<ChevronDownIcon
							className={cn(
								"size-3.5 transition-transform",
								isPromptOpen && "rotate-180",
							)}
						/>
						System Prompt
					</CollapsibleTrigger>
					<CollapsibleContent className="mt-2">
						<div className="bg-muted/50 rounded-md border border-border/50 p-3">
							<pre className="text-foreground/70 max-h-40 overflow-auto whitespace-pre-wrap font-mono text-xs">
								{systemPrompt || (
									<span className="italic">
										No system prompt configured
									</span>
								)}
							</pre>
						</div>
					</CollapsibleContent>
				</Collapsible>

				{/* Messages */}
				<ScrollArea className="flex-1">
					<div ref={scrollRef} className="space-y-3 pr-3">
						{messages.length === 0 && (
							<div className="flex flex-col items-center justify-center py-8 text-center text-muted-foreground">
								<p className="text-sm font-medium">
									No messages yet
								</p>
								<p className="text-xs">
									Send a message to test this agent
								</p>
							</div>
						)}
						{messages.map((msg, i) => (
							<div
								key={i}
								className={cn(
									"flex",
									msg.role === "user"
										? "justify-end"
										: "justify-start",
								)}
							>
								<div
									className={cn(
										"max-w-[85%] rounded-lg px-3 py-2 text-sm",
										msg.role === "user"
											? "bg-emerald-600/90 text-white"
											: "bg-muted border border-border/50 text-foreground",
									)}
								>
									<div className="whitespace-pre-wrap break-words">
										{msg.content || (
											<span className="inline-block h-4 w-12 animate-pulse rounded bg-foreground/20" />
										)}
									</div>
								</div>
							</div>
						))}
					</div>
				</ScrollArea>

				{/* Input area */}
				<div className="flex items-center gap-2 pt-1">
					<Input
						value={input}
						onChange={(e) => setInput(e.target.value)}
						onKeyDown={handleKeyDown}
						placeholder="Type a message…"
						disabled={isLoading}
						className="h-9 text-sm"
					/>
					{isLoading ? (
						<Button
							size="sm"
							variant="outline"
							onClick={handleStop}
							className="h-9 shrink-0"
						>
							<StopCircleIcon className="size-4" />
						</Button>
					) : (
						<Button
							size="sm"
							onClick={handleSend}
							disabled={!input.trim()}
							className="bg-emerald-600 hover:bg-emerald-700 h-9 shrink-0 text-white"
						>
							<SendIcon className="size-4" />
						</Button>
					)}
					<Button
						size="sm"
						variant="ghost"
						onClick={handleClear}
						disabled={messages.length === 0}
						className="text-muted-foreground h-9 shrink-0"
						title="Clear conversation"
					>
						<EraserIcon className="size-4" />
					</Button>
				</div>
			</CardContent>
		</Card>
	);
};
