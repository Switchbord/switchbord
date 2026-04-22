"use client";

/**
 * ThinkingBlock — renders an assistant reasoning UIMessage part.
 * Auto-expands while streaming, auto-collapses when done. Click header to toggle.
 * Redacted/encrypted blocks show a lock icon instead of raw payload.
 */
import { cn } from "@repo/design-system/lib/utils";
import { ChevronDown, ChevronRight, Lock } from "lucide-react";
import { useEffect, useState } from "react";

interface ThinkingBlockProps {
	text: string;
	state?: "streaming" | "done";
}

function isRedacted(text: string | undefined): boolean {
	if (!text) return true;
	const trimmed = text.trim();
	if (trimmed === "" || trimmed === "[REDACTED]") return true;
	return false;
}

export function ThinkingBlock({ text, state }: ThinkingBlockProps) {
	const streaming = state === "streaming";
	const [expanded, setExpanded] = useState(streaming);
	const [userToggled, setUserToggled] = useState(false);

	// Auto-collapse once streaming finishes (unless user manually toggled).
	useEffect(() => {
		if (userToggled) return;
		if (streaming) {
			setExpanded(true);
		} else {
			setExpanded(false);
		}
	}, [streaming, userToggled]);

	const redacted = isRedacted(text);

	return (
		<div className="mb-2 rounded-md border border-border/60 bg-muted/30">
			<button
				type="button"
				onClick={() => {
					setUserToggled(true);
					setExpanded((e) => !e);
				}}
				className={cn(
					"flex w-full items-center gap-1.5 px-2 py-1 text-left text-xs",
					"text-muted-foreground hover:bg-muted/60 transition-colors",
					"rounded-md",
				)}
				aria-expanded={expanded}
			>
				{expanded ? (
					<ChevronDown className="size-3 shrink-0" />
				) : (
					<ChevronRight className="size-3 shrink-0" />
				)}
				{redacted ? <Lock className="size-3 shrink-0" /> : null}
				<span className={cn("truncate", streaming && "animate-pulse")}>
					{streaming
						? "Thinking…"
						: redacted
							? "Hidden reasoning (provider policy)"
							: "Thought"}
				</span>
			</button>
			{expanded && !redacted ? (
				<pre className="font-mono whitespace-pre-wrap break-words px-2 pb-2 pt-0 text-[11px] text-muted-foreground max-h-64 overflow-y-auto">
					{text}
				</pre>
			) : null}
			{expanded && redacted ? (
				<p className="px-2 pb-2 pt-0 text-[11px] text-muted-foreground italic">
					The model performed private reasoning that its provider does not
					return in plaintext.
				</p>
			) : null}
		</div>
	);
}
