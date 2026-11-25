/**
 * BORD-1111 (A6) RT-5a: AppSync Events Lambda authorizer `sb12-realtime-authorizer`
 * (impl/adr/rt.md §4.5). Runtime nodejs22.x arm64, handler `index.handler`,
 * bundled by infra/aws/scripts/build_realtime_authorizer.sh.
 *
 * Env: `TICKET_PUBLIC_KEYS` = JSON `{"<kid>": "<SPKI PEM>"}`, public keys only.
 * It is parsed once per container. A missing or invalid value denies every
 * request and logs one error line.
 *
 * Decision (fail closed; a throw would also deny, but every path returns):
 * - `EVENT_CONNECT`: allow iff the ticket verifies.
 * - `EVENT_SUBSCRIBE`: allow iff the ticket verifies, `channelNamespaceName` is
 *   `ws` and `channel === ticket.ch` (exact string equality, so wildcards,
 *   other workspaces, other keys, trailing slashes and case variants fail).
 * - `EVENT_PUBLISH` and anything else: deny (publish is AWS_IAM only).
 *
 * The result cache key is API + channel + operation + token (fact sheet §6),
 * so an allow for one channel is never reused for another. `ttlOverride`
 * keeps a cached allow 30 s inside the ticket's lifetime and ≤ 300 s.
 * One JSON log line per decision: requestId, operation, decision, reason.
 * Never the token, never the uid.
 */
import type { KeyObject } from "node:crypto";
import {
	REALTIME_TICKET_KID_PATTERN,
	type RealtimeTicketRejection,
	toRealtimeTicketPublicKey,
	verifyRealtimeTicket,
} from "../ticket/ticket";
import { REALTIME_NAMESPACE } from "../v2/contract";

/** Upper bound of `ttlOverride` (seconds). */
export const REALTIME_AUTHORIZER_MAX_CACHE_SECONDS = 300;
/** A cached allow ends at least this long before the ticket expires (seconds). */
export const REALTIME_AUTHORIZER_CACHE_MARGIN_SECONDS = 30;
const MAX_PUBLIC_KEYS = 10;
const MAX_LOG_FIELD_CHARS = 128;
const BEARER_PREFIX = "Bearer ";

/** AWS_LAMBDA authorizer request for an Event API (fact sheet §6). */
export type AppSyncEventsAuthorizerEvent = {
	readonly authorizationToken?: unknown;
	readonly requestContext?: {
		readonly apiId?: unknown;
		readonly accountId?: unknown;
		readonly requestId?: unknown;
		readonly operation?: unknown;
		readonly channelNamespaceName?: unknown;
		readonly channel?: unknown;
	} | null;
	readonly requestHeaders?: unknown;
};

/** Flat string map: `ctx.identity.handlerContext` in the namespace handlers. */
export type RealtimeAuthorizerHandlerContext = {
	readonly uid: string;
	readonly ws: string;
	readonly ch: string;
};

export type AppSyncEventsAuthorizerResponse =
	| {
			readonly isAuthorized: true;
			readonly ttlOverride: number;
			readonly handlerContext: RealtimeAuthorizerHandlerContext;
	  }
	| { readonly isAuthorized: false; readonly ttlOverride: 0 };

export type RealtimeAuthorizerReason =
	| "connect_allowed"
	| "subscribe_allowed"
	| "config_invalid"
	| "event_invalid"
	| "operation_denied"
	| "token_missing"
	| "namespace_mismatch"
	| "channel_mismatch"
	| RealtimeTicketRejection;

export type TicketPublicKeysConfig =
	| { readonly ok: true; readonly keys: Readonly<Record<string, KeyObject>> }
	| {
			readonly ok: false;
			readonly error:
				| "missing"
				| "not_json"
				| "not_an_object"
				| "empty"
				| "too_many_keys"
				| "kid_invalid"
				| "key_invalid";
	  };

/** Parse `TICKET_PUBLIC_KEYS`. All entries must be valid: one bad entry rejects the whole config. */
export const parseTicketPublicKeys = (
	raw: string | undefined,
): TicketPublicKeysConfig => {
	if (typeof raw !== "string" || raw.trim() === "") {
		return { ok: false, error: "missing" };
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return { ok: false, error: "not_json" };
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		return { ok: false, error: "not_an_object" };
	}
	const entries = Object.entries(parsed);
	if (entries.length === 0) return { ok: false, error: "empty" };
	if (entries.length > MAX_PUBLIC_KEYS) {
		return { ok: false, error: "too_many_keys" };
	}
	const keys: Record<string, KeyObject> = {};
	for (const [kid, pem] of entries) {
		if (!REALTIME_TICKET_KID_PATTERN.test(kid)) {
			return { ok: false, error: "kid_invalid" };
		}
		const key = toRealtimeTicketPublicKey(pem);
		if (!key) return { ok: false, error: "key_invalid" };
		Object.defineProperty(keys, kid, { value: key, enumerable: true });
	}
	return { ok: true, keys: Object.freeze(keys) };
};

export type RealtimeAuthorizerOptions = {
	/** Raw `TICKET_PUBLIC_KEYS`. */
	readonly ticketPublicKeys: string | undefined;
	/** Epoch-milliseconds clock (default `Date.now`). */
	readonly now?: () => number;
	/** Decision lines (default `console.log`). */
	readonly log?: (line: string) => void;
	/** The one config-error line (default `console.error`). */
	readonly logError?: (line: string) => void;
};

export type RealtimeAuthorizer = (
	event: unknown,
) => Promise<AppSyncEventsAuthorizerResponse>;

type Decision = {
	readonly response: AppSyncEventsAuthorizerResponse;
	readonly reason: RealtimeAuthorizerReason;
};

const DENY: AppSyncEventsAuthorizerResponse = Object.freeze({
	isAuthorized: false,
	ttlOverride: 0,
});

const deny = (reason: RealtimeAuthorizerReason): Decision => ({
	response: DENY,
	reason,
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const readToken = (value: unknown): string | null => {
	if (typeof value !== "string" || value === "") return null;
	const token = value.startsWith(BEARER_PREFIX)
		? value.slice(BEARER_PREFIX.length)
		: value;
	return token === "" ? null : token;
};

const decide = (
	event: unknown,
	keys: Readonly<Record<string, KeyObject>> | null,
	nowMs: number,
): Decision => {
	if (!keys) return deny("config_invalid");
	if (!isRecord(event) || !isRecord(event.requestContext)) {
		return deny("event_invalid");
	}
	const context = event.requestContext;
	const operation = context.operation;
	if (operation !== "EVENT_CONNECT" && operation !== "EVENT_SUBSCRIBE") {
		return deny("operation_denied");
	}
	const token = readToken(event.authorizationToken);
	if (token === null) return deny("token_missing");
	const verified = verifyRealtimeTicket(token, {
		publicKeys: keys,
		now: nowMs,
	});
	if (!verified.ok) return deny(verified.reason);
	const { claims } = verified;
	if (operation === "EVENT_SUBSCRIBE") {
		if (context.channelNamespaceName !== REALTIME_NAMESPACE) {
			return deny("namespace_mismatch");
		}
		if (typeof context.channel !== "string" || context.channel !== claims.ch) {
			return deny("channel_mismatch");
		}
	}
	const remaining = claims.exp - Math.floor(nowMs / 1000);
	return {
		response: {
			isAuthorized: true,
			ttlOverride: Math.max(
				0,
				Math.min(
					REALTIME_AUTHORIZER_MAX_CACHE_SECONDS,
					remaining - REALTIME_AUTHORIZER_CACHE_MARGIN_SECONDS,
				),
			),
			handlerContext: { uid: claims.sub, ws: claims.ws, ch: claims.ch },
		},
		reason:
			operation === "EVENT_CONNECT" ? "connect_allowed" : "subscribe_allowed",
	};
};

/** requestId / operation for the log line: short strings only, never request data beyond them. */
const logField = (value: unknown): string | null =>
	typeof value === "string" ? value.slice(0, MAX_LOG_FIELD_CHARS) : null;

const readLogFields = (
	event: unknown,
): { requestId: string | null; operation: string | null } => {
	try {
		const context = isRecord(event) ? event.requestContext : null;
		return isRecord(context)
			? {
					requestId: logField(context.requestId),
					operation: logField(context.operation),
				}
			: { requestId: null, operation: null };
	} catch {
		return { requestId: null, operation: null };
	}
};

/** Build an authorizer. Parses the key config once, here; never throws. */
export const createRealtimeAuthorizer = (
	options: RealtimeAuthorizerOptions,
): RealtimeAuthorizer => {
	const now = options.now ?? Date.now;
	const log = options.log ?? ((line: string) => console.log(line));
	const logError = options.logError ?? ((line: string) => console.error(line));
	let keys: Readonly<Record<string, KeyObject>> | null = null;
	try {
		const config = parseTicketPublicKeys(options.ticketPublicKeys);
		if (config.ok) {
			keys = config.keys;
		} else {
			logError(
				JSON.stringify({
					level: "error",
					message: "TICKET_PUBLIC_KEYS is invalid: denying every request",
					reason: config.error,
				}),
			);
		}
	} catch {
		keys = null;
	}

	return async (event: unknown) => {
		let decision: Decision;
		try {
			decision = decide(event, keys, now());
		} catch {
			decision = deny("internal_error");
		}
		try {
			const { requestId, operation } = readLogFields(event);
			log(
				JSON.stringify({
					requestId,
					operation,
					decision: decision.response.isAuthorized ? "allow" : "deny",
					reason: decision.reason,
				}),
			);
		} catch {
			// Logging must never change the decision.
		}
		return decision.response;
	};
};

let defaultAuthorizer: RealtimeAuthorizer | undefined;

/** Lambda entry point (`index.handler`). Reads `TICKET_PUBLIC_KEYS` on the first invocation. */
export const handler: RealtimeAuthorizer = async (event) => {
	try {
		defaultAuthorizer ??= createRealtimeAuthorizer({
			ticketPublicKeys: process.env.TICKET_PUBLIC_KEYS,
		});
		return await defaultAuthorizer(event);
	} catch {
		return DENY;
	}
};
