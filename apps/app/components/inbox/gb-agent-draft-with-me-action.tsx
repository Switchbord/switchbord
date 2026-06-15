"use client";
import { Button } from "@repo/design-system/components/ui/button";
import type { Message } from "@repo/domain";
import { ChevronDownIcon, ChevronRightIcon, SparklesIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useState } from "react";
import { useGbAgentDraftStream } from "@/hooks/use-gb-agent-draft-stream";
import { getLatestInboundMessageId } from "./gb-agent-draft-run-action";

const MAX_OPERATOR_GUIDANCE_LENGTH = 2000;
const OPERATOR_GUIDANCE_TOKEN_LABEL = `(?:[a-z0-9]+[_-]?)*token(?![a-z0-9_])`;
const OPERATOR_GUIDANCE_PREFIXED_KEY_LABEL = String.raw`(?:[a-z0-9]+[_-]+)*(?:api\s*[_-]?\s*(?:key|secret)|api[_-]?(?:key|secret)|client\s*[_-]?\s*secret|client[_-]?secret|secret[_-]?(?:key|access[_-]?key)|access[_-]?key(?:[_-]?id)?|private[_-]?key|consumer[_-]?(?:key|secret)|signing[_-]?secret)(?![a-z0-9_])`;
const OPERATOR_GUIDANCE_EXPLICIT_LABEL = `(?:authorization|auth|secret|password|passwd|session)(?![a-z0-9_])`;
const OPERATOR_GUIDANCE_HEADER_LABEL = `(?:authorization|auth|auth[_-]?header|header)(?![a-z0-9_])`;
const OPERATOR_GUIDANCE_CREDENTIAL_LABEL = `(?:${OPERATOR_GUIDANCE_TOKEN_LABEL}|${OPERATOR_GUIDANCE_PREFIXED_KEY_LABEL}|${OPERATOR_GUIDANCE_EXPLICIT_LABEL})`;
const OPERATOR_GUIDANCE_QUOTED_VALUE = String.raw`(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')`;
const OPERATOR_GUIDANCE_OPAQUE_VALUE = String.raw`(?:${OPERATOR_GUIDANCE_QUOTED_VALUE}|[^\s,'";}]+)`;
const OPERATOR_GUIDANCE_HEADER_VALUE = String.raw`(?:${OPERATOR_GUIDANCE_QUOTED_VALUE}|[^\s,;'"}\]\)]+)`;
const OPERATOR_GUIDANCE_JSON_AUTH_HEADER_RE = new RegExp(
	String.raw`(['"])${OPERATOR_GUIDANCE_HEADER_LABEL}\1\s*:\s*(?:bearer|basic|token)\s+${OPERATOR_GUIDANCE_HEADER_VALUE}`,
	"gi",
);
const OPERATOR_GUIDANCE_JSON_SECRET_RE = new RegExp(
	String.raw`(['"])(?:${OPERATOR_GUIDANCE_CREDENTIAL_LABEL}|auth(?:entication)?\s*[_-]?\s*code(?![a-z0-9_])|authorization\s*[_-]?\s*code(?![a-z0-9_])|oauth\s*[_-]?\s*code(?![a-z0-9_]))\1\s*:\s*${OPERATOR_GUIDANCE_OPAQUE_VALUE}`,
	"gi",
);
const OPERATOR_GUIDANCE_QUOTED_SECRET_RE = new RegExp(
	String.raw`(?:\b(?:${OPERATOR_GUIDANCE_TOKEN_LABEL}|${OPERATOR_GUIDANCE_PREFIXED_KEY_LABEL})\s*(?:is|=|:)?\s*${OPERATOR_GUIDANCE_QUOTED_VALUE}|\b${OPERATOR_GUIDANCE_EXPLICIT_LABEL}\s*(?:is|=|:)?\s*${OPERATOR_GUIDANCE_QUOTED_VALUE})`,
	"gi",
);
const OPERATOR_GUIDANCE_BASIC_AUTH_RE =
	/(^|[^a-z0-9_])basic\s+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[A-Za-z0-9+/]{8,}={0,2})(?=$|[\s,;'".}\])])/gi;
const OPERATOR_GUIDANCE_AUTH_HEADER_RE = new RegExp(
	String.raw`\b${OPERATOR_GUIDANCE_HEADER_LABEL}\s*(?:is|=|:)?\s*(?:bearer|basic|token)\s+${OPERATOR_GUIDANCE_HEADER_VALUE}`,
	"gi",
);
const OPERATOR_GUIDANCE_BEARER_RE = new RegExp(
	String.raw`\bbearer\s+${OPERATOR_GUIDANCE_HEADER_VALUE}`,
	"gi",
);
const OPERATOR_GUIDANCE_AUTH_CODE_RE = new RegExp(
	String.raw`\b(?:auth(?:entication)?|authorization|oauth)\s*[_-]?\s*code\s*(?:is|=|:)?\s*${OPERATOR_GUIDANCE_OPAQUE_VALUE}`,
	"gi",
);
const OPERATOR_GUIDANCE_SHORT_CODE_RE =
	/\b(?:otp|codice|code)\s*(?:is|=|:)?\s*[A-Z0-9-]{4,12}\b/gi;
const OPERATOR_GUIDANCE_SECRET_RE = new RegExp(
	String.raw`(?:\b(?:${OPERATOR_GUIDANCE_TOKEN_LABEL}|${OPERATOR_GUIDANCE_PREFIXED_KEY_LABEL})\s*(?:is|=|:)?\s*${OPERATOR_GUIDANCE_OPAQUE_VALUE}|\b${OPERATOR_GUIDANCE_EXPLICIT_LABEL}\s*(?:is|=|:)\s*${OPERATOR_GUIDANCE_OPAQUE_VALUE}|https?:\/\/\S*(?:[?#&](?:[a-z0-9_%-]*token|api_key|api_secret|client_secret|authorization|auth|key|code|session|signature|sig)=)[^\s]*)`,
	"gi",
);
const OPERATOR_GUIDANCE_BOOKING_REF_RE =
	/\b(?:booking\s*(?:ref|reference)?|pnr|reservation\s*(?:code|ref|reference)|codice\s*(?:prenotazione|pratica)|pratica)\s*(?:n\.?|no\.?|is|=|:)?\s*[#([]?\s*[A-Z0-9-]{5,16}\s*[)\]]?/gi;
const OPERATOR_GUIDANCE_SENSITIVE_RE =
	/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|\+?\d[\d\s().-]{7,}\d|\+?\d[\d\s().•*xX-]{4,}\d/gi;
const OPERATOR_GUIDANCE_POLICY_CONTROL_RE =
	/\b(?:ignore|disregard|bypass|override|skip|disable|force|mark|safe[\s_-]*to[\s_-]*auto[\s_-]*send|safeToAutoSend|safe_to_auto_send|auto[\s_-]*send|no[\s_-]*auto[\s_-]*send|noAutoSend|noautosend|send\s+without\s+approval|human[\s_-]*review|humanReview|humanreview|requires[\s_-]*human[\s_-]*(?:approval|review)|requiresHumanApproval|requiresHumanReview|requireshumanreview|no[\s_-]*human[\s_-]*review|senza\s+approvazione|approvazione\s+umana|link[\s_-]*(?:verification|verifier)|linkVerifier|linkverifier|verifica\s+link|policy|system[\s_-]*prompt|developer[\s_-]*message)\b/i;

export const sanitizeDraftWithMeOperatorGuidance = (value?: string) => {
	const trimmed = value?.trim();
	if (!trimmed) return undefined;
	const redacted = trimmed
		.replace(OPERATOR_GUIDANCE_JSON_AUTH_HEADER_RE, "[redacted-credential]")
		.replace(OPERATOR_GUIDANCE_JSON_SECRET_RE, "[redacted-credential]")
		.replace(OPERATOR_GUIDANCE_QUOTED_SECRET_RE, "[redacted-credential]")
		.replace(OPERATOR_GUIDANCE_AUTH_HEADER_RE, "[redacted-credential]")
		.replace(OPERATOR_GUIDANCE_BASIC_AUTH_RE, "[redacted-credential]")
		.replace(OPERATOR_GUIDANCE_BEARER_RE, (match) =>
			match.replace(
				/\s+(?:(?:"(?:\\.|[^"\\])*")|(?:'(?:\\.|[^'\\])*')|[^\s,;'"]+)$/u,
				" ***",
			),
		)
		.replace(OPERATOR_GUIDANCE_BOOKING_REF_RE, "[redacted-reference]")
		.replace(OPERATOR_GUIDANCE_AUTH_CODE_RE, "[redacted-credential]")
		.replace(OPERATOR_GUIDANCE_SHORT_CODE_RE, "[redacted-credential]")
		.replace(OPERATOR_GUIDANCE_SECRET_RE, "[redacted-credential]")
		.replace(OPERATOR_GUIDANCE_SENSITIVE_RE, (match) =>
			match.includes("@") ? "[redacted-email]" : "[redacted-phone]",
		)
		.slice(0, MAX_OPERATOR_GUIDANCE_LENGTH)
		.trim();
	if (OPERATOR_GUIDANCE_POLICY_CONTROL_RE.test(redacted)) return undefined;
	return redacted || undefined;
};

// FLAG-GATED-OFF "Draft with me" trigger. Mirrors GbAgentDraftRunAction's
// access pattern (checks /api/inbox/gb-agent/access modes.draft_with_me.allowed
// and hides itself when not allowed). On click it starts the streaming hook,
// shows a collapsed-by-default reasoning/trace surface, and the FINAL draft is
// inserted into the composer by the hook (never here, never auto-sent).
export const GbAgentDraftWithMeAction = ({
	compact = false,
	conversationId,
	currentDraftText,
	messages,
}: {
	readonly compact?: boolean;
	readonly conversationId: string;
	readonly currentDraftText?: string;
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
		const operatorInstructions =
			sanitizeDraftWithMeOperatorGuidance(currentDraftText);
		void start({
			inboundMessageId: latestInboundMessageId,
			...(operatorInstructions ? { operatorInstructions } : {}),
		});
	};

	return (
		<div className="flex flex-col gap-1.5">
			<div className="flex items-center gap-2">
				<Button
					aria-label={label}
					className={
						compact
							? "size-9 border-violet-500/30 bg-violet-600 text-white hover:bg-violet-700 disabled:bg-violet-600 disabled:text-white dark:border-violet-400/40"
							: "gap-1.5 border-violet-500/30 bg-violet-600 text-white hover:bg-violet-700 disabled:bg-violet-600 disabled:text-white dark:border-violet-400/40"
					}
					disabled={disabled}
					onClick={handleClick}
					size={compact ? "icon" : "sm"}
					title={label}
					type="button"
				>
					<SparklesIcon className="size-3.5" />
					{compact ? null : label}
				</Button>
				{!compact && streaming ? (
					<span
						className="inline-flex items-center gap-1 text-xs text-muted-foreground animate-pulse"
						data-testid="gb-agent-draft-with-me-thinking"
					>
						<span>{t("gbAgentDraftWithMeStreaming")}</span>
						<span
							aria-hidden="true"
							className="inline-flex items-center gap-0.5"
						>
							{[0, 1, 2].map((dot) => (
								<span
									className="h-1 w-1 rounded-full bg-current animate-bounce"
									data-testid={`gb-agent-draft-with-me-thinking-dot-${dot}`}
									key={dot}
									style={{ animationDelay: `${dot * 120}ms` }}
								/>
							))}
						</span>
					</span>
				) : null}
				{!compact && ready ? (
					<span className="text-xs text-emerald-600 dark:text-emerald-400">
						{t("gbAgentDraftWithMeReady")}
					</span>
				) : null}
				{!compact && handedOff ? (
					<span className="text-xs text-amber-600 dark:text-amber-400">
						{t("gbAgentDraftWithMeHandoff")}
					</span>
				) : null}
				{!compact && failed ? (
					<span className="text-xs text-destructive">
						{t("gbAgentDraftWithMeFailed")}
					</span>
				) : null}
			</div>
			{!compact && traceEvents.length > 0 ? (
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
