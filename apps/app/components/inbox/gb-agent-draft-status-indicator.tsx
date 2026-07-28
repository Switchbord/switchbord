"use client";

import { BotMessageSquareIcon } from "lucide-react";
import { useTranslations } from "next-intl";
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
	// When true the robot icon SPINS at 60 rpm (one revolution/second) instead
	// of pulsing — the "a reply is being generated right now" affordance the
	// operator sees when a draft is streaming (auto-send proactive OR an
	// operator-triggered Draft-with-me run).
	readonly spin: boolean;
};

const resolveVisual = (
	status: string,
	phase: string,
	handoffReason: string | null,
	finalDraftText: string,
	terminalDisposition: string | null,
): IndicatorVisual | null => {
	if (status === "streaming") {
		return {
			className: "text-violet-500 dark:text-violet-400",
			pulse: false,
			spin: true,
		};
	}
	if (status === "final") {
		// Soft-end (PR B): GBCA decided the exchange is closed. That is a QUIET
		// terminal success — render NOTHING. Checked before the handoff branch
		// because a stale handoffReason from an earlier leg must not resurrect the
		// amber "needs human" badge over an intentional silence.
		if (terminalDisposition === "no_reply" || phase === "no_reply") {
			return null;
		}
		// A handoff (human_review) is amber; a usable staged draft is green.
		// Server-side proactive drafts keep the body in message_drafts/composer
		// instead of mirroring it into finalDraftText (which would retrigger the
		// manual Draft-with-me onDraftReady callback), so `phase: ready` is the
		// canonical signal for a ready staged draft here.
		if (handoffReason || phase === "failed") {
			return {
				className: "text-amber-500 dark:text-amber-400",
				pulse: false,
				spin: false,
			};
		}
		if (phase === "ready" || finalDraftText.trim()) {
			return {
				className: "text-emerald-500 dark:text-emerald-400",
				pulse: false,
				spin: false,
			};
		}
		// final with no ready phase/body and no explicit handoff → treat as failed.
		return { className: "text-destructive", pulse: false, spin: false };
	}
	if (status === "error") {
		return { className: "text-destructive", pulse: false, spin: false };
	}
	// idle / cancelled → no badge.
	return null;
};

export const GbAgentDraftStatusIndicator = ({
	conversationId,
	className,
	fallbackStatus,
	title,
}: {
	readonly conversationId: string;
	readonly className?: string;
	readonly fallbackStatus?: "ready" | "human_review" | null;
	// Optional accessible label/tooltip; callers may pass a localized string.
	readonly title?: string;
}) => {
	const run = useGbAgentDraftRunsStore((state) => state.runs[conversationId]);
	const t = useTranslations("inbox.workspace.drafts");
	const visual = run
		? resolveVisual(
				run.status,
				run.phase,
				run.handoffReason,
				run.finalDraftText,
				run.terminalDisposition,
			)
		: null;
	const fallbackVisual =
		!visual && fallbackStatus === "human_review"
			? {
					className: "text-amber-500 dark:text-amber-400",
					pulse: false,
					spin: false,
				}
			: !visual && fallbackStatus === "ready"
				? {
						className: "text-emerald-500 dark:text-emerald-400",
						pulse: false,
						spin: false,
					}
				: null;
	const resolvedVisual = visual ?? fallbackVisual;
	if (!resolvedVisual) return null;

	// Tooltip precedence:
	//   1. When this run resolved to a handoff and the run store carries a
	//      `handoffReason` (e.g. the GBCA safety trip), that always wins so the
	//      operator can hover the amber bot icon and immediately see WHY the
	//      cell needs human review — instead of the generic "Draft with me".
	//   2. Otherwise, an explicit `title` from the caller (existing behavior).
	//   3. Fall back to the generic label.
	const handoffReason = run?.handoffReason?.trim() || null;
	const derivedTooltip =
		handoffReason && (visual?.className.includes("amber") ?? false)
			? t("gbAgentStatusTooltip", { reason: handoffReason })
			: null;
	const label = derivedTooltip ?? title ?? "GB-Agent draft";

	return (
		<span
			aria-label={label}
			className={`inline-flex shrink-0 items-center ${className ?? ""}`}
			data-testid="gb-agent-draft-status-indicator"
			data-status={visual && run ? run.status : "server"}
			data-phase={visual && run ? run.phase : fallbackStatus}
			role="img"
			title={label}
		>
			<BotMessageSquareIcon
				className={`size-3.5 ${resolvedVisual.className} ${
					resolvedVisual.spin
						? "animate-spin-60rpm"
						: resolvedVisual.pulse
							? "animate-pulse"
							: ""
				}`}
			/>
		</span>
	);
};
