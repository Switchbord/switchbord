/**
 * AI "needs a reply" triage (Settings → Inbox → Needs-a-reply triage).
 *
 * Every few seconds, for each workspace that turned it on:
 *   1. list conversations active in the last 24 hours whose stored answer is
 *      missing or older than their last message (filtered in SQL, newest first);
 *   2. the business wrote the latest message → store "no reply needed" without
 *      asking a model (one bulk write);
 *   3. the customer wrote it → wait until it has been stored for a few seconds
 *      (a burst of messages is classified once), then ask the workspace's
 *      chosen OpenRouter model about the last 1-5 messages and store the answer;
 *   4. broadcast `conversation_updated` when the answer changes, so open
 *      inboxes refresh the row and show or hide its "!".
 *
 * A sweep instead of an outbox job: nothing changes on the webhook path or in
 * the SQL claim functions, and a restarted worker simply picks up what is not
 * classified yet. WhatsApp groups are skipped.
 *
 * Errors never throw out of a tick. Account-wide ones (no key, no credits,
 * removed model, rate limits, provider outages) back the whole workspace off
 * and show in Settings. A conversation the model cannot answer for is retried
 * on later ticks without holding the others back, and stored as "no reply
 * needed" after MAX_CONVERSATION_FAILURES attempts.
 */
import {
	broadcastEvent,
	CONVERSATION_UPDATED,
	type ConversationReplyTriageWrite,
	type createAdminClient,
	listEnabledReplyTriageSettings,
	listReplyTriageCandidates,
	loadReplyTriageContext,
	type ReplyTriageCandidate,
	type ReplyTriageSettings,
	readWorkspaceSecret,
	recordReplyTriageOutcome,
	saveConversationReplyTriage,
} from "@repo/database";
import {
	buildTriageTranscript,
	type ClassifyResult,
	classifyNeedsReply,
	resolveReasoningParams,
} from "../reply-triage/classifier";
import {
	createModelCatalog,
	type ModelCatalog,
} from "../reply-triage/model-catalog";

type Admin = ReturnType<typeof createAdminClient>;
type ClassifyFailure = Extract<ClassifyResult, { ok: false }>;

const AI_MODULE = "@repo/ai";
const LOOKBACK_MS = 24 * 60 * 60_000;
const CANDIDATE_LIMIT = 500;
const MAX_CLASSIFICATIONS_PER_WORKSPACE = 10;
const MAX_CONVERSATION_FAILURES = 3;
const MAX_TRACKED_FAILURES = 5_000;
const SETTLE_MS = 4_000;
const FATAL_BACKOFF_MS = 10 * 60_000;
const RETRY_BACKOFF_MS = 30_000;
const MAX_RETRY_BACKOFF_MS = 5 * 60_000;
const SUCCESS_RECORD_INTERVAL_MS = 60_000;

export const DEFAULT_REPLY_TRIAGE_SWEEP_INTERVAL_MS = 5_000;

export const resolveReplyTriageSweepIntervalMs = (
	raw = process.env.REPLY_TRIAGE_SWEEP_INTERVAL_MS,
): number => {
	const parsed = Number(raw);
	return Number.isFinite(parsed) && parsed >= 1_000
		? Math.trunc(parsed)
		: DEFAULT_REPLY_TRIAGE_SWEEP_INTERVAL_MS;
};

/**
 * Whether a workspace without its own OpenRouter key may use the server's
 * OPENROUTER_API_KEY (billed to the platform). Off unless
 * REPLY_TRIAGE_PLATFORM_KEY_FALLBACK is "1" or "true": single-tenant /
 * self-hosted installs only.
 */
export const isReplyTriagePlatformKeyFallbackEnabled = (
	raw = process.env.REPLY_TRIAGE_PLATFORM_KEY_FALLBACK,
): boolean => raw === "1" || raw?.toLowerCase() === "true";

export interface PiiSettings {
	readonly enabled: boolean;
	readonly level: "conservative" | "aggressive";
}

export interface ReplyTriageSweepDeps {
	readonly admin: Admin;
	readonly readApiKey?: (workspaceId: string) => Promise<string | undefined>;
	readonly loadPiiSettings?: (workspaceId: string) => Promise<PiiSettings>;
	readonly redact?: (
		text: string,
		level: PiiSettings["level"],
	) => Promise<string>;
	readonly classify?: typeof classifyNeedsReply;
	readonly catalog?: ModelCatalog;
	readonly broadcast?: (
		workspaceId: string,
		conversationId: string,
	) => Promise<void>;
	readonly listEnabled?: typeof listEnabledReplyTriageSettings;
	readonly listCandidates?: typeof listReplyTriageCandidates;
	readonly loadContext?: typeof loadReplyTriageContext;
	readonly save?: typeof saveConversationReplyTriage;
	readonly recordOutcome?: typeof recordReplyTriageOutcome;
	readonly now?: () => number;
	readonly log?: (message: string) => void;
}

export interface ReplyTriageSweepSummary {
	readonly workspaces: number;
	readonly classified: number;
	readonly decidedWithoutModel: number;
	readonly errors: number;
}

type Backoff = {
	readonly until: number;
	readonly delayMs: number;
	readonly settingsVersion: string;
};

// What a backoff is about. Not updated_at: recording an error updates the
// settings row too, and that must not count as the admin changing settings.
const settingsVersion = (settings: ReplyTriageSettings) =>
	`${settings.model}|${settings.contextMessages}`;

const defaultReadApiKey = (workspaceId: string) =>
	readWorkspaceSecret({
		workspaceId,
		kind: "openrouter-api-key",
		fallbackValue: isReplyTriagePlatformKeyFallbackEnabled()
			? process.env.OPENROUTER_API_KEY
			: undefined,
		allowMissing: true,
	});

const defaultLoadPiiSettings =
	(admin: Admin) =>
	async (workspaceId: string): Promise<PiiSettings> => {
		const result = await admin
			.from("workspaces")
			.select(
				"llm_pii_pseudonymization_enabled, llm_pii_pseudonymization_level",
			)
			.eq("id", workspaceId)
			.maybeSingle();
		if (result.error) {
			// Fail closed: redact when the setting cannot be read.
			return { enabled: true, level: "conservative" };
		}
		return {
			enabled: result.data?.llm_pii_pseudonymization_enabled === true,
			level:
				result.data?.llm_pii_pseudonymization_level === "aggressive"
					? "aggressive"
					: "conservative",
		};
	};

const defaultRedact = async (
	text: string,
	level: PiiSettings["level"],
): Promise<string> => {
	const { redactPII } = (await import(AI_MODULE)) as {
		readonly redactPII: (
			value: string,
			piiLevel: PiiSettings["level"],
		) => { readonly redacted: string };
	};
	return redactPII(text, level).redacted;
};

const defaultBroadcast = async (
	workspaceId: string,
	conversationId: string,
) => {
	await broadcastEvent(workspaceId, CONVERSATION_UPDATED, {
		conversationId,
		id: conversationId,
		reason: "reply_triage",
	});
};

const describeError = (result: ClassifyFailure) => {
	switch (result.kind) {
		case "invalid_api_key":
			return `OpenRouter rejected the API key. ${result.message}`;
		case "insufficient_credits":
			return `The OpenRouter account has no credits left. ${result.message}`;
		case "model_unavailable":
			return `The model is not available on OpenRouter. ${result.message}`;
		case "output_truncated":
			return `The model used its whole token budget without answering; pick a model that can answer without long reasoning. ${result.message}`;
		default:
			return result.message;
	}
};

/** A tick function for `every()` in index.ts. Overlapping ticks are skipped. */
export const createReplyTriageSweep = (deps: ReplyTriageSweepDeps) => {
	const admin = deps.admin;
	const readApiKey = deps.readApiKey ?? defaultReadApiKey;
	const loadPiiSettings = deps.loadPiiSettings ?? defaultLoadPiiSettings(admin);
	const redact = deps.redact ?? defaultRedact;
	const classify = deps.classify ?? classifyNeedsReply;
	const catalog = deps.catalog ?? createModelCatalog();
	const broadcast = deps.broadcast ?? defaultBroadcast;
	const listEnabled = deps.listEnabled ?? listEnabledReplyTriageSettings;
	const listCandidates = deps.listCandidates ?? listReplyTriageCandidates;
	const loadContext = deps.loadContext ?? loadReplyTriageContext;
	const save = deps.save ?? saveConversationReplyTriage;
	const recordOutcome = deps.recordOutcome ?? recordReplyTriageOutcome;
	const now = deps.now ?? Date.now;
	const log = deps.log ?? ((message: string) => console.warn(message));

	const backoffs = new Map<string, Backoff>();
	const lastSuccessRecordedAt = new Map<string, number>();
	// Failed attempts per `${conversationId}:${messageId}`.
	const conversationFailures = new Map<string, number>();
	let running = false;
	let warnedUnavailable = false;

	const backOff = (
		settings: ReplyTriageSettings,
		fatal: boolean,
		error: string,
	) => {
		const previous = backoffs.get(settings.workspaceId);
		const delayMs = fatal
			? FATAL_BACKOFF_MS
			: Math.min(
					MAX_RETRY_BACKOFF_MS,
					previous ? previous.delayMs * 2 : RETRY_BACKOFF_MS,
				);
		backoffs.set(settings.workspaceId, {
			until: now() + delayMs,
			delayMs,
			settingsVersion: settingsVersion(settings),
		});
		lastSuccessRecordedAt.delete(settings.workspaceId);
		if (previous === undefined || fatal) {
			log(`[reply-triage] workspace ${settings.workspaceId}: ${error}`);
		}
		return recordOutcome(admin, settings.workspaceId, { ok: false, error });
	};

	const isBackedOff = (settings: ReplyTriageSettings) => {
		const backoff = backoffs.get(settings.workspaceId);
		if (!backoff) return false;
		// The admin picked another model or context size: try again at once.
		if (backoff.settingsVersion !== settingsVersion(settings)) {
			backoffs.delete(settings.workspaceId);
			return false;
		}
		return now() < backoff.until;
	};

	const recordSuccess = async (settings: ReplyTriageSettings) => {
		const hadBackoff = backoffs.delete(settings.workspaceId);
		const last = lastSuccessRecordedAt.get(settings.workspaceId) ?? 0;
		if (
			hadBackoff ||
			settings.lastError ||
			now() - last >= SUCCESS_RECORD_INTERVAL_MS
		) {
			lastSuccessRecordedAt.set(settings.workspaceId, now());
			await recordOutcome(admin, settings.workspaceId, { ok: true });
		}
	};

	/** True when the conversation gave up and was stored as answered. */
	const countConversationFailure = (key: string): boolean => {
		const failures = (conversationFailures.get(key) ?? 0) + 1;
		if (failures >= MAX_CONVERSATION_FAILURES) {
			conversationFailures.delete(key);
			return true;
		}
		if (conversationFailures.size >= MAX_TRACKED_FAILURES) {
			conversationFailures.clear();
		}
		conversationFailures.set(key, failures);
		return false;
	};

	const triageWorkspace = async (
		settings: ReplyTriageSettings,
		totals: { classified: number; decidedWithoutModel: number; errors: number },
	) => {
		const candidates = await listCandidates(admin, {
			workspaceId: settings.workspaceId,
			since: new Date(now() - LOOKBACK_MS).toISOString(),
			limit: CANDIDATE_LIMIT,
		});
		if (candidates.length === 0) return;

		// Decided without a model: written together at the end of the pass.
		const bulk: ConversationReplyTriageWrite[] = [];
		const clearedFlags: string[] = [];
		const keep = (
			candidate: ReplyTriageCandidate,
			latest: NonNullable<ReplyTriageCandidate["latest"]>,
			answer: Pick<
				ConversationReplyTriageWrite,
				"needsReply" | "reason" | "model"
			>,
		): ConversationReplyTriageWrite => ({
			conversationId: candidate.conversationId,
			messageId: latest.id,
			messageCreatedAt: latest.createdAt,
			lastMessageAt: candidate.lastMessageAt,
			...answer,
		});

		const waiting: Array<{
			readonly candidate: ReplyTriageCandidate;
			readonly latest: NonNullable<ReplyTriageCandidate["latest"]>;
		}> = [];
		for (const candidate of candidates) {
			const latest = candidate.latest;
			if (!latest) continue;
			const previous = candidate.previous;
			if (previous && previous.messageId === latest.id) {
				// last_message_at moved, the latest message did not: keep the answer.
				bulk.push(
					keep(candidate, latest, {
						needsReply: previous.needsReply,
						reason: previous.reason,
						model: previous.model,
					}),
				);
				continue;
			}
			if (latest.direction === "outbound") {
				bulk.push(
					keep(candidate, latest, {
						needsReply: false,
						reason: null,
						model: null,
					}),
				);
				if (previous?.needsReply) clearedFlags.push(candidate.conversationId);
				continue;
			}
			// The customer may still be sending a burst; classify it once. Age is
			// measured from when the row was stored, not WhatsApp's send time.
			if (now() - Date.parse(latest.storedAt) < SETTLE_MS) continue;
			waiting.push({ candidate, latest });
		}

		const flushBulk = async () => {
			if (bulk.length > 0) {
				await save(admin, settings.workspaceId, bulk.splice(0));
			}
			for (const conversationId of clearedFlags.splice(0)) {
				await broadcast(settings.workspaceId, conversationId);
			}
		};
		totals.decidedWithoutModel += bulk.length;

		let apiKey: string | undefined;
		let pii: PiiSettings | undefined;
		let classifiedHere = 0;

		for (const { candidate, latest } of waiting) {
			if (classifiedHere >= MAX_CLASSIFICATIONS_PER_WORKSPACE) break;

			if (apiKey === undefined) {
				apiKey = (await readApiKey(settings.workspaceId))?.trim() || "";
				if (!apiKey) {
					totals.errors += 1;
					await flushBulk();
					await backOff(
						settings,
						true,
						"No OpenRouter API key. Add one in Settings → AI providers.",
					);
					return;
				}
			}

			const context = await loadContext(admin, {
				workspaceId: settings.workspaceId,
				conversationId: candidate.conversationId,
				limit: settings.contextMessages,
			});
			if (context.length === 0) continue;
			pii ??= await loadPiiSettings(settings.workspaceId);
			let transcript = buildTriageTranscript(context);
			if (pii.enabled) {
				transcript = await redact(transcript, pii.level);
			}

			const result = await classify({
				apiKey,
				model: settings.model,
				transcript,
				reasoning: resolveReasoningParams(
					await catalog.reasoningFor(settings.model),
				),
			});
			const previous = candidate.previous;
			if (!result.ok) {
				totals.errors += 1;
				if (result.scope === "conversation") {
					// This conversation only: move on to the others.
					const key = `${candidate.conversationId}:${latest.id}`;
					if (countConversationFailure(key)) {
						await save(admin, settings.workspaceId, [
							keep(candidate, latest, {
								needsReply: false,
								reason: null,
								model: settings.model,
							}),
						]);
						if (previous?.needsReply) {
							await broadcast(settings.workspaceId, candidate.conversationId);
						}
						await recordOutcome(admin, settings.workspaceId, {
							ok: false,
							error: `Gave up on one conversation after ${MAX_CONVERSATION_FAILURES} attempts: ${describeError(result)}`,
						});
					}
					continue;
				}
				await flushBulk();
				await backOff(settings, result.fatal, describeError(result));
				return;
			}

			conversationFailures.delete(`${candidate.conversationId}:${latest.id}`);
			classifiedHere += 1;
			totals.classified += 1;
			await save(admin, settings.workspaceId, [
				keep(candidate, latest, {
					needsReply: result.needsReply,
					reason: result.needsReply ? result.reason : null,
					model: settings.model,
				}),
			]);
			if (result.needsReply || previous?.needsReply) {
				await broadcast(settings.workspaceId, candidate.conversationId);
			}
		}

		await flushBulk();
		if (classifiedHere > 0) await recordSuccess(settings);
	};

	return async (): Promise<ReplyTriageSweepSummary> => {
		const totals = { classified: 0, decidedWithoutModel: 0, errors: 0 };
		if (running) return { workspaces: 0, ...totals };
		running = true;
		try {
			let enabled: Awaited<ReturnType<typeof listEnabled>>;
			try {
				enabled = await listEnabled(admin);
			} catch (error) {
				log(
					`[reply-triage] cannot list settings: ${error instanceof Error ? error.message : String(error)}`,
				);
				return { workspaces: 0, ...totals };
			}
			if (!enabled.available) {
				if (!warnedUnavailable) {
					warnedUnavailable = true;
					log(
						"[reply-triage] tables missing (migration 20261218120000 not applied); sweep idle",
					);
				}
				return { workspaces: 0, ...totals };
			}
			warnedUnavailable = false;

			let workspaces = 0;
			for (const settings of enabled.settings) {
				if (isBackedOff(settings)) continue;
				workspaces += 1;
				try {
					await triageWorkspace(settings, totals);
				} catch (error) {
					totals.errors += 1;
					await backOff(
						settings,
						false,
						error instanceof Error ? error.message : String(error),
					).catch(() => undefined);
				}
			}
			return { workspaces, ...totals };
		} finally {
			running = false;
		}
	};
};
