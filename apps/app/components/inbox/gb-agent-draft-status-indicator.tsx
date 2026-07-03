"use client";

import { BotMessageSquareIcon } from "lucide-react";
import { useGbAgentDraftRunsStore } from "@/stores/gb-agent-draft-runs-store";

// ─────────────────────────────────────────────────────────────────────────────
// GbAgentDraftStatusIndicator
//
// A per-conversation GB-Agent "Draft with me" generation status badge, rendered
// as a lucide BotMessageSquare icon tinted by the run outcome — mirroring the
// playground's per-chat spinner→coloured-ball affordance, but using the bot icon
// so it reads as an AI-draft signal distinct from the inbound/presence dot.
//
// Colour scheme (same semantics as the Draft-with-me panel status dot):
//   - streaming  → violet, pulsing   (a draft is generating in this chat)
//   - ready      → emerald/green      (a usable draft is staged for review)
//   - handed off → amber/yellow       (routed to human review / blocked)
//   - failed     → red/destructive    (generation failed)
//   - idle/cancelled → nothing rendered
//
// State is read from the conversation-keyed run store, so the badge shows the
// LIVE status of a chat's generation even while the operator is viewing a
// different conversation (runs are background + per-chat).
// ─────────────────────────────────────────────────────────────────────────────

type IndicatorVisual = {
	readonly className: string;
	readonly pulse: boolean;
};

const resolveVisual = (
	status: string,
	phase: string,
	handoffReason: string | null,
	finalDraftText: string,
): IndicatorVisual | null => {
	if (status === "streaming") {
		return {
			className: "text-violet-500 dark:text-violet-400",
			pulse: true,
		};
	}
	if (status === "final") {
		// A handoff (human_review) is amber; a usable staged draft is green.
		// Server-side proactive drafts keep the body in message_drafts/composer
		// instead of mirroring it into finalDraftText (which would retrigger the
		// manual Draft-with-me onDraftReady callback), so `phase: ready` is the
		// canonical signal for a ready staged draft here.
		if (handoffReason || phase === "failed") {
			return { className: "text-amber-500 dark:text-amber-400", pulse: false };
		}
		if (phase === "ready" || finalDraftText.trim()) {
			return {
				className: "text-emerald-500 dark:text-emerald-400",
				pulse: false,
			};
		}
		// final with no ready phase/body and no explicit handoff → treat as failed.
		return { className: "text-destructive", pulse: false };
	}
	if (status === "error") {
		return { className: "text-destructive", pulse: false };
	}
	// idle / cancelled → no badge.
	return null;
};

export const GbAgentDraftStatusIndicator = ({
	conversationId,
	className,
	title,
}: {
	readonly conversationId: string;
	readonly className?: string;
	// Optional accessible label/tooltip; callers may pass a localized string.
	readonly title?: string;
}) => {
	const run = useGbAgentDraftRunsStore((state) => state.runs[conversationId]);
	if (!run) return null;

	const visual = resolveVisual(
		run.status,
		run.phase,
		run.handoffReason,
		run.finalDraftText,
	);
	if (!visual) return null;

	const label = title ?? "GB-Agent draft";

	return (
		<span
			aria-label={label}
			className={`inline-flex shrink-0 items-center ${className ?? ""}`}
			data-testid="gb-agent-draft-status-indicator"
			data-status={run.status}
			data-phase={run.phase}
			role="img"
			title={label}
		>
			<BotMessageSquareIcon
				className={`size-3.5 ${visual.className} ${visual.pulse ? "animate-pulse" : ""}`}
			/>
		</span>
	);
};
