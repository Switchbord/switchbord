/**
 * BORD-1102 (F2) / BORD-1111 (A6): realtime event contract v2 (C2).
 *
 * The canonical constants and shapes shared by the capture migration, the
 * server relay (`@repo/realtime/server`), the catch-up and ticket routes, the
 * AppSync Lambda authorizer and the browser adapter. Browser-safe: no Node,
 * AWS or Supabase imports. Design: impl/adr/rt.md.
 *
 * Every committed inbox change gets a dense per-workspace `seq` from the
 * change table (`public.realtime_changes`). AppSync carries batches of those
 * changes on one channel per workspace; a client that sees a gap asks the
 * catch-up route for everything after its last `seq`. Payloads carry ids,
 * enums, counters and timestamps only: never message bodies, names, phone
 * numbers or subjects.
 */

export const REALTIME_EVENT_VERSION = 2 as const;

/** AppSync Events channel namespace (Terraform `aws_appsync_channel_namespace`). */
export const REALTIME_NAMESPACE = "ws" as const;

/** Random per-workspace channel key, rotated when a member is removed. */
export const REALTIME_CHANNEL_KEY_PATTERN = /^[0-9a-f]{16}$/;

/** Canonical (lowercase) UUID, as Postgres prints it. Channels never use other spellings. */
export const REALTIME_UUID_PATTERN =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** `/ws/{workspaceId}/{channelKey}`: the only channel a ticket authorizes. */
export const workspaceChannelPath = (
	workspaceId: string,
	channelKey: string,
): string => {
	if (!REALTIME_UUID_PATTERN.test(workspaceId)) {
		throw new Error(
			"workspaceChannelPath: workspaceId must be a lowercase UUID",
		);
	}
	if (!REALTIME_CHANNEL_KEY_PATTERN.test(channelKey)) {
		throw new Error(
			"workspaceChannelPath: channelKey must be 16 lowercase hex",
		);
	}
	return `/${REALTIME_NAMESPACE}/${workspaceId}/${channelKey}`;
};

export type ParsedWorkspaceChannel = {
	readonly workspaceId: string;
	readonly channelKey: string;
};

/** Exact parse: no wildcard, no extra segment, no trailing slash, no other casing. */
export const parseWorkspaceChannelPath = (
	path: unknown,
): ParsedWorkspaceChannel | null => {
	if (typeof path !== "string") return null;
	const segments = path.split("/");
	if (segments.length !== 4 || segments[0] !== "") return null;
	const [, namespace, workspaceId, channelKey] = segments;
	if (namespace !== REALTIME_NAMESPACE) return null;
	if (!REALTIME_UUID_PATTERN.test(workspaceId)) return null;
	if (!REALTIME_CHANNEL_KEY_PATTERN.test(channelKey)) return null;
	return { workspaceId, channelKey };
};

// ---------------------------------------------------------------------------
// Changes (sequenced, captured by triggers in the writer's transaction)
// ---------------------------------------------------------------------------

export const REALTIME_CHANGE_TYPES = [
	"message.created",
	"message.status",
	"message.updated",
	"conversation.created",
	"conversation.updated",
	"conversation.deleted",
	"draft.changed",
	"channel.rotated",
] as const;

export type RealtimeChangeType = (typeof REALTIME_CHANGE_TYPES)[number];

export const isRealtimeChangeType = (
	value: unknown,
): value is RealtimeChangeType =>
	typeof value === "string" &&
	(REALTIME_CHANGE_TYPES as readonly string[]).includes(value);

export type RealtimeChangeIds = {
	readonly conversationId?: string;
	readonly messageId?: string;
	readonly draftId?: string;
};

/** Minimal fields: ids, enums, counters, timestamps and changed column names. */
export type RealtimeFieldValue = string | number | boolean | null | string[];

/** One captured change (the C2 payload shape). */
export type RealtimeChange = {
	readonly v: typeof REALTIME_EVENT_VERSION;
	readonly seq: number;
	readonly type: RealtimeChangeType;
	readonly ids: RealtimeChangeIds;
	readonly fields: Readonly<Record<string, RealtimeFieldValue>>;
	/** Capture time (ISO 8601), for event-to-screen latency marks. */
	readonly at: string;
};

// ---------------------------------------------------------------------------
// Frames (one AppSync event each)
// ---------------------------------------------------------------------------

/** Contiguous run of changes `fromSeq..toSeq` (one publish, one 5 KB-metered delivery per tab). */
export type RealtimeChangesFrame = {
	readonly v: typeof REALTIME_EVENT_VERSION;
	readonly kind: "changes";
	readonly workspaceId: string;
	readonly fromSeq: number;
	readonly toSeq: number;
	readonly changes: readonly RealtimeChange[];
};

/** Unsequenced, best-effort signals that have no row (connector-draft-run lifecycle). */
export const REALTIME_SIGNALS = [
	"connector_draft_run_started",
	"connector_draft_run_completed",
	"connector_draft_run_failed",
] as const;

export type RealtimeSignal = (typeof REALTIME_SIGNALS)[number];

export const isRealtimeSignal = (value: unknown): value is RealtimeSignal =>
	typeof value === "string" &&
	(REALTIME_SIGNALS as readonly string[]).includes(value);

export type RealtimeSignalFrame = {
	readonly v: typeof REALTIME_EVENT_VERSION;
	readonly kind: "signal";
	readonly workspaceId: string;
	readonly signal: RealtimeSignal;
	readonly payload: Readonly<Record<string, unknown>>;
};

export type RealtimeFrame = RealtimeChangesFrame | RealtimeSignalFrame;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const isSeq = (value: unknown): value is number =>
	typeof value === "number" && Number.isSafeInteger(value) && value > 0;

const isFieldValue = (value: unknown): value is RealtimeFieldValue =>
	value === null ||
	typeof value === "string" ||
	typeof value === "boolean" ||
	(typeof value === "number" && Number.isFinite(value)) ||
	(Array.isArray(value) && value.every((item) => typeof item === "string"));

const ID_KEYS = ["conversationId", "messageId", "draftId"] as const;

/** Strict parse of one change; null when anything is off. */
export const parseRealtimeChange = (raw: unknown): RealtimeChange | null => {
	if (!isPlainObject(raw)) return null;
	if (raw.v !== REALTIME_EVENT_VERSION) return null;
	if (!isSeq(raw.seq) || !isRealtimeChangeType(raw.type)) return null;
	if (typeof raw.at !== "string") return null;
	if (!isPlainObject(raw.ids) || !isPlainObject(raw.fields)) return null;
	const ids: Record<string, string> = {};
	for (const [key, value] of Object.entries(raw.ids)) {
		if (!(ID_KEYS as readonly string[]).includes(key)) return null;
		if (typeof value !== "string" || !REALTIME_UUID_PATTERN.test(value)) {
			return null;
		}
		ids[key] = value;
	}
	const fields: Record<string, RealtimeFieldValue> = {};
	for (const [key, value] of Object.entries(raw.fields)) {
		if (!isFieldValue(value)) return null;
		fields[key] = value;
	}
	return {
		v: REALTIME_EVENT_VERSION,
		seq: raw.seq,
		type: raw.type,
		ids,
		fields,
		at: raw.at,
	};
};

/**
 * Strict parse of one AppSync event payload. A changes frame must be
 * non-empty, contiguous and exactly cover `fromSeq..toSeq`.
 */
export const parseRealtimeFrame = (raw: unknown): RealtimeFrame | null => {
	const value = typeof raw === "string" ? safeJsonParse(raw) : raw;
	if (!isPlainObject(value)) return null;
	if (value.v !== REALTIME_EVENT_VERSION) return null;
	if (
		typeof value.workspaceId !== "string" ||
		!REALTIME_UUID_PATTERN.test(value.workspaceId)
	) {
		return null;
	}
	if (value.kind === "signal") {
		if (!isRealtimeSignal(value.signal) || !isPlainObject(value.payload)) {
			return null;
		}
		return {
			v: REALTIME_EVENT_VERSION,
			kind: "signal",
			workspaceId: value.workspaceId,
			signal: value.signal,
			payload: value.payload,
		};
	}
	if (value.kind !== "changes") return null;
	if (!isSeq(value.fromSeq) || !isSeq(value.toSeq)) return null;
	if (value.toSeq < value.fromSeq || !Array.isArray(value.changes)) return null;
	if (value.changes.length !== value.toSeq - value.fromSeq + 1) return null;
	const changes: RealtimeChange[] = [];
	for (const [index, item] of value.changes.entries()) {
		const change = parseRealtimeChange(item);
		if (!change || change.seq !== value.fromSeq + index) return null;
		changes.push(change);
	}
	return {
		v: REALTIME_EVENT_VERSION,
		kind: "changes",
		workspaceId: value.workspaceId,
		fromSeq: value.fromSeq,
		toSeq: value.toSeq,
		changes,
	};
};

const safeJsonParse = (raw: string): unknown => {
	try {
		return JSON.parse(raw);
	} catch {
		return null;
	}
};

// ---------------------------------------------------------------------------
// Catch-up and ticket routes (same-origin, apps/app)
// ---------------------------------------------------------------------------

export const REALTIME_CATCH_UP_PATH = "/api/realtime/changes" as const;
export const REALTIME_TICKET_PATH = "/api/realtime/ticket" as const;
export const REALTIME_CATCH_UP_DEFAULT_LIMIT = 200;
export const REALTIME_CATCH_UP_MAX_LIMIT = 500;
export const REALTIME_RETENTION_DAYS = 7;

/** `GET /api/realtime/changes?after=<seq>&limit=<n>` (200). 410 → `{ error: "cursor_expired", headSeq }`. */
export type RealtimeCatchUpResponse = {
	readonly v: typeof REALTIME_EVENT_VERSION;
	readonly workspaceId: string;
	readonly after: number;
	readonly changes: readonly RealtimeChange[];
	readonly nextAfter: number;
	readonly hasMore: boolean;
	readonly headSeq: number;
};

/** `POST /api/realtime/ticket` (200). */
export type RealtimeTicketResponse = {
	readonly ticket: string;
	/** ISO 8601. Clients re-ticket at least 2 minutes before. */
	readonly expiresAt: string;
	readonly channel: string;
	/** `<id>.appsync-realtime-api.<region>.amazonaws.com` (the WebSocket host). */
	readonly realtimeDomain: string;
	/** `<id>.appsync-api.<region>.amazonaws.com` (the `host` in the WebSocket auth header). */
	readonly httpDomain: string;
	readonly headSeq: number;
};

// ---------------------------------------------------------------------------
// Ticket (compact JWS, ES256) verified by the AppSync Lambda authorizer
// ---------------------------------------------------------------------------

export const REALTIME_TICKET_ALG = "ES256" as const;
export const REALTIME_TICKET_ISSUER = "switchbord-app" as const;
export const REALTIME_TICKET_AUDIENCE = "sb12-events" as const;
export const REALTIME_TICKET_TTL_SECONDS = 900;
export const REALTIME_TICKET_MAX_BYTES = 2048;
/** Clients replace a ticket this long before it expires. */
export const REALTIME_TICKET_REFRESH_LEAD_SECONDS = 120;

export type RealtimeTicketClaims = {
	readonly iss: typeof REALTIME_TICKET_ISSUER;
	readonly aud: typeof REALTIME_TICKET_AUDIENCE;
	/** C1: the canonical user id (`auth.users.id`, Cognito `custom:uid`). */
	readonly sub: string;
	readonly ws: string;
	/** Exactly one channel: `workspaceChannelPath(ws, key)`. */
	readonly ch: string;
	readonly iat: number;
	readonly exp: number;
	readonly jti: string;
};

// ---------------------------------------------------------------------------
// AppSync limits (fact sheet §3, §10)
// ---------------------------------------------------------------------------

export const APPSYNC_MAX_EVENTS_PER_PUBLISH = 5;
export const APPSYNC_MAX_EVENT_BYTES = 240 * 1024;
/** Frames stay well under the event limit. */
export const REALTIME_FRAME_TARGET_BYTES = 200 * 1024;

// ---------------------------------------------------------------------------
// Flags (defaults = today's behaviour)
// ---------------------------------------------------------------------------

/** Server publish path (`REALTIME_BACKEND`, app/api/worker). */
export type RealtimeBackend = "supabase" | "appsync" | "both";

/** Only the literals `appsync` and `both` leave today's Supabase path. */
export const resolveRealtimeBackend = (
	value: string | null | undefined,
): RealtimeBackend => {
	const normalized = value?.trim().toLowerCase();
	return normalized === "appsync" || normalized === "both"
		? normalized
		: "supabase";
};

export const realtimePublishesToSupabase = (backend: RealtimeBackend) =>
	backend !== "appsync";

export const realtimePublishesToAppSync = (backend: RealtimeBackend) =>
	backend !== "supabase";

/** Browser transport (`NEXT_PUBLIC_REALTIME_BACKEND`, inlined at build). */
export type ClientRealtimeBackend = "supabase" | "appsync";

export const resolveClientRealtimeBackend = (
	value: string | null | undefined,
): ClientRealtimeBackend =>
	value?.trim().toLowerCase() === "appsync" ? "appsync" : "supabase";

/** The worker safety sweep never runs more often than this (no tight polling). */
export const REALTIME_SWEEP_MIN_INTERVAL_MS = 30_000;
