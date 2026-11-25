/**
 * Change relay (BORD-1111, impl/adr/rt.md §4.3): publishes committed
 * `realtime_changes` rows to AppSync Events, in seq order, under a short
 * per-workspace lease, then advances the publish cursor.
 *
 * Post-commit rules shared with Q (q.md §4 C2): call only after the write
 * resolved, never inside a transaction; best-effort (never throws, bounded,
 * logged as name + message and counted); zero AWS work when
 * REALTIME_BACKEND is unset or `supabase` (no import, no client, no
 * credential lookup, no DB call). The DB row is the truth: a missed or
 * failed flush is picked up by the next flush of the workspace or by the
 * worker sweep, and clients fill seq gaps through the catch-up route.
 *
 * Database access goes only through the injected supabase-js client (`db`)
 * and the RT-1 RPCs; `@repo/database` is not imported (it would be a cycle).
 */
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import {
	parseRealtimeChange,
	REALTIME_CHANNEL_KEY_PATTERN,
	REALTIME_UUID_PATTERN,
	type RealtimeChange,
	type RealtimeSignal,
	realtimePublishesToAppSync,
	resolveRealtimeBackend,
	workspaceChannelPath,
} from "../v2/contract";
import {
	type AppSyncPublisher,
	createAppSyncPublisherFromEnv,
} from "./appsync-publisher";
import { resetRealtimeCredentialsForTests } from "./credentials";
import {
	type RealtimeEnvSource,
	type RealtimeServerEnv,
	readRealtimeServerEnv,
} from "./env";
import {
	buildRealtimeChangesFrames,
	buildRealtimeSignalFrame,
	serializeRealtimeFrame,
} from "./frames";
import { resetSignedAwsFetchForTests } from "./signed-fetch";

// ---------------------------------------------------------------------------
// Database seam (a supabase-js client satisfies it)
// ---------------------------------------------------------------------------

export type RealtimeRpcError = {
	readonly message: string;
	readonly code?: string | null;
};

export type RealtimeRpcResult = {
	readonly data: unknown;
	readonly error: RealtimeRpcError | null;
};

/** The slice of a (service-role) supabase-js client the relay uses. */
export type RealtimeRelayDb = {
	rpc(
		fn: string,
		args?: Record<string, unknown>,
	): PromiseLike<RealtimeRpcResult>;
};

// ---------------------------------------------------------------------------
// Tunables
// ---------------------------------------------------------------------------

export const REALTIME_RELAY_LEASE_SECONDS = 15;
/** RT-1 clamps the claim's p_limit to 1..500, so the relay never asks for more. */
export const REALTIME_RELAY_BATCH_LIMIT = 500;
export const REALTIME_RELAY_MAX_ROUNDS = 4;
/** One flush plus at most three trailing flushes per scheduled flight. */
export const REALTIME_FLUSH_MAX_PASSES = 4;
export const REALTIME_FLUSH_BUSY_RETRIES = 2;
/** Busy retry delay: 250 ms ± 50 ms jitter. */
export const REALTIME_FLUSH_BUSY_DELAY_MS = 250;
/** A whole flight (all passes and retries; producer or sweep) or one signal never runs longer. */
export const REALTIME_FLUSH_BUDGET_MS = 10_000;
/** The sweep starts no new flush after this long (each flush has its own budget). */
export const REALTIME_SWEEP_BUDGET_MS = 25_000;

// ---------------------------------------------------------------------------
// Runtime seams, stats, logging
// ---------------------------------------------------------------------------

export type RealtimeRelayRuntime = {
	readonly sleep: (ms: number) => Promise<void>;
	readonly random: () => number;
	readonly now: () => number;
	readonly flushBudgetMs: number;
	readonly createPublisher: (env: RealtimeServerEnv) => AppSyncPublisher;
};

let sharedPublisher:
	| { readonly signature: string; readonly publisher: AppSyncPublisher }
	| undefined;

const getSharedPublisher = (env: RealtimeServerEnv): AppSyncPublisher => {
	const signature = [
		env.httpDomain,
		env.region,
		env.roleArn,
		env.onVercel,
		env.publishTimeoutMs,
	].join("|");
	if (sharedPublisher?.signature === signature)
		return sharedPublisher.publisher;
	const publisher = createAppSyncPublisherFromEnv(env);
	sharedPublisher = { signature, publisher };
	return publisher;
};

const defaultRuntime: RealtimeRelayRuntime = {
	sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
	random: Math.random,
	now: Date.now,
	flushBudgetMs: REALTIME_FLUSH_BUDGET_MS,
	createPublisher: getSharedPublisher,
};

let runtime: RealtimeRelayRuntime = defaultRuntime;

export type RealtimeRelayStats = {
	scheduled: number;
	coalesced: number;
	flushes: number;
	published: number;
	idle: number;
	busy: number;
	errors: number;
	timeouts: number;
	changes: number;
	frames: number;
	signals: number;
	signalErrors: number;
};

const zeroStats = (): RealtimeRelayStats => ({
	scheduled: 0,
	coalesced: 0,
	flushes: 0,
	published: 0,
	idle: 0,
	busy: 0,
	errors: 0,
	timeouts: 0,
	changes: 0,
	frames: 0,
	signals: 0,
	signalErrors: 0,
});

const stats = zeroStats();

/** In-process counters (for logs/metrics and tests). */
export const getRealtimeRelayStats = (): Readonly<RealtimeRelayStats> => ({
	...stats,
});

const describeError = (error: unknown): string =>
	error instanceof Error ? `${error.name}: ${error.message}` : "unknown error";

/** One line per event: a tag plus JSON of ids, reasons and error name + message. */
const logRelay = (
	event: string,
	fields: Record<string, string | number | undefined>,
): void => {
	console.error(`[realtime] ${event}`, JSON.stringify(fields));
};

const safeWorkspaceId = (workspaceId: unknown): string =>
	typeof workspaceId === "string" && REALTIME_UUID_PATTERN.test(workspaceId)
		? workspaceId
		: "invalid";

export class RealtimeRelayTimeoutError extends Error {
	override readonly name = "TimeoutError";
}

/**
 * Races `work` against a deadline. At the deadline it also aborts
 * `controller`, so the abandoned work stops at its next step.
 */
const withBudget = <T>(
	work: Promise<T>,
	ms: number,
	controller?: AbortController,
): Promise<T> => {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const deadline = new Promise<never>((_resolve, reject) => {
		timer = setTimeout(() => {
			controller?.abort();
			reject(new RealtimeRelayTimeoutError(`exceeded its ${ms} ms budget`));
		}, ms);
		(timer as { unref?: () => void }).unref?.();
	});
	return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
};

const REQUEST_CONTEXT = Symbol.for("@vercel/request-context");

type RequestContextAccessor = {
	get?: () => { waitUntil?: (promise: Promise<unknown>) => void } | undefined;
};

/** `@vercel/functions` waitUntil mechanism; a no-op outside a Vercel request. */
const registerWithWaitUntil = (promise: Promise<unknown>): void => {
	try {
		const accessor = (
			globalThis as Record<symbol, RequestContextAccessor | undefined>
		)[REQUEST_CONTEXT];
		accessor?.get?.()?.waitUntil?.(promise);
	} catch {
		// No usable request context: the promise still runs in the background.
	}
};

const background = new Set<Promise<void>>();

const track = (promise: Promise<void>): void => {
	background.add(promise);
	const forget = () => {
		background.delete(promise);
	};
	promise.then(forget, forget);
};

/** Resolves once every scheduled flush and signal of this process settled. */
export const realtimeRelayIdle = async (): Promise<void> => {
	while (background.size > 0) {
		await Promise.allSettled([...background]);
	}
};

let processOwner: string | undefined;

/** Lease owner for this process: `<host>:<pid>:<random>`. */
export const getRealtimeRelayOwner = (): string => {
	if (!processOwner) {
		let host = "host";
		try {
			host =
				hostname()
					.replace(/[^A-Za-z0-9.-]/g, "")
					.slice(0, 48) || host;
		} catch {
			// keep the placeholder
		}
		const random = randomUUID().replace(/-/g, "").slice(0, 12);
		processOwner = `${host}:${process.pid}:${random}`;
	}
	return processOwner;
};

// ---------------------------------------------------------------------------
// RPC helpers
// ---------------------------------------------------------------------------

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const firstRow = (data: unknown): unknown =>
	Array.isArray(data) ? data[0] : data;

const rpcFailure = (fn: string, error: RealtimeRpcError): Error =>
	Object.assign(
		new Error(`${fn}: ${error.code ? `${error.code} ` : ""}${error.message}`),
		{ name: "RealtimeRpcError" },
	);

/**
 * The workspace's current channel key, read for every signal: a cached key
 * would outlive a rotation (ADR RT §4.5) in every process that did not run
 * the flush, and signals are rare (a few per connector draft run).
 */
const lookupChannelKey = async (
	workspaceId: string,
	db: RealtimeRelayDb,
): Promise<string> => {
	const { data, error } = await db.rpc("realtime_ensure_workspace_state", {
		p_workspace_id: workspaceId,
	});
	if (error) throw rpcFailure("realtime_ensure_workspace_state", error);
	const row = firstRow(data);
	const key = isPlainObject(row) ? row.channel_key : undefined;
	if (typeof key !== "string" || !REALTIME_CHANNEL_KEY_PATTERN.test(key)) {
		throw new Error(
			"realtime_ensure_workspace_state returned no valid channel_key",
		);
	}
	return key;
};

// ---------------------------------------------------------------------------
// flushWorkspaceChanges
// ---------------------------------------------------------------------------

export type RealtimeRelayErrorReason =
	| "invalid_workspace"
	| "claim_failed"
	| "bad_claim"
	| "invalid_change"
	| "publish_failed"
	| "complete_failed"
	| "lease_lost"
	/** The caller's budget expired (FlushWorkspaceOptions.signal). */
	| "aborted"
	| "unexpected";

export type FlushWorkspaceOptions = {
	readonly db: RealtimeRelayDb;
	readonly publisher: AppSyncPublisher;
	readonly workspaceId: string;
	readonly owner: string;
	readonly leaseSeconds?: number;
	readonly batchLimit?: number;
	readonly maxRounds?: number;
	/**
	 * Aborted when the caller's budget expired: the flush claims, publishes,
	 * completes and releases nothing more, whatever the step in flight at the
	 * deadline returns, and leaves the lease alone (a newer flush of this
	 * process may hold it under the same owner by then; it expires on its
	 * own). Only a complete or release RPC already in flight at the deadline
	 * still lands. The caller counts the timeout, so the abandoned flush is
	 * not counted again as an error.
	 */
	readonly signal?: AbortSignal;
};

export type FlushWorkspaceResult =
	| { readonly status: "busy" }
	| { readonly status: "idle" }
	| {
			readonly status: "published";
			readonly publishedSeq: number;
			readonly changes: number;
			readonly frames: number;
			readonly rounds: number;
			/** The round limit stopped a run of full batches. */
			readonly more: boolean;
	  }
	| {
			readonly status: "error";
			readonly reason: RealtimeRelayErrorReason;
			/** Changes published (and completed) by earlier rounds. */
			readonly changes: number;
	  };

class RelayStepError extends Error {
	override readonly name = "RelayStepError";
	constructor(
		readonly reason: RealtimeRelayErrorReason,
		readonly detail?: unknown,
	) {
		super(reason);
	}
}

const clampInt = (
	value: number | undefined,
	fallback: number,
	min: number,
	max: number,
): number =>
	typeof value === "number" && Number.isFinite(value)
		? Math.min(max, Math.max(min, Math.trunc(value)))
		: fallback;

const toSeqNumber = (value: unknown): number | null => {
	const number =
		typeof value === "string" && /^-?\d{1,16}$/.test(value)
			? Number(value)
			: value;
	return typeof number === "number" && Number.isSafeInteger(number)
		? number
		: null;
};

type ClaimedBatch = {
	readonly acquired: boolean;
	readonly publishedSeq: number;
	readonly channelKey: string | null;
	readonly previousChannelKey: string | null;
	readonly changes: readonly unknown[];
};

const parseClaim = (data: unknown): ClaimedBatch | null => {
	const row = firstRow(data);
	if (!isPlainObject(row) || typeof row.acquired !== "boolean") return null;
	const publishedSeq = toSeqNumber(row.published_seq ?? 0);
	const changes = row.changes ?? [];
	if (publishedSeq === null || !Array.isArray(changes)) return null;
	return {
		acquired: row.acquired,
		publishedSeq,
		channelKey: typeof row.channel_key === "string" ? row.channel_key : null,
		previousChannelKey:
			typeof row.previous_channel_key === "string"
				? row.previous_channel_key
				: null,
		changes,
	};
};

const releaseLease = async (
	db: RealtimeRelayDb,
	workspaceId: string,
	owner: string,
): Promise<void> => {
	try {
		const { error } = await db.rpc("realtime_release_publish", {
			p_workspace_id: workspaceId,
			p_owner: owner,
		});
		if (error) throw rpcFailure("realtime_release_publish", error);
	} catch (error) {
		// The lease expires on its own (lease_seconds); log and move on.
		logRelay("relay.release_failed", {
			workspaceId,
			error: describeError(error),
		});
	}
};

/** Validates a claimed batch: contract shape, strictly after the cursor. */
const parseClaimedChanges = (batch: ClaimedBatch): RealtimeChange[] => {
	const changes: RealtimeChange[] = [];
	let previousSeq = batch.publishedSeq;
	for (const raw of batch.changes) {
		const change = parseRealtimeChange(raw);
		if (!change) {
			const seq = isPlainObject(raw) ? toSeqNumber(raw.seq) : null;
			throw new RelayStepError(
				"invalid_change",
				new Error(`change seq ${seq ?? "?"} does not match contract v2`),
			);
		}
		if (change.seq <= previousSeq) {
			throw new RelayStepError(
				"invalid_change",
				new Error(`change seq ${change.seq} is not after seq ${previousSeq}`),
			);
		}
		changes.push(change);
		previousSeq = change.seq;
	}
	return changes;
};

/** Publishes one claimed batch; returns the number of frames on the current channel. */
const publishBatch = async (
	publisher: AppSyncPublisher,
	workspaceId: string,
	batch: ClaimedBatch,
	changes: readonly RealtimeChange[],
): Promise<number> => {
	const channelKey = batch.channelKey;
	if (!channelKey || !REALTIME_CHANNEL_KEY_PATTERN.test(channelKey)) {
		throw new RelayStepError(
			"bad_claim",
			new Error("claim returned no valid channel_key"),
		);
	}
	let frames: ReturnType<typeof buildRealtimeChangesFrames>;
	try {
		frames = buildRealtimeChangesFrames(workspaceId, changes);
	} catch (error) {
		throw new RelayStepError("invalid_change", error);
	}
	try {
		await publisher.publish(
			workspaceChannelPath(workspaceId, channelKey),
			frames.map(serializeRealtimeFrame),
		);
		// Members still on the previous channel learn about the rotation there
		// (and only that: nothing else is published to an old channel).
		const rotations = changes.filter((c) => c.type === "channel.rotated");
		const previousKey = batch.previousChannelKey;
		if (rotations.length > 0) {
			if (
				previousKey &&
				previousKey !== channelKey &&
				REALTIME_CHANNEL_KEY_PATTERN.test(previousKey)
			) {
				await publisher.publish(
					workspaceChannelPath(workspaceId, previousKey),
					rotations.map((change) =>
						serializeRealtimeFrame(
							buildRealtimeChangesFrames(workspaceId, [change])[0],
						),
					),
				);
			} else {
				logRelay("relay.rotation_without_previous_channel", {
					workspaceId,
					seq: rotations[0].seq,
				});
			}
		}
	} catch (error) {
		throw new RelayStepError("publish_failed", error);
	}
	return frames.length;
};

/**
 * Claim → publish frames in seq order → complete, looping while full
 * batches come back (≤ maxRounds). Not acquired ⇒ busy; empty ⇒ release +
 * idle; any error ⇒ release (the cursor stays) + error. Never throws.
 */
export const flushWorkspaceChanges = async (
	options: FlushWorkspaceOptions,
): Promise<FlushWorkspaceResult> => {
	const { db, publisher, workspaceId, owner } = options;
	const leaseSeconds = clampInt(
		options.leaseSeconds,
		REALTIME_RELAY_LEASE_SECONDS,
		1,
		300,
	);
	const batchLimit = clampInt(
		options.batchLimit,
		REALTIME_RELAY_BATCH_LIMIT,
		1,
		REALTIME_RELAY_BATCH_LIMIT,
	);
	const maxRounds = clampInt(
		options.maxRounds,
		REALTIME_RELAY_MAX_ROUNDS,
		1,
		20,
	);
	stats.flushes += 1;
	let rounds = 0;
	let published = 0;
	let frames = 0;
	let publishedSeq = 0;
	const done = (more: boolean): FlushWorkspaceResult => {
		stats.published += 1;
		stats.changes += published;
		stats.frames += frames;
		return {
			status: "published",
			publishedSeq,
			changes: published,
			frames,
			rounds,
			more,
		};
	};
	if (!REALTIME_UUID_PATTERN.test(workspaceId)) {
		stats.errors += 1;
		logRelay("relay.flush_failed", { reason: "invalid_workspace" });
		return { status: "error", reason: "invalid_workspace", changes: 0 };
	}
	const stopIfAborted = () => {
		if (options.signal?.aborted) throw new RelayStepError("aborted");
	};
	try {
		while (rounds < maxRounds) {
			stopIfAborted();
			const claim = await db.rpc("realtime_claim_publish_batch", {
				p_workspace_id: workspaceId,
				p_owner: owner,
				p_lease_seconds: leaseSeconds,
				p_limit: batchLimit,
			});
			if (claim.error) {
				throw new RelayStepError(
					"claim_failed",
					rpcFailure("realtime_claim_publish_batch", claim.error),
				);
			}
			const batch = parseClaim(claim.data);
			if (!batch) {
				throw new RelayStepError(
					"bad_claim",
					new Error("claim response does not match the RPC contract"),
				);
			}
			if (!batch.acquired) {
				if (rounds > 0) return done(false);
				stats.busy += 1;
				return { status: "busy" };
			}
			rounds += 1;
			if (batch.changes.length === 0) {
				// A claim in flight at the budget can return empty after a newer
				// flight of this process re-entered the shared-owner lease: this
				// release would clear that lease.
				stopIfAborted();
				await releaseLease(db, workspaceId, owner);
				if (rounds > 1) return done(false);
				stats.idle += 1;
				return { status: "idle" };
			}
			const changes = parseClaimedChanges(batch);
			const lastSeq = changes[changes.length - 1].seq;
			stopIfAborted();
			const roundFrames = await publishBatch(
				publisher,
				workspaceId,
				batch,
				changes,
			);
			// Past the budget even a finished publish is not completed. The owner
			// is per process, so a newer flight of this workspace may have
			// re-entered the lease by now: this complete would clear that lease,
			// and the newer flight would lose its own complete and re-send. The
			// newer flight re-sends these changes instead (duplicates, which
			// clients drop by seq; never a loss).
			stopIfAborted();
			const completed = await db.rpc("realtime_complete_publish", {
				p_workspace_id: workspaceId,
				p_owner: owner,
				p_published_seq: lastSeq,
			});
			if (completed.error) {
				throw new RelayStepError(
					"complete_failed",
					rpcFailure("realtime_complete_publish", completed.error),
				);
			}
			const cursor = toSeqNumber(firstRow(completed.data));
			if (cursor === null) {
				throw new RelayStepError(
					"complete_failed",
					new Error("realtime_complete_publish returned no seq"),
				);
			}
			if (cursor < 0) throw new RelayStepError("lease_lost");
			published += changes.length;
			frames += roundFrames;
			publishedSeq = lastSeq;
			if (batch.changes.length < batchLimit) return done(false);
		}
		return done(true);
	} catch (error) {
		const reason =
			error instanceof RelayStepError ? error.reason : "unexpected";
		const detail =
			error instanceof RelayStepError ? (error.detail ?? error) : error;
		// Aborted, whatever the step in flight at the budget returned (a late
		// publish_failed, claim_failed, …): a newer flight may hold the
		// shared-owner lease, and the flight's timeout is its one error
		// (runFlight). That step's reason is still logged.
		if (!options.signal?.aborted) {
			await releaseLease(db, workspaceId, owner);
			stats.errors += 1;
		}
		stats.changes += published;
		logRelay("relay.flush_failed", {
			workspaceId,
			reason,
			round: rounds,
			error: describeError(detail),
		});
		return { status: "error", reason, changes: published };
	}
};

// ---------------------------------------------------------------------------
// Flights (one flush per workspace per process) and scheduleRealtimeFlush
// ---------------------------------------------------------------------------

type Flight = { dirty: boolean; done: Promise<void> };

/**
 * One entry per workspace with a flush running in this process, whoever
 * started it (a producer or the sweep), so one process never runs two flushes
 * of a workspace at once. An entry is deleted when its flight settles or at
 * its budget: the map only holds workspaces that are flushing right now.
 */
const flights = new Map<string, Flight>();

type FlightTarget = {
	readonly db: RealtimeRelayDb;
	readonly publisher: AppSyncPublisher;
	readonly owner: string;
	/** Producers retry a lease held elsewhere; the sweep moves on. */
	readonly retryBusy: boolean;
};

const flushWithBusyRetries = async (
	options: FlushWorkspaceOptions,
): Promise<FlushWorkspaceResult> => {
	let result: FlushWorkspaceResult = { status: "busy" };
	for (let attempt = 0; attempt <= REALTIME_FLUSH_BUSY_RETRIES; attempt += 1) {
		if (attempt > 0) {
			await runtime.sleep(
				Math.round(REALTIME_FLUSH_BUSY_DELAY_MS - 50 + runtime.random() * 100),
			);
		}
		result = await flushWorkspaceChanges(options);
		if (result.status !== "busy") return result;
	}
	return result;
};

/** One flush, then a trailing flush per dirty mark, ≤ REALTIME_FLUSH_MAX_PASSES. */
const flightPasses = async (
	workspaceId: string,
	target: FlightTarget,
	flight: Flight,
	signal: AbortSignal,
): Promise<FlushWorkspaceResult[]> => {
	const results: FlushWorkspaceResult[] = [];
	for (
		let pass = 1;
		pass <= REALTIME_FLUSH_MAX_PASSES && !signal.aborted;
		pass += 1
	) {
		flight.dirty = false;
		const options: FlushWorkspaceOptions = {
			db: target.db,
			publisher: target.publisher,
			workspaceId,
			owner: target.owner,
			signal,
		};
		const result = target.retryBusy
			? await flushWithBusyRetries(options)
			: await flushWorkspaceChanges(options);
		results.push(result);
		// Errors and a persistent lease holder are left to the worker sweep.
		if (result.status === "error" || result.status === "busy") break;
		if (result.status === "published" && result.more) flight.dirty = true;
		if (!flight.dirty) break;
	}
	return results;
};

/**
 * Runs a registered flight under the flush budget: the pass results, or null
 * when it failed or ran out of time (logged and counted). At the budget the
 * slot is freed and the flight's signal aborted, so the abandoned work stops
 * before its next claim, publish, complete or release instead of publishing
 * alongside (or clearing the lease of) the next flight of the workspace.
 */
const runFlight = async (
	workspaceId: string,
	flight: Flight,
	resolveTarget: () => FlightTarget,
): Promise<FlushWorkspaceResult[] | null> => {
	const controller = new AbortController();
	try {
		const work = (async () =>
			flightPasses(workspaceId, resolveTarget(), flight, controller.signal))();
		return await withBudget(work, runtime.flushBudgetMs, controller);
	} catch (error) {
		stats.errors += 1;
		if (error instanceof RealtimeRelayTimeoutError) stats.timeouts += 1;
		logRelay("relay.flight_failed", {
			workspaceId,
			error: describeError(error),
		});
		return null;
	} finally {
		if (flights.get(workspaceId) === flight) flights.delete(workspaceId);
	}
};

/** Registers and starts a flight; the caller checked that none is running. */
const startFlight = (
	workspaceId: string,
	resolveTarget: () => FlightTarget,
): { flight: Flight; outcome: Promise<FlushWorkspaceResult[] | null> } => {
	const flight: Flight = { dirty: false, done: Promise.resolve() };
	flights.set(workspaceId, flight);
	const outcome = runFlight(workspaceId, flight, resolveTarget);
	flight.done = outcome.then(() => undefined);
	track(flight.done);
	return { flight, outcome };
};

/**
 * Producers call this after their write resolved (the hook in
 * `broadcastEvent`). Off ⇒ returns at once. On ⇒ one flight per workspace
 * per process: a call during a flight marks it dirty, which buys exactly one
 * trailing flush; registered with Vercel's `waitUntil`. Never throws.
 */
export const scheduleRealtimeFlush = (
	workspaceId: string,
	getDb: () => RealtimeRelayDb,
	env: RealtimeEnvSource = process.env,
): void => {
	try {
		if (
			!realtimePublishesToAppSync(resolveRealtimeBackend(env.REALTIME_BACKEND))
		) {
			return;
		}
		stats.scheduled += 1;
		if (
			typeof workspaceId !== "string" ||
			!REALTIME_UUID_PATTERN.test(workspaceId)
		) {
			stats.errors += 1;
			logRelay("relay.schedule_rejected", { reason: "invalid_workspace" });
			return;
		}
		const inFlight = flights.get(workspaceId);
		if (inFlight) {
			inFlight.dirty = true;
			stats.coalesced += 1;
			registerWithWaitUntil(inFlight.done);
			return;
		}
		const { flight } = startFlight(workspaceId, () => {
			const publisher = runtime.createPublisher(readRealtimeServerEnv(env));
			return {
				publisher,
				db: getDb(),
				owner: getRealtimeRelayOwner(),
				retryBusy: true,
			};
		});
		registerWithWaitUntil(flight.done);
	} catch (error) {
		stats.errors += 1;
		logRelay("relay.schedule_failed", {
			workspaceId: safeWorkspaceId(workspaceId),
			error: describeError(error),
		});
	}
};

// ---------------------------------------------------------------------------
// publishRealtimeSignal (unsequenced, best-effort)
// ---------------------------------------------------------------------------

const sendSignal = async (
	workspaceId: string,
	signal: RealtimeSignal,
	payload: Readonly<Record<string, unknown>>,
	getDb: () => RealtimeRelayDb,
	env: RealtimeEnvSource,
): Promise<void> => {
	try {
		const work = async () => {
			const frame = buildRealtimeSignalFrame(workspaceId, signal, payload);
			const publisher = runtime.createPublisher(readRealtimeServerEnv(env));
			const channelKey = await lookupChannelKey(workspaceId, getDb());
			await publisher.publish(workspaceChannelPath(workspaceId, channelKey), [
				serializeRealtimeFrame(frame),
			]);
		};
		await withBudget(work(), runtime.flushBudgetMs);
	} catch (error) {
		stats.signalErrors += 1;
		logRelay("relay.signal_failed", {
			workspaceId: safeWorkspaceId(workspaceId),
			error: describeError(error),
		});
	}
};

/**
 * Ephemeral signal (connector-draft-run lifecycle) on the workspace channel.
 * Every member tab of the workspace receives it, so the payload is bounded
 * to the connector-draft-run envelope (known keys, scalar values, strings
 * ≤ 300 characters; frames.ts drops the rest). Off ⇒ no-op. On ⇒ the
 * channel key from `realtime_ensure_workspace_state`, looked up for every
 * signal (a rotation applies at once), then one signal frame. Never throws.
 */
export const publishRealtimeSignal = (
	workspaceId: string,
	signal: RealtimeSignal,
	payload: Readonly<Record<string, unknown>>,
	getDb: () => RealtimeRelayDb,
	env: RealtimeEnvSource = process.env,
): void => {
	try {
		if (
			!realtimePublishesToAppSync(resolveRealtimeBackend(env.REALTIME_BACKEND))
		) {
			return;
		}
		stats.signals += 1;
		const task = sendSignal(workspaceId, signal, payload, getDb, env);
		track(task);
		registerWithWaitUntil(task);
	} catch (error) {
		stats.signalErrors += 1;
		logRelay("relay.signal_failed", {
			workspaceId: safeWorkspaceId(workspaceId),
			error: describeError(error),
		});
	}
};

// ---------------------------------------------------------------------------
// runRealtimeRelaySweep (worker, every ≥ 30 s)
// ---------------------------------------------------------------------------

export type RealtimeSweepOptions = {
	readonly db: RealtimeRelayDb;
	readonly publisher?: AppSyncPublisher;
	readonly owner?: string;
	readonly limit?: number;
	readonly minAgeSeconds?: number;
	/** Used when no publisher is injected (default process.env). */
	readonly env?: RealtimeEnvSource;
	/** Stop starting new flushes after this long (default 25 s). */
	readonly budgetMs?: number;
};

export type RealtimeSweepResult = {
	readonly ok: boolean;
	readonly pending: number;
	readonly published: number;
	readonly idle: number;
	readonly busy: number;
	readonly errors: number;
	readonly changes: number;
	readonly skipped: number;
};

/**
 * Flushes every workspace with unpublished changes older than
 * `minAgeSeconds`, one after another. Without an injected publisher it is a
 * no-op while REALTIME_BACKEND is `supabase`. Never throws.
 */
export const runRealtimeRelaySweep = async (
	options: RealtimeSweepOptions,
): Promise<RealtimeSweepResult> => {
	const result = {
		ok: true,
		pending: 0,
		published: 0,
		idle: 0,
		busy: 0,
		errors: 0,
		changes: 0,
		skipped: 0,
	};
	try {
		const env = options.env ?? process.env;
		let publisher = options.publisher;
		if (!publisher) {
			if (
				!realtimePublishesToAppSync(
					resolveRealtimeBackend(env.REALTIME_BACKEND),
				)
			) {
				return result;
			}
			publisher = runtime.createPublisher(readRealtimeServerEnv(env));
		}
		const sweepPublisher: AppSyncPublisher = publisher;
		const { data, error } = await options.db.rpc(
			"realtime_pending_workspaces",
			{
				p_min_age_seconds: clampInt(options.minAgeSeconds, 2, 0, 3600),
				p_limit: clampInt(options.limit, 100, 1, 1000),
			},
		);
		if (error) throw rpcFailure("realtime_pending_workspaces", error);
		const workspaceIds = (Array.isArray(data) ? data : [])
			.map((row) => (isPlainObject(row) ? row.workspace_id : undefined))
			.filter(
				(id): id is string =>
					typeof id === "string" && REALTIME_UUID_PATTERN.test(id),
			);
		result.pending = workspaceIds.length;
		const owner = options.owner ?? getRealtimeRelayOwner();
		const budgetMs = options.budgetMs ?? REALTIME_SWEEP_BUDGET_MS;
		const started = runtime.now();
		for (const workspaceId of workspaceIds) {
			if (runtime.now() - started > budgetMs) {
				result.skipped += 1;
				continue;
			}
			const inFlight = flights.get(workspaceId);
			if (inFlight) {
				// A flush of this process is on it: buy it a trailing pass.
				inFlight.dirty = true;
				result.busy += 1;
				continue;
			}
			// Registered like a producer flight: a producer call during this flush
			// marks it dirty (one trailing pass) instead of starting a second,
			// concurrent flush of the workspace. Bounded by the flush budget.
			const passes = await startFlight(workspaceId, () => ({
				db: options.db,
				publisher: sweepPublisher,
				owner,
				retryBusy: false,
			})).outcome;
			if (passes === null) {
				result.errors += 1;
				continue;
			}
			for (const pass of passes) {
				if (pass.status === "published" || pass.status === "error") {
					result.changes += pass.changes;
				}
			}
			if (passes.some((pass) => pass.status === "error")) {
				result.errors += 1;
			} else if (passes.some((pass) => pass.status === "published")) {
				result.published += 1;
			} else if (passes[0]?.status === "busy") {
				result.busy += 1;
			} else {
				result.idle += 1;
			}
		}
	} catch (error) {
		result.ok = false;
		logRelay("relay.sweep_failed", { error: describeError(error) });
	}
	return result;
};

// ---------------------------------------------------------------------------
// Test seams
// ---------------------------------------------------------------------------

export const setRealtimeRelayRuntimeForTests = (
	overrides: Partial<RealtimeRelayRuntime>,
): void => {
	runtime = { ...runtime, ...overrides };
};

/** Forgets flights, counters, runtime overrides and shared clients. */
export const resetRealtimeRelayForTests = (): void => {
	flights.clear();
	background.clear();
	Object.assign(stats, zeroStats());
	runtime = defaultRuntime;
	sharedPublisher = undefined;
	resetRealtimeCredentialsForTests();
	resetSignedAwsFetchForTests();
};
