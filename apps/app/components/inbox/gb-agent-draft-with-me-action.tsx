"use client";
import { Button } from "@repo/design-system/components/ui/button";
import type { Message } from "@repo/domain";
import { ChevronDownIcon, ChevronRightIcon, SparklesIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useState } from "react";
import { useGbAgentDraftStream } from "@/hooks/use-gb-agent-draft-stream";
import { getLatestInboundMessageId } from "./gb-agent-draft-run-action";

// FLAG-GATED-OFF "Draft with me" trigger. Mirrors GbAgentDraftRunAction's
// access pattern (checks /api/inbox/gb-agent/access modes.draft_with_me.allowed
// and hides itself when not allowed). On click it starts the streaming hook,
// shows a collapsed-by-default reasoning/trace surface, and the FINAL draft is
// inserted into the composer by the hook (never here, never auto-sent).
export const GbAgentDraftWithMeAction = ({
	conversationId,
	messages,
}: {
	readonly conversationId: string;
	readonly messages: readonly Message[];
}) => {
	const t = useTranslations("inbox.workspace.drafts");
	const [accessAllowed, setAccessAllowed] = useState<boolean | null>(null);
	const [traceExpanded, setTraceExpanded] = useState(false);
	const { status, traceEvents, handoffReason, start, cancel } =
		useGbAgentDraftStream({ conversationId });

	const latestInboundMessageId = useMemo(
		() => getLatestInboundMessageId(messages),
		[messages],
	);

	useEffect(() => {
		let cancelled = false;
		setAccessAllowed(null);
		void fetch("/api/inbox/gb-agent/access")
			.then(async (response) => {
				if (!response.ok) return false;
				const body = (await response.json().catch(() => ({}))) as {
					readonly modes?: {
						readonly draft_with_me?: { readonly allowed?: boolean };
					};
				};
				return body.modes?.draft_with_me?.allowed === true;
			})
			.then((allowed) => {
				if (!cancelled) setAccessAllowed(allowed);
			})
			.catch(() => {
				if (!cancelled) setAccessAllowed(false);
			});
		return () => {
			cancelled = true;
		};
	}, []);

	// Switching conversations resets the local trace disclosure.
	useEffect(() => {
		setTraceExpanded(false);
	}, [conversationId]);

	if (accessAllowed !== true) return null;

	const streaming = status === "streaming";
	const handedOff = status === "final" && Boolean(handoffReason);
	const ready = status === "final" && !handoffReason;
	const failed = status === "error";
	const disabled = streaming || !latestInboundMessageId;

	const label = !latestInboundMessageId
		? t("gbAgentDraftNoInbound")
		: streaming
			? t("gbAgentDraftWithMeStreaming")
			: t("gbAgentDraftWithMeAction");

	const handleClick = () => {
		if (streaming) {
			cancel();
			return;
		}
		if (!latestInboundMessageId || disabled) return;
		setTraceExpanded(false);
		void start({ inboundMessageId: latestInboundMessageId });
	};

	return (
		<div className="flex flex-col gap-1.5">
			<div className="flex items-center gap-2">
				<Button
					aria-label={label}
					className="gap-1.5 border-violet-500/30 bg-violet-600 text-white hover:bg-violet-700 disabled:bg-violet-600 disabled:text-white dark:border-violet-400/40"
					disabled={disabled}
					onClick={handleClick}
					size="sm"
					type="button"
				>
					<SparklesIcon className="size-3.5" />
					{label}
				</Button>
				{streaming ? (
					<span className="text-xs text-muted-foreground">
						{t("gbAgentDraftWithMeStreaming")}
					</span>
				) : null}
				{ready ? (
					<span className="text-xs text-emerald-600 dark:text-emerald-400">
						{t("gbAgentDraftWithMeReady")}
					</span>
				) : null}
				{handedOff ? (
					<span className="text-xs text-amber-600 dark:text-amber-400">
						{t("gbAgentDraftWithMeHandoff")}
					</span>
				) : null}
				{failed ? (
					<span className="text-xs text-destructive">
						{t("gbAgentDraftWithMeFailed")}
					</span>
				) : null}
			</div>
			{traceEvents.length > 0 ? (
				<div className="text-xs">
					<button
						aria-expanded={traceExpanded}
						className="flex items-center gap-1 text-muted-foreground hover:text-foreground"
						onClick={() => setTraceExpanded((prev) => !prev)}
						type="button"
					>
						{traceExpanded ? (
							<ChevronDownIcon className="size-3" />
						) : (
							<ChevronRightIcon className="size-3" />
						)}
						{t("gbAgentDraftWithMeReasoning")}
					</button>
					{traceExpanded ? (
						<ul className="mt-1 space-y-0.5 pl-4 text-muted-foreground">
							{traceEvents.map((event, index) => (
								<li
									className={
										event.status === "warn"
											? "text-amber-600 dark:text-amber-400"
											: undefined
									}
									// biome-ignore lint/suspicious/noArrayIndexKey: trace events are append-only and never reordered, so the index is a stable key.
									key={`${event.label}-${index}`}
								>
									{event.label}
								</li>
							))}
						</ul>
					) : null}
				</div>
			) : null}
		</div>
	);
};
