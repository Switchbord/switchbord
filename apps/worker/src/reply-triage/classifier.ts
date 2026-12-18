/**
 * "Needs a reply" classifier: asks an OpenRouter model whether the business
 * still owes the customer an answer, given the latest messages of a chat.
 *
 * Plain fetch to OpenRouter's chat completions API (not the AI SDK) so the
 * request carries exactly what a short yes/no call needs: JSON schema output,
 * temperature 0, a small token budget and reasoning switched off or minimal.
 */

export const REPLY_TRIAGE_SYSTEM_PROMPT = [
	"You triage a WhatsApp Business inbox. You get the latest messages of one chat, oldest first; each line starts with CUSTOMER or BUSINESS.",
	"Decide whether the business still owes the customer a reply.",
	"needs_reply is true when the customer's latest messages ask a question, request something, report a problem, or give information the business has to act on.",
	"needs_reply is false when the latest customer messages only acknowledge or close the exchange (thanks, ok, an emoji, goodbye, 'I'll let you know'), when they are automatic messages, or when the business wrote last.",
	"Messages can be in any language.",
	'Reply with JSON only: {"needs_reply": true or false, "reason": "at most 12 words, in the language of the customer"}',
].join("\n");

const OPENROUTER_CHAT_URL = "https://openrouter.ai/api/v1/chat/completions";
const MESSAGE_CHARS = 600;
const DEFAULT_TIMEOUT_MS = 20_000;

const RESPONSE_FORMAT = {
	type: "json_schema",
	json_schema: {
		name: "reply_triage",
		strict: true,
		schema: {
			type: "object",
			properties: {
				needs_reply: { type: "boolean" },
				reason: { type: "string" },
			},
			required: ["needs_reply", "reason"],
			additionalProperties: false,
		},
	},
} as const;

export interface TriageTranscriptMessage {
	readonly direction: string;
	readonly body: string;
	readonly mediaType: string | null;
	readonly sendMode: string | null;
}

/** OpenRouter catalog `reasoning` block for a model (GET /api/v1/models). */
export interface ModelReasoningInfo {
	readonly mandatory?: boolean;
	readonly supported_efforts?: readonly string[] | null;
}

export type ReasoningParams =
	| { readonly effort: string; readonly exclude?: boolean }
	| { readonly enabled: false };

/**
 * Reasoning off when the model allows it, otherwise its lowest effort with
 * the reasoning text excluded. `undefined` (catalog says nothing, or a router
 * such as typesafe/jev-router) sends no reasoning parameter.
 */
export const resolveReasoningParams = (
	info: ModelReasoningInfo | null | undefined,
): ReasoningParams | undefined => {
	if (!info) return undefined;
	const efforts = info.supported_efforts ?? null;
	if (info.mandatory) {
		const lowest = ["minimal", "low", "medium", "high"].find(
			(effort) => !efforts || efforts.includes(effort),
		);
		return { effort: lowest ?? "low", exclude: true };
	}
	if (!efforts || efforts.includes("none")) return { effort: "none" };
	return { enabled: false };
};

const lineFor = (message: TriageTranscriptMessage): string => {
	const speaker = message.direction === "inbound" ? "CUSTOMER" : "BUSINESS";
	const parts: string[] = [];
	if (message.mediaType) parts.push(`[${message.mediaType}]`);
	const body = message.body.replace(/\s+/g, " ").trim();
	if (body) {
		parts.push(
			body.length > MESSAGE_CHARS ? `${body.slice(0, MESSAGE_CHARS)}…` : body,
		);
	}
	if (message.direction !== "inbound" && message.sendMode === "template") {
		parts.unshift("(template)");
	}
	return `${speaker}: ${parts.join(" ") || "[empty]"}`;
};

export const buildTriageTranscript = (
	messages: readonly TriageTranscriptMessage[],
): string => messages.map(lineFor).join("\n");

export type ClassifyErrorKind =
	| "invalid_api_key"
	| "insufficient_credits"
	| "model_unavailable"
	| "rate_limited"
	| "provider_error"
	| "timeout"
	| "moderation_blocked"
	| "output_truncated"
	| "unparseable_output";

export type ClassifyResult =
	| {
			readonly ok: true;
			readonly needsReply: boolean;
			readonly reason: string | null;
			readonly costUsd: number | null;
	  }
	| {
			readonly ok: false;
			readonly kind: ClassifyErrorKind;
			/**
			 * "workspace": the account or model is the problem (key, credits,
			 * model, rate limit, outage); stop the workspace for a while.
			 * "conversation": only this chat's text (moderation, unreadable
			 * answer); try the other chats.
			 */
			readonly scope: "workspace" | "conversation";
			/** Fatal errors stop the workspace until settings or credits change. */
			readonly fatal: boolean;
			readonly message: string;
	  };

const errorKindForStatus = (
	status: number,
): {
	kind: ClassifyErrorKind;
	scope: "workspace" | "conversation";
	fatal: boolean;
} => {
	if (status === 401)
		return { kind: "invalid_api_key", scope: "workspace", fatal: true };
	// OpenRouter answers 403 when moderation flags the input.
	if (status === 403)
		return { kind: "moderation_blocked", scope: "conversation", fatal: false };
	if (status === 402)
		return { kind: "insufficient_credits", scope: "workspace", fatal: true };
	if (status === 400 || status === 404)
		return { kind: "model_unavailable", scope: "workspace", fatal: true };
	if (status === 429)
		return { kind: "rate_limited", scope: "workspace", fatal: false };
	return { kind: "provider_error", scope: "workspace", fatal: false };
};

/** `needs_reply` from the model's text: JSON first, then a lenient match. */
export const parseTriageOutput = (
	content: string | null | undefined,
): { needsReply: boolean; reason: string | null } | null => {
	if (!content) return null;
	const trimmed = content.trim();
	const jsonText = trimmed.match(/\{[\s\S]*\}/)?.[0] ?? trimmed;
	try {
		const parsed = JSON.parse(jsonText) as Record<string, unknown>;
		if (typeof parsed.needs_reply === "boolean") {
			return {
				needsReply: parsed.needs_reply,
				reason:
					typeof parsed.reason === "string" && parsed.reason.trim()
						? parsed.reason.trim()
						: null,
			};
		}
	} catch {
		// fall through to the lenient match
	}
	const match = trimmed.match(/"?needs_reply"?\s*[:=]\s*(true|false)/i);
	return match
		? { needsReply: match[1]?.toLowerCase() === "true", reason: null }
		: null;
};

export const classifyNeedsReply = async (input: {
	readonly apiKey: string;
	readonly model: string;
	readonly transcript: string;
	readonly reasoning?: ReasoningParams;
	readonly fetchImpl?: typeof fetch;
	readonly timeoutMs?: number;
}): Promise<ClassifyResult> => {
	const fetchImpl = input.fetchImpl ?? fetch;
	// Reasoning switched off: the answer is ~30 tokens. Otherwise (a forced
	// minimum effort, or a model the catalog says nothing about, which may
	// reason by default) the reasoning shares this budget with the answer.
	const reasoningOff =
		input.reasoning !== undefined &&
		("enabled" in input.reasoning ||
			("effort" in input.reasoning && input.reasoning.effort === "none"));
	const body = {
		model: input.model,
		messages: [
			{ role: "system", content: REPLY_TRIAGE_SYSTEM_PROMPT },
			{ role: "user", content: input.transcript },
		],
		temperature: 0,
		max_tokens: reasoningOff ? 300 : 1000,
		response_format: RESPONSE_FORMAT,
		usage: { include: true },
		...(input.reasoning ? { reasoning: input.reasoning } : {}),
	};

	let response: Response;
	try {
		response = await fetchImpl(OPENROUTER_CHAT_URL, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${input.apiKey}`,
				"Content-Type": "application/json",
				"HTTP-Referer": "https://switchbord.ai",
				"X-Title": "Switchbord reply triage",
			},
			body: JSON.stringify(body),
			signal: AbortSignal.timeout(input.timeoutMs ?? DEFAULT_TIMEOUT_MS),
		});
	} catch (error) {
		const timedOut =
			error instanceof Error &&
			(error.name === "TimeoutError" || error.name === "AbortError");
		return {
			ok: false,
			kind: timedOut ? "timeout" : "provider_error",
			scope: "workspace",
			fatal: false,
			message: timedOut
				? "OpenRouter did not answer in time"
				: `OpenRouter request failed: ${error instanceof Error ? error.message : String(error)}`,
		};
	}

	if (!response.ok) {
		const { kind, scope, fatal } = errorKindForStatus(response.status);
		const detail = await response
			.json()
			.then(
				(payload: { error?: { message?: string } }) =>
					payload?.error?.message ?? "",
			)
			.catch(() => "");
		return {
			ok: false,
			kind,
			scope,
			fatal,
			message:
				`OpenRouter ${response.status}${detail ? `: ${detail}` : ""}`.slice(
					0,
					300,
				),
		};
	}

	const payload = (await response.json().catch(() => null)) as {
		choices?: Array<{
			message?: { content?: string | null };
			finish_reason?: string | null;
		}>;
		usage?: { cost?: number };
		error?: { message?: string; code?: number };
	} | null;
	if (payload?.error) {
		const { kind, scope, fatal } = errorKindForStatus(
			payload.error.code ?? 502,
		);
		return {
			ok: false,
			kind,
			scope,
			fatal,
			message: `OpenRouter: ${payload.error.message ?? "error"}`.slice(0, 300),
		};
	}
	const choice = payload?.choices?.[0];
	const parsed = parseTriageOutput(choice?.message?.content);
	if (!parsed) {
		if (choice?.finish_reason === "length") {
			// Every chat would hit the same budget: an account/model problem.
			return {
				ok: false,
				kind: "output_truncated",
				scope: "workspace",
				fatal: false,
				message: `${input.model} stopped at max_tokens before answering`,
			};
		}
		return {
			ok: false,
			kind: "unparseable_output",
			scope: "conversation",
			fatal: false,
			message: `${input.model} did not return needs_reply`,
		};
	}
	return {
		ok: true,
		needsReply: parsed.needsReply,
		reason: parsed.reason,
		costUsd:
			typeof payload?.usage?.cost === "number" ? payload.usage.cost : null,
	};
};
