/**
 * BORD-1091 (ADR Q §3.2): post-commit SQS doorbell for outbox enqueues.
 *
 * `outbox_jobs` stays the source of truth. After an enqueue has committed, the
 * producer sends a small C3 doorbell `{jobId, kind, lane, workspaceId,
 * enqueuedAt}` to the lane's queue so a parked worker loop wakes up and claims
 * by lane. A lost doorbell only costs latency: the worker's safety sweep finds
 * the row.
 *
 * - `OUTBOX_DOORBELL=sqs` turns it on (read per call). Any other value or unset
 *   = off: the ring returns at once, without importing `@repo/queue/sqs`,
 *   creating a client or looking up credentials.
 * - Never throws and never changes the caller's result. Failures are one JSON
 *   log line `{"event":"outbox.doorbell.failed",…}` (name + message, no
 *   payload); config errors are logged once per process.
 * - Each send is bounded by `OUTBOX_DOORBELL_TIMEOUT_MS` (default 1000): the lazy
 *   SDK load, the STS exchange and the SQS request all fit inside it (SQS 1
 *   attempt, STS 2 attempts finishing in the background). A ring therefore waits
 *   at most 1× the timeout, or 2× when it merges behind an in-flight send.
 * - Single-flight per lane: while a lane's send is in flight, further rings for
 *   that lane merge into one trailing send that starts when it completes; each
 *   caller resolves when the send covering its job finished (no timers).
 */
import {
	type DoorbellLane,
	type DoorbellMessage,
	doorbellLaneFor,
	parseSqsQueueUrl,
	QUEUE_LOG_EVENTS,
	resolveDoorbellQueueUrl,
} from "@repo/queue";
// Type-only: erased at runtime, so the SDK is never loaded while the flag is off.
import type { SqsTransport } from "@repo/queue/sqs";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";

/** Columns an outbox write returns (only while the doorbell is on) so its job can ring. */
export const OUTBOX_DOORBELL_JOB_COLUMNS =
	"id, job_type, workspace_id, payload, scheduled_at, created_at";

export type OutboxDoorbellJob = {
	readonly id: string;
	readonly jobType: string;
	readonly workspaceId: string;
	/** Used by the lane classifier (message.dispatch / process_webhook_event). */
	readonly payload?: unknown;
	/** outbox_jobs.scheduled_at; a near-future job rings with DelaySeconds. */
	readonly scheduledAt?: string | null;
	/** outbox_jobs.created_at → enqueuedAt (now when unknown). */
	readonly createdAt?: string | null;
	/** Overrides the classifier (accept RPC: operator draft sends are realtime). */
	readonly lane?: DoorbellLane;
};

type Env = Record<string, string | undefined>;

const DEFAULT_TIMEOUT_MS = 1000;
const MIN_TIMEOUT_MS = 50;
/** A ring must never hold a request for long (2× when merged). */
const MAX_TIMEOUT_MS = 5000;
/** @repo/queue/sqs rejects SDK request timeouts below 100 ms. */
const MIN_SDK_TIMEOUT_MS = 100;
const MAX_DELAY_SECONDS = 900;
const MAX_LOGGED_MESSAGE_CHARS = 300;

/** `OUTBOX_DOORBELL=sqs` (trimmed, case-insensitive); anything else is off. */
export const isOutboxDoorbellEnabled = (env: Env = process.env): boolean =>
	(env.OUTBOX_DOORBELL ?? "").trim().toLowerCase() === "sqs";

const resolveTimeoutMs = (env: Env): number => {
	const raw = (env.OUTBOX_DOORBELL_TIMEOUT_MS ?? "").trim();
	if (!/^\d+$/.test(raw)) return DEFAULT_TIMEOUT_MS;
	const value = Number(raw);
	return value >= MIN_TIMEOUT_MS && value <= MAX_TIMEOUT_MS
		? value
		: DEFAULT_TIMEOUT_MS;
};

type PreparedRing = {
	readonly lane: DoorbellLane;
	readonly jobId: string;
	readonly kind: string;
	readonly workspaceId: string;
	readonly enqueuedAt: string;
	/** Epoch ms when the job is due (now when unscheduled or invalid). */
	readonly dueAtMs: number;
};

const prepareRing = (job: OutboxDoorbellJob, nowMs: number): PreparedRing => {
	const scheduledMs =
		typeof job.scheduledAt === "string" ? Date.parse(job.scheduledAt) : NaN;
	return {
		lane:
			job.lane ??
			doorbellLaneFor({ jobType: job.jobType, payload: job.payload }),
		jobId: job.id,
		kind: job.jobType,
		workspaceId: job.workspaceId,
		enqueuedAt:
			typeof job.createdAt === "string" && job.createdAt.length > 0
				? job.createdAt
				: new Date(nowMs).toISOString(),
		dueAtMs: Number.isFinite(scheduledMs) ? scheduledMs : nowMs,
	};
};

/** clamp(⌈(scheduled_at − now) / 1 s⌉, 0, 900). */
const delaySecondsFor = (dueAtMs: number, nowMs: number): number =>
	Math.min(MAX_DELAY_SECONDS, Math.max(0, Math.ceil((dueAtMs - nowMs) / 1000)));

// ─── failure log ─────────────────────────────────────────────────────────────

let failureCount = 0;
const loggedConfigErrors = new Set<string>();

const describeError = (error: unknown) => ({
	errorName:
		error instanceof Error
			? error.name
			: typeof error === "object" && error !== null && "name" in error
				? String((error as { name: unknown }).name)
				: "Error",
	errorMessage: (error instanceof Error
		? error.message
		: typeof error === "string"
			? error
			: "unknown error"
	).slice(0, MAX_LOGGED_MESSAGE_CHARS),
});

const logFailure = (
	reason: "config" | "send" | "timeout",
	ring: Pick<PreparedRing, "lane" | "kind" | "jobId"> | null,
	error: unknown,
	merged = 1,
) => {
	failureCount += 1;
	// One JSON line per failure (ADR Q Appendix B); never the payload.
	console.log(
		JSON.stringify({
			event: QUEUE_LOG_EVENTS.doorbellFailed,
			reason,
			lane: ring?.lane ?? null,
			jobType: ring?.kind ?? null,
			jobId: ring?.jobId ?? null,
			merged,
			failures: failureCount,
			...describeError(error),
		}),
	);
};

// ─── transport (lazy) ────────────────────────────────────────────────────────

type SqsModule = typeof import("@repo/queue/sqs");
let sqsModule: Promise<SqsModule> | null = null;
const loadSqsModule = (): Promise<SqsModule> => {
	sqsModule ??= import("@repo/queue/sqs").catch((error: unknown) => {
		sqsModule = null; // retry the import on the next ring
		throw error;
	});
	return sqsModule;
};

/** One transport per (region, credentials source, timeout). */
const transports = new Map<string, SqsTransport>();

type SendTarget = {
	readonly url: string;
	readonly transport: SqsTransport;
};

/**
 * SQS: one attempt per send. The ring's deadline is the bound, and a lost
 * doorbell costs only latency (the worker's sweep finds the row).
 */
const SQS_MAX_ATTEMPTS = 1;
/**
 * STS (Vercel OIDC role exchange on the first send of a cold function): two
 * attempts of at most the ring timeout each. The ring stops waiting at its
 * deadline; a late exchange finishes in the background and the SDK caches the
 * session for the next ring.
 */
const STS_MAX_ATTEMPTS = 2;

class DoorbellConfigError extends Error {
	override name = "DoorbellConfigError";
}

/** Config errors are thrown as QueueConfigError/DoorbellConfigError, send errors otherwise. */
const isConfigError = (error: unknown) =>
	error instanceof Error &&
	(error.name === "QueueConfigError" || error.name === "DoorbellConfigError");

const resolveSendTarget = async (
	lane: DoorbellLane,
	env: Env,
	timeoutMs: number,
): Promise<SendTarget> => {
	const template = (env.OUTBOX_DOORBELL_QUEUE_URL_TEMPLATE ?? "").trim();
	if (!template) {
		throw new DoorbellConfigError(
			"OUTBOX_DOORBELL_QUEUE_URL_TEMPLATE is required when OUTBOX_DOORBELL=sqs.",
		);
	}
	const url = resolveDoorbellQueueUrl(template, lane);
	const { region } = parseSqsQueueUrl(url);
	const roleArn = (env.OUTBOX_DOORBELL_AWS_ROLE_ARN ?? "").trim();
	const onVercel = env.VERCEL === "1";
	// Never the SDK default chain on Vercel: only the OIDC role may sign (ADR Q §4 C2).
	if (onVercel && !roleArn) {
		throw new DoorbellConfigError(
			"OUTBOX_DOORBELL_AWS_ROLE_ARN is required on Vercel (VERCEL=1) when OUTBOX_DOORBELL=sqs.",
		);
	}
	const source = onVercel ? `oidc:${roleArn}` : "default-chain";
	const key = `${region}|${source}|${timeoutMs}`;
	let transport = transports.get(key);
	if (!transport) {
		const { createSqsTransport, resolveQueueCredentials } =
			await loadSqsModule();
		// Concurrent first rings (several lanes on a cold start) share one transport.
		const cached = transports.get(key);
		if (cached) return { url, transport: cached };
		const sdkTimeoutMs = Math.max(MIN_SDK_TIMEOUT_MS, timeoutMs);
		const credentials = resolveQueueCredentials(
			{ OUTBOX_DOORBELL_AWS_ROLE_ARN: roleArn, VERCEL: env.VERCEL },
			region,
			{ requestTimeoutMs: sdkTimeoutMs, maxAttempts: STS_MAX_ATTEMPTS },
		);
		transport = createSqsTransport({
			region,
			credentials,
			requestTimeoutMs: sdkTimeoutMs,
			maxAttempts: SQS_MAX_ATTEMPTS,
		});
		transports.set(key, transport);
	}
	return { url, transport };
};

class DoorbellTimeoutError extends Error {
	override name = "TimeoutError";
}

type Deadline = {
	readonly signal: AbortSignal;
	/** Rejects with a DoorbellTimeoutError when the ring's time is up. */
	readonly expired: Promise<never>;
	readonly clear: () => void;
};

/** One deadline per send: covers the lazy SDK load, credentials and the send. */
const startDeadline = (timeoutMs: number): Deadline => {
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const expired = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			const error = new DoorbellTimeoutError(
				`doorbell ring exceeded ${timeoutMs} ms`,
			);
			controller.abort(error);
			reject(error);
		}, timeoutMs);
	});
	expired.catch(() => undefined);
	return {
		signal: controller.signal,
		expired,
		clear: () => clearTimeout(timer),
	};
};

/** Waits for `work` until the deadline; work that settles later is never unhandled. */
const withinDeadline = <T>(
	work: Promise<T>,
	deadline: Deadline,
): Promise<T> => {
	work.catch(() => undefined);
	return Promise.race([work, deadline.expired]);
};

const logConfigErrorOnce = (
	env: Env,
	head: PreparedRing,
	error: unknown,
	merged: number,
) => {
	const fingerprint = [
		env.OUTBOX_DOORBELL_QUEUE_URL_TEMPLATE ?? "",
		env.OUTBOX_DOORBELL_AWS_ROLE_ARN ?? "",
		env.VERCEL ?? "",
	].join("\u0000");
	if (loggedConfigErrors.has(fingerprint)) return;
	loggedConfigErrors.add(fingerprint);
	logFailure("config", head, error, merged);
};

/**
 * One SQS message for a merged group: the earliest-due job represents the
 * lane. Everything (lazy SDK load, STS exchange, send) is bounded by
 * OUTBOX_DOORBELL_TIMEOUT_MS; the AbortSignal also cancels the SDK request.
 */
const sendGroup = async (
	lane: DoorbellLane,
	group: readonly PreparedRing[],
): Promise<void> => {
	const nowMs = Date.now();
	let head = group[0];
	for (const ring of group) {
		if (head === undefined || ring.dueAtMs < head.dueAtMs) head = ring;
	}
	if (head === undefined) return;
	const env = process.env;
	const timeoutMs = resolveTimeoutMs(env);
	const deadline = startDeadline(timeoutMs);
	const failed = (error: unknown) =>
		logFailure(
			error instanceof DoorbellTimeoutError ? "timeout" : "send",
			head,
			error,
			group.length,
		);
	try {
		let target: SendTarget;
		try {
			target = await withinDeadline(
				resolveSendTarget(lane, env, timeoutMs),
				deadline,
			);
		} catch (error) {
			if (isConfigError(error))
				logConfigErrorOnce(env, head, error, group.length);
			else failed(error);
			return;
		}
		const message: DoorbellMessage = {
			jobId: head.jobId,
			kind: head.kind,
			lane,
			workspaceId: head.workspaceId,
			enqueuedAt: head.enqueuedAt,
		};
		try {
			await withinDeadline(
				target.transport.send(target.url, JSON.stringify(message), {
					delaySeconds: delaySecondsFor(head.dueAtMs, nowMs),
					signal: deadline.signal,
				}),
				deadline,
			);
		} catch (error) {
			failed(error);
		}
	} finally {
		deadline.clear();
	}
};

// ─── single flight per lane ──────────────────────────────────────────────────

type TrailingGroup = {
	readonly rings: PreparedRing[];
	readonly done: Promise<void>;
	readonly resolve: () => void;
};
type LaneState = {
	inFlight: Promise<void> | null;
	trailing: TrailingGroup | null;
};
const laneStates = new Map<DoorbellLane, LaneState>();

const runLane = (
	lane: DoorbellLane,
	state: LaneState,
	rings: readonly PreparedRing[],
): Promise<void> => {
	const current = sendGroup(lane, rings)
		.catch(() => undefined)
		.then(() => {
			const trailing = state.trailing;
			state.trailing = null;
			if (!trailing) {
				state.inFlight = null;
				return;
			}
			// The trailing group becomes the lane's single in-flight send.
			void runLane(lane, state, trailing.rings).then(trailing.resolve);
		});
	state.inFlight = current;
	return current;
};

const ringLane = (
	lane: DoorbellLane,
	rings: readonly PreparedRing[],
): Promise<void> => {
	let state = laneStates.get(lane);
	if (!state) {
		state = { inFlight: null, trailing: null };
		laneStates.set(lane, state);
	}
	if (!state.inFlight) return runLane(lane, state, rings);
	if (!state.trailing) {
		let resolve: () => void = () => undefined;
		const done = new Promise<void>((settle) => {
			resolve = settle;
		});
		state.trailing = { rings: [], done, resolve };
	}
	state.trailing.rings.push(...rings);
	return state.trailing.done;
};

// ─── public API ──────────────────────────────────────────────────────────────

const isNonEmptyString = (value: unknown): value is string =>
	typeof value === "string" && value.length > 0;

/**
 * Rings one doorbell per lane for jobs whose write has committed. Resolves when
 * the sends covering these jobs finished; never rejects.
 */
export const ringOutboxDoorbells = async (
	jobs: readonly OutboxDoorbellJob[],
): Promise<void> => {
	if (!isOutboxDoorbellEnabled()) return;
	try {
		const nowMs = Date.now();
		const byLane = new Map<DoorbellLane, PreparedRing[]>();
		for (const job of jobs) {
			if (
				!isNonEmptyString(job?.id) ||
				!isNonEmptyString(job.jobType) ||
				!isNonEmptyString(job.workspaceId)
			) {
				continue; // nothing committed to ring for
			}
			const ring = prepareRing(job, nowMs);
			const list = byLane.get(ring.lane);
			if (list) list.push(ring);
			else byLane.set(ring.lane, [ring]);
		}
		await Promise.all(
			[...byLane].map(([lane, rings]) => ringLane(lane, rings)),
		);
	} catch (error) {
		logFailure("send", null, error);
	}
};

export const ringOutboxDoorbell = (job: OutboxDoorbellJob): Promise<void> =>
	ringOutboxDoorbells([job]);

/** Maps `outbox_jobs` rows (OUTBOX_DOORBELL_JOB_COLUMNS or `*`) to doorbell jobs. */
export const outboxDoorbellJobsFromRows = (
	rows: unknown,
): OutboxDoorbellJob[] => {
	const list: unknown[] = Array.isArray(rows)
		? rows
		: rows !== null && typeof rows === "object"
			? [rows]
			: [];
	return list.flatMap((row) => {
		if (row === null || typeof row !== "object") return [];
		const record = row as Record<string, unknown>;
		if (
			!isNonEmptyString(record.id) ||
			!isNonEmptyString(record.job_type) ||
			!isNonEmptyString(record.workspace_id)
		) {
			return [];
		}
		return [
			{
				id: record.id,
				jobType: record.job_type,
				workspaceId: record.workspace_id,
				payload: record.payload,
				scheduledAt:
					typeof record.scheduled_at === "string" ? record.scheduled_at : null,
				createdAt:
					typeof record.created_at === "string" ? record.created_at : null,
			},
		];
	});
};

/** Rings the rows an insert/upsert returned; an ignored duplicate returns none and rings nothing. */
export const ringOutboxDoorbellsForRows = (rows: unknown): Promise<void> =>
	ringOutboxDoorbells(outboxDoorbellJobsFromRows(rows));

/**
 * `accept_message_draft_for_dispatch` enqueues `message.dispatch` inside its
 * transaction and returns `outbox_job_id`; ring it once the RPC returned
 * `accepted` (operator draft sends are freeform, i.e. the realtime lane).
 * Other actions (already_accepted, send_blocked, …) ring nothing.
 */
export const ringAcceptedDraftDispatchDoorbell = (
	rpcResult: unknown,
	workspaceId: string,
): Promise<void> => {
	const row =
		rpcResult !== null && typeof rpcResult === "object"
			? (rpcResult as Record<string, unknown>)
			: null;
	if (row?.action !== "accepted" || !isNonEmptyString(row.outbox_job_id)) {
		return Promise.resolve();
	}
	return ringOutboxDoorbell({
		id: row.outbox_job_id,
		jobType: "message.dispatch",
		workspaceId,
		lane: "realtime",
	});
};

/**
 * For writes that return no row (insert without `.select`): after the write
 * succeeded, loads the job by its dedupe key and rings it. Only queries while
 * the doorbell is on; a failed write (duplicate included) rings nothing.
 */
export const ringOutboxDoorbellByDedupeKey = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly dedupeKey: string;
		readonly writeError?: unknown;
	},
): Promise<void> => {
	if (!isOutboxDoorbellEnabled() || input.writeError) return;
	try {
		const result = await admin
			.from("outbox_jobs")
			.select(OUTBOX_DOORBELL_JOB_COLUMNS)
			.eq("workspace_id", input.workspaceId)
			.eq("dedupe_key", input.dedupeKey)
			.maybeSingle();
		if (result.error) {
			logFailure("send", null, new Error(result.error.message));
			return;
		}
		await ringOutboxDoorbellsForRows(result.data);
	} catch (error) {
		logFailure("send", null, error);
	}
};

/** Test hook: forget cached transports, lane state and once-only logs. */
export const resetOutboxDoorbellForTests = (): void => {
	laneStates.clear();
	transports.clear();
	loggedConfigErrors.clear();
	sqsModule = null;
	failureCount = 0;
};
