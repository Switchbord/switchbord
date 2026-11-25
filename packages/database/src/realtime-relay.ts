/**
 * BORD-1102 (ADR RT §4.4, PR RT-3): binds the AppSync realtime relay in
 * `@repo/realtime/server` to the service-role client for app, api and worker,
 * and serves the catch-up and ticket routes.
 *
 * REALTIME_BACKEND unset / `supabase` (the default): every function here
 * returns at once. No `@repo/realtime` module is evaluated (the backend check
 * below is a local, parity-tested copy of the contract's resolver), no client
 * is built, no RPC or fetch is made. `appsync` / `both`: `@repo/realtime/server`
 * and the v2 contract are imported lazily, inside the flag branch.
 *
 * Post-commit rules (q.md §4 C2): producers call these only after their write
 * resolved; every function is best-effort, bounded by the relay and never
 * throws. Logs carry names, counts and reasons only (no payloads, keys or
 * tickets).
 */
import { createPrivateKey, type KeyObject } from "node:crypto";
import type { AppSyncPublisher } from "@repo/realtime/server";
import type {
	RealtimeCatchUpResponse,
	RealtimeChange,
	RealtimeSignal,
	RealtimeTicketResponse,
} from "@repo/realtime/v2";
import { createAdminClient } from "./admin-client";
import {
	CONNECTOR_DRAFT_RUN_COMPLETED,
	CONNECTOR_DRAFT_RUN_FAILED,
	CONNECTOR_DRAFT_RUN_STARTED,
} from "./broadcast-events";

type RealtimeServerModule = typeof import("@repo/realtime/server");
type RealtimeContractModule = typeof import("@repo/realtime/v2");
type EnvSource = Readonly<Record<string, string | undefined>>;

/** The slice of a service-role supabase-js client these wrappers use. */
export type RealtimeRpcClient = {
	rpc(
		fn: string,
		args?: Record<string, unknown>,
	): PromiseLike<{
		readonly data: unknown;
		readonly error: { readonly message: string } | null;
	}>;
};

// ---------------------------------------------------------------------------
// Flags and constants (local copies of the contract, parity-tested)
// ---------------------------------------------------------------------------

export type ServerRealtimeBackend = "supabase" | "appsync" | "both";

/** Same rule as `resolveRealtimeBackend` (contract.ts): only `appsync`/`both`. */
export const resolveServerRealtimeBackend = (
	env: EnvSource = process.env,
): ServerRealtimeBackend => {
	const value = env.REALTIME_BACKEND?.trim().toLowerCase();
	return value === "appsync" || value === "both" ? value : "supabase";
};

/** True when the AppSync relay runs (`appsync` or `both`). */
export const isRealtimeRelayEnabled = (env: EnvSource = process.env) =>
	resolveServerRealtimeBackend(env) !== "supabase";

export const REALTIME_SWEEP_MIN_MS = 30_000;
export const REALTIME_SWEEP_MAX_MS = 3_600_000;
export const REALTIME_PRUNE_INTERVAL_MS = 3_600_000;
export const REALTIME_PRUNE_OLDER_THAN = "7 days";
export const REALTIME_PRUNE_LIMIT = 10_000;
export const REALTIME_CATCH_UP_LIMIT_DEFAULT = 200;
export const REALTIME_CATCH_UP_LIMIT_MAX = 500;
export const REALTIME_SIGNAL_EVENTS: readonly string[] = [
	CONNECTOR_DRAFT_RUN_STARTED,
	CONNECTOR_DRAFT_RUN_COMPLETED,
	CONNECTOR_DRAFT_RUN_FAILED,
];

/** REALTIME_SWEEP_INTERVAL_MS: default and minimum 30 s, at most 1 h. */
export const resolveRealtimeSweepIntervalMs = (
	env: EnvSource = process.env,
): number => {
	const raw = env.REALTIME_SWEEP_INTERVAL_MS?.trim() ?? "";
	if (!/^\d{1,15}$/.test(raw)) return REALTIME_SWEEP_MIN_MS;
	return Math.min(
		REALTIME_SWEEP_MAX_MS,
		Math.max(REALTIME_SWEEP_MIN_MS, Number.parseInt(raw, 10)),
	);
};

// ---------------------------------------------------------------------------
// Lazy modules (only ever loaded inside a flag-on branch)
// ---------------------------------------------------------------------------

type ModuleLoaders = {
	server: () => Promise<RealtimeServerModule>;
	contract: () => Promise<RealtimeContractModule>;
};

const defaultLoaders: ModuleLoaders = {
	server: () => import("@repo/realtime/server"),
	contract: () => import("@repo/realtime/v2"),
};

let loaders: ModuleLoaders = defaultLoaders;
let serverModule: Promise<RealtimeServerModule> | undefined;
let contractModule: Promise<RealtimeContractModule> | undefined;

const loadRealtimeServer = (): Promise<RealtimeServerModule> => {
	serverModule ??= loaders.server().catch((error: unknown) => {
		serverModule = undefined;
		throw error;
	});
	return serverModule;
};

const loadRealtimeContract = (): Promise<RealtimeContractModule> => {
	contractModule ??= loaders.contract().catch((error: unknown) => {
		contractModule = undefined;
		throw error;
	});
	return contractModule;
};

const describeError = (error: unknown): string =>
	error instanceof Error
		? `${error.name}: ${error.message}`.slice(0, 300)
		: "unknown error";

const logError = (event: string, detail: Record<string, unknown> = {}) => {
	console.error(`[realtime-relay] ${event}`, detail);
};

const asRpcClient = (client: unknown) => client as RealtimeRpcClient;
const adminRpcClient = (): RealtimeRpcClient =>
	asRpcClient(createAdminClient());

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const toCount = (value: unknown): number | null =>
	typeof value === "number" && Number.isSafeInteger(value) && value >= 0
		? value
		: null;

// ---------------------------------------------------------------------------
// Producer hooks
// ---------------------------------------------------------------------------

/**
 * Producers call this after their write resolved (or `broadcastEvent` does).
 * Off ⇒ immediate return. On ⇒ one coalesced flush of the workspace in the
 * background (resolves once scheduled, never after the publish). Never throws.
 */
export const scheduleRealtimeFlushForWorkspace = async (
	workspaceId: string,
	getDb: () => RealtimeRpcClient = adminRpcClient,
): Promise<void> => {
	if (!isRealtimeRelayEnabled()) return;
	try {
		const server = await loadRealtimeServer();
		server.scheduleRealtimeFlush(workspaceId, getDb);
	} catch (error) {
		logError("schedule_failed", { error: describeError(error) });
	}
};

const SIGNAL_PAYLOAD_KEYS = [
	"runId",
	"conversationId",
	"inboundMessageId",
	"status",
	"connectorStatus",
	"route",
	"action",
	"noReplyReason",
] as const;

/** Ids and enum tokens only: free text (`reason`) and anything else is dropped. */
const SIGNAL_TOKEN_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/;

const toSignalPayload = (payload: unknown): Record<string, string> => {
	const result: Record<string, string> = {};
	if (!isPlainObject(payload)) return result;
	for (const key of SIGNAL_PAYLOAD_KEYS) {
		const value = payload[key];
		if (typeof value === "string" && SIGNAL_TOKEN_PATTERN.test(value)) {
			result[key] = value;
		}
	}
	return result;
};

/** Ephemeral connector-draft-run signal (unsequenced). Never throws. */
export const publishRealtimeSignalForWorkspace = async (
	workspaceId: string,
	signal: string,
	payload: unknown,
	getDb: () => RealtimeRpcClient = adminRpcClient,
): Promise<void> => {
	if (!isRealtimeRelayEnabled()) return;
	if (!REALTIME_SIGNAL_EVENTS.includes(signal)) return;
	try {
		const server = await loadRealtimeServer();
		server.publishRealtimeSignal(
			workspaceId,
			signal as RealtimeSignal,
			toSignalPayload(payload),
			getDb,
		);
	} catch (error) {
		logError("signal_failed", { error: describeError(error) });
	}
};

/** The `broadcastEvent` hook: flush the workspace; draft-run events also signal. */
export const relayBroadcastEvent = async (
	workspaceId: string,
	event: string,
	payload: unknown,
): Promise<void> => {
	if (!isRealtimeRelayEnabled()) return;
	await scheduleRealtimeFlushForWorkspace(workspaceId);
	await publishRealtimeSignalForWorkspace(workspaceId, event, payload);
};

// ---------------------------------------------------------------------------
// Worker sweep tick (registered every REALTIME_SWEEP_INTERVAL_MS)
// ---------------------------------------------------------------------------

export type RealtimeRelaySweepTick =
	| { readonly status: "disabled" | "skipped_in_flight" | "failed" }
	| {
			readonly status: "ran";
			readonly sweep: Awaited<
				ReturnType<RealtimeServerModule["runRealtimeRelaySweep"]>
			>;
			/** Rows pruned this tick, or null when no prune was due or it failed. */
			readonly pruned: number | null;
	  };

export type RealtimeRelaySweepTickOptions = {
	readonly now?: () => number;
	/** Tests only: a fake AppSync publisher (production builds one from env). */
	readonly publisher?: AppSyncPublisher;
	readonly minAgeSeconds?: number;
};

let tickInFlight = false;
let nextPruneAt = 0;

const pruneIfDue = async (
	db: RealtimeRpcClient,
	now: number,
): Promise<number | null> => {
	if (now < nextPruneAt) return null;
	try {
		const { data, error } = await db.rpc("realtime_prune_changes", {
			p_older_than: REALTIME_PRUNE_OLDER_THAN,
			p_limit: REALTIME_PRUNE_LIMIT,
		});
		if (error) throw new Error(`realtime_prune_changes: ${error.message}`);
		const pruned = toCount(data) ?? 0;
		// A full batch means more rows are due: prune again on the next tick.
		nextPruneAt =
			pruned >= REALTIME_PRUNE_LIMIT ? now : now + REALTIME_PRUNE_INTERVAL_MS;
		return pruned;
	} catch (error) {
		nextPruneAt = now + REALTIME_PRUNE_INTERVAL_MS;
		logError("prune_failed", { error: describeError(error) });
		return null;
	}
};

/**
 * One worker tick: flush every workspace with unpublished changes older than
 * the minimum age, then prune expired changes at most hourly. Single-flight:
 * a tick that starts while the previous one still runs is skipped. Never throws.
 */
export const runRealtimeRelaySweepTick = async (
	admin: unknown,
	options: RealtimeRelaySweepTickOptions = {},
): Promise<RealtimeRelaySweepTick> => {
	if (!isRealtimeRelayEnabled()) return { status: "disabled" };
	if (tickInFlight) return { status: "skipped_in_flight" };
	tickInFlight = true;
	try {
		const server = await loadRealtimeServer();
		const db = asRpcClient(admin);
		const sweep = await server.runRealtimeRelaySweep({
			db,
			...(options.publisher ? { publisher: options.publisher } : {}),
			...(options.minAgeSeconds === undefined
				? {}
				: { minAgeSeconds: options.minAgeSeconds }),
		});
		const pruned = await pruneIfDue(db, (options.now ?? Date.now)());
		if (!sweep.ok || sweep.errors > 0 || sweep.changes > 0 || pruned) {
			console.info("[realtime-relay] sweep", {
				ok: sweep.ok,
				pending: sweep.pending,
				published: sweep.published,
				changes: sweep.changes,
				busy: sweep.busy,
				errors: sweep.errors,
				skipped: sweep.skipped,
				pruned,
			});
		}
		return { status: "ran", sweep, pruned };
	} catch (error) {
		logError("sweep_failed", { error: describeError(error) });
		return { status: "failed" };
	} finally {
		tickInFlight = false;
	}
};

// ---------------------------------------------------------------------------
// Catch-up (GET /api/realtime/changes)
// ---------------------------------------------------------------------------

export type RealtimeCatchUpQuery =
	| { readonly ok: true; readonly after: number; readonly limit: number }
	| { readonly ok: false; readonly error: "invalid_after" | "invalid_limit" };

const readSingleParam = (
	params: URLSearchParams,
	name: string,
): string | null | undefined => {
	const values = params.getAll(name);
	if (values.length === 0) return undefined;
	return values.length === 1 ? values[0] : null;
};

/** `after` = whole number ≥ 0 (required); `limit` = 1..500 (default 200). */
export const parseRealtimeCatchUpQuery = (
	params: URLSearchParams,
): RealtimeCatchUpQuery => {
	const rawAfter = readSingleParam(params, "after");
	const after =
		typeof rawAfter === "string" && /^\d{1,16}$/.test(rawAfter)
			? Number(rawAfter)
			: Number.NaN;
	if (!Number.isSafeInteger(after))
		return { ok: false, error: "invalid_after" };
	const rawLimit = readSingleParam(params, "limit");
	if (rawLimit === undefined) {
		return { ok: true, after, limit: REALTIME_CATCH_UP_LIMIT_DEFAULT };
	}
	const limit =
		typeof rawLimit === "string" && /^\d{1,3}$/.test(rawLimit)
			? Number(rawLimit)
			: Number.NaN;
	if (!(limit >= 1 && limit <= REALTIME_CATCH_UP_LIMIT_MAX)) {
		return { ok: false, error: "invalid_limit" };
	}
	return { ok: true, after, limit };
};

export type RealtimeCatchUpOutcome =
	| { readonly kind: "ok"; readonly body: RealtimeCatchUpResponse }
	| { readonly kind: "expired"; readonly headSeq: number }
	| { readonly kind: "error" };

/**
 * Changes after `after` for ONE workspace (the caller passes the
 * server-resolved workspace, never a client value). Expired (410) when a
 * change after `after` is no longer retained: `after < min_retained_seq − 1`,
 * everything pruned while `head_seq > after`, a hole in the page, or a cursor
 * beyond `head_seq`.
 */
export const readRealtimeChangesSince = async (
	input: {
		readonly workspaceId: string;
		readonly after: number;
		readonly limit: number;
	},
	db: RealtimeRpcClient = adminRpcClient(),
): Promise<RealtimeCatchUpOutcome> => {
	try {
		const contract = await loadRealtimeContract();
		const { data, error } = await db.rpc("realtime_changes_since", {
			p_workspace_id: input.workspaceId,
			p_after: input.after,
			p_limit: input.limit,
		});
		if (error) throw new Error(`realtime_changes_since: ${error.message}`);
		const row = Array.isArray(data) ? data[0] : data;
		if (!isPlainObject(row)) throw new Error("realtime_changes_since: no row");
		const headSeq = toCount(row.head_seq);
		const minRetained =
			row.min_retained_seq === null ? null : toCount(row.min_retained_seq);
		if (
			headSeq === null ||
			(row.min_retained_seq !== null && minRetained === null) ||
			!Array.isArray(row.changes)
		) {
			throw new Error("realtime_changes_since: malformed response");
		}
		const expired =
			input.after > headSeq ||
			(minRetained === null
				? headSeq > input.after
				: input.after < minRetained - 1);
		if (expired) return { kind: "expired", headSeq };
		const changes: RealtimeChange[] = [];
		for (const raw of row.changes) {
			const parsed = contract.parseRealtimeChange(raw);
			if (!parsed) {
				throw new Error("realtime_changes_since: invalid change");
			}
			if (parsed.seq !== input.after + changes.length + 1) {
				return { kind: "expired", headSeq };
			}
			changes.push(parsed);
		}
		if (changes.length > input.limit) {
			throw new Error("realtime_changes_since: page exceeds limit");
		}
		return {
			kind: "ok",
			body: {
				v: contract.REALTIME_EVENT_VERSION,
				workspaceId: input.workspaceId,
				after: input.after,
				changes,
				nextAfter: changes.at(-1)?.seq ?? input.after,
				hasMore: row.has_more === true,
				headSeq,
			},
		};
	} catch (error) {
		logError("catch_up_failed", { error: describeError(error) });
		return { kind: "error" };
	}
};

// ---------------------------------------------------------------------------
// Ticket (POST /api/realtime/ticket)
// ---------------------------------------------------------------------------

export type RealtimeTicketIssue =
	| { readonly kind: "ok"; readonly response: RealtimeTicketResponse }
	| { readonly kind: "unconfigured" }
	| { readonly kind: "error" };

const REALTIME_DOMAIN_PATTERN =
	/^[a-z0-9]{1,64}\.appsync-realtime-api\.[a-z]{2}(?:-[a-z]+)+-\d{1,2}\.amazonaws\.com$/;

let cachedSigningKey: { readonly raw: string; readonly key: KeyObject } | null =
	null;

/** PKCS8 PEM; env values may carry literal `\n` sequences instead of newlines. */
const readSigningKey = (raw: string): KeyObject | null => {
	if (cachedSigningKey?.raw === raw) return cachedSigningKey.key;
	const pem = raw.replace(/\\n/g, "\n").trim();
	if (!pem.startsWith("-----BEGIN PRIVATE KEY-----")) return null;
	try {
		const key = createPrivateKey({ key: pem, format: "pem" });
		if (
			key.asymmetricKeyType !== "ec" ||
			key.asymmetricKeyDetails?.namedCurve !== "prime256v1"
		) {
			return null;
		}
		cachedSigningKey = { raw, key };
		return key;
	} catch {
		return null;
	}
};

type TicketConfig = {
	readonly key: KeyObject;
	readonly keyId: string;
	readonly realtimeDomain: string;
	readonly httpDomain: string;
};

const readTicketConfig = (
	env: EnvSource,
	server: RealtimeServerModule,
): TicketConfig | string => {
	const rawKey = env.REALTIME_TICKET_PRIVATE_KEY?.trim() ?? "";
	if (!rawKey) return "REALTIME_TICKET_PRIVATE_KEY is not set";
	const key = readSigningKey(rawKey);
	if (!key) {
		return "REALTIME_TICKET_PRIVATE_KEY is not an unencrypted P-256 PKCS8 PEM";
	}
	const keyId = env.REALTIME_TICKET_KEY_ID?.trim() ?? "";
	if (!server.REALTIME_TICKET_KID_PATTERN.test(keyId)) {
		return "REALTIME_TICKET_KEY_ID is missing or not [A-Za-z0-9._-]{1,64}";
	}
	const realtimeDomain =
		env.REALTIME_APPSYNC_REALTIME_DOMAIN?.trim().toLowerCase() ?? "";
	if (!REALTIME_DOMAIN_PATTERN.test(realtimeDomain)) {
		return "REALTIME_APPSYNC_REALTIME_DOMAIN is missing or not <id>.appsync-realtime-api.<region>.amazonaws.com";
	}
	let httpDomain: string | null;
	try {
		httpDomain = server.readRealtimeServerEnv(env).httpDomain;
	} catch (error) {
		return error instanceof Error ? error.message : "invalid realtime env";
	}
	if (!httpDomain) return "REALTIME_APPSYNC_HTTP_DOMAIN is not set";
	return { key, keyId, realtimeDomain, httpDomain };
};

/**
 * Mints a 15-minute subscribe ticket for exactly the workspace's current
 * channel. `uid` and `workspaceId` come from the verified session and the
 * server-side membership check (never from the client). Never throws; never
 * logs the ticket or the key.
 */
export const issueRealtimeTicket = async (
	input: { readonly uid: string; readonly workspaceId: string },
	options: {
		readonly env?: EnvSource;
		readonly db?: RealtimeRpcClient;
		readonly now?: number;
	} = {},
): Promise<RealtimeTicketIssue> => {
	try {
		const [server, contract] = await Promise.all([
			loadRealtimeServer(),
			loadRealtimeContract(),
		]);
		const config = readTicketConfig(options.env ?? process.env, server);
		if (typeof config === "string") {
			logError("ticket_unconfigured", { reason: config });
			return { kind: "unconfigured" };
		}
		const db = options.db ?? adminRpcClient();
		const { data, error } = await db.rpc("realtime_ensure_workspace_state", {
			p_workspace_id: input.workspaceId,
		});
		if (error) {
			throw new Error(`realtime_ensure_workspace_state: ${error.message}`);
		}
		const state = Array.isArray(data) ? data[0] : data;
		const channelKey = isPlainObject(state) ? state.channel_key : undefined;
		const headSeq = isPlainObject(state) ? toCount(state.last_seq) : null;
		if (
			typeof channelKey !== "string" ||
			!contract.REALTIME_CHANNEL_KEY_PATTERN.test(channelKey) ||
			headSeq === null
		) {
			throw new Error("realtime_ensure_workspace_state: malformed state");
		}
		const channel = contract.workspaceChannelPath(
			input.workspaceId,
			channelKey,
		);
		const now = options.now ?? Date.now();
		const ticket = server.mintRealtimeTicket({
			privateKey: config.key,
			keyId: config.keyId,
			uid: input.uid,
			workspaceId: input.workspaceId,
			channel,
			now,
		});
		const expiresAt = new Date(
			(Math.floor(now / 1000) + contract.REALTIME_TICKET_TTL_SECONDS) * 1000,
		).toISOString();
		return {
			kind: "ok",
			response: {
				ticket,
				expiresAt,
				channel,
				realtimeDomain: config.realtimeDomain,
				httpDomain: config.httpDomain,
				headSeq,
			},
		};
	} catch (error) {
		logError("ticket_failed", { error: describeError(error) });
		return { kind: "error" };
	}
};

// ---------------------------------------------------------------------------
// Test seams
// ---------------------------------------------------------------------------

/**
 * Tests only. The apps' vitest configs alias `@repo` to the packages
 * directory, which cannot resolve package subpaths: app tests load the real
 * modules by relative path through this seam.
 */
export const setRealtimeModuleLoadersForTests = (
	overrides: Partial<ModuleLoaders> | null,
): void => {
	loaders = overrides ? { ...defaultLoaders, ...overrides } : defaultLoaders;
	serverModule = undefined;
	contractModule = undefined;
};

export const resetRealtimeRelayWiringForTests = (): void => {
	tickInFlight = false;
	nextPruneAt = 0;
	cachedSigningKey = null;
};
