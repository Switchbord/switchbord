/**
 * BORD-1102 (RT-4a): AppSync Events WebSocket transport, dependency-free and
 * browser-safe (no Node, AWS SDK or Amplify imports). Design: impl/adr/rt.md §4.6.
 *
 * Protocol (AppSync Events "WebSocket protocol" page):
 * - `wss://<realtime domain>/event/realtime` with the subprotocols
 *   `aws-appsync-event-ws` and `header-<base64url(JSON {host, Authorization})>`,
 *   where `host` is the HTTP domain, not the realtime one;
 * - `connection_init` → `connection_ack` (top-level `connectionTimeoutMs`);
 *   `ka` every 60 s; a socket that is silent for `connectionTimeoutMs` is dead;
 * - `subscribe {id, channel, authorization}` → `subscribe_success` |
 *   `subscribe_error`; `data {id, event}` where `event` is a JSON string or an
 *   array of JSON strings; `unsubscribe {id}`; `broadcast_error`; `error`.
 *
 * One socket per transport. `subscribe()` returns a stable logical id; on the
 * wire every (re)subscribe uses a fresh id, so a reconnect or a ticket swap
 * never reuses an id on the same connection. Status strings mirror the legacy
 * Supabase ones the inbox already understands.
 */

export const APPSYNC_EVENTS_SUBPROTOCOL = "aws-appsync-event-ws" as const;
/** Used until `connection_ack` announces the real value (documented: 5 min). */
export const APPSYNC_DEFAULT_CONNECTION_TIMEOUT_MS = 300_000;
/**
 * Open + `connection_ack`, and the answer to a replacement subscribe
 * (`resubscribe`), must arrive within this. A primary subscribe has no answer
 * timer: it is re-sent on the next socket, or by `reconnect()` once rejected.
 */
export const APPSYNC_HANDSHAKE_TIMEOUT_MS = 15_000;
export const APPSYNC_SUBSCRIPTION_ID_PATTERN = /^[a-zA-Z0-9-_+]{1,128}$/;
export const RECONNECT_BASE_DELAY_MS = 1_000;
export const RECONNECT_MAX_DELAY_MS = 30_000;

/** Legacy status strings (`WorkspaceEventCallbacks.onConnectionStatus`). */
export type AppSyncTransportStatus =
	| "SUBSCRIBED"
	| "CHANNEL_ERROR"
	| "TIMED_OUT"
	| "CLOSED";

/** The part of the browser `WebSocket` the transport uses (tests inject a fake). */
export interface WebSocketLike {
	readonly readyState: number;
	onopen: ((event: unknown) => void) | null;
	onmessage: ((event: { readonly data: unknown }) => void) | null;
	onerror: ((event: unknown) => void) | null;
	onclose: ((event: unknown) => void) | null;
	send(data: string): void;
	close(code?: number, reason?: string): void;
}

export type WebSocketConstructorLike = new (
	url: string,
	protocols?: string | string[],
) => WebSocketLike;

/** Injectable timers so every module stays deterministic under test. */
export type RealtimeTimers = {
	readonly setTimeout: (callback: () => void, ms: number) => unknown;
	readonly clearTimeout: (handle: unknown) => void;
};

/** Resolves `globalThis` timers at call time (fake timers keep working). */
export const defaultRealtimeTimers: RealtimeTimers = {
	setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
	clearTimeout: (handle) => {
		globalThis.clearTimeout(
			handle as ReturnType<typeof globalThis.setTimeout> | undefined,
		);
	},
};

export const errorName = (error: unknown): string =>
	error instanceof Error ? error.name : typeof error;

export const defaultRealtimeLogger = (message: string): void => {
	console.warn(`[realtime-v2] ${message}`);
};

/**
 * Exponential backoff with "equal jitter": a delay in `[d/2, d]` where
 * `d = min(maxMs, baseMs * 2^attempt)` (1 s, 2 s, 4 s … capped at 30 s), so
 * the first retry waits 0.5–1 s and none waits less than 0.5 s.
 */
export const computeBackoffDelay = (
	attempt: number,
	random: () => number,
	baseMs = RECONNECT_BASE_DELAY_MS,
	maxMs = RECONNECT_MAX_DELAY_MS,
): number => {
	const exponent = Math.min(Math.max(0, Math.floor(attempt)), 30);
	const ceiling = Math.min(maxMs, baseMs * 2 ** exponent);
	const sample = random();
	const jitter = Number.isFinite(sample) ? Math.min(Math.max(sample, 0), 1) : 0;
	return Math.round(ceiling / 2 + (ceiling / 2) * jitter);
};

/** RFC 4648 §5 base64url without padding, over the UTF-8 bytes (no Buffer). */
export const encodeBase64Url = (text: string): string => {
	let binary = "";
	for (const byte of new TextEncoder().encode(text)) {
		binary += String.fromCharCode(byte);
	}
	return btoa(binary)
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
};

export const appSyncAuthSubprotocol = (auth: {
	readonly host: string;
	readonly Authorization: string;
}): string =>
	`header-${encodeBase64Url(JSON.stringify({ host: auth.host, Authorization: auth.Authorization }))}`;

export type AppSyncEventsTransportOptions = {
	/** `<id>.appsync-realtime-api.<region>.amazonaws.com` (the socket host). */
	readonly realtimeDomain: string;
	/** `<id>.appsync-api.<region>.amazonaws.com` (the `host` AppSync validates). */
	readonly httpDomain: string;
	/** Current ticket; read on every connect and subscribe. */
	readonly getAuthorization: () => string;
	readonly WebSocketImpl?: WebSocketConstructorLike;
	readonly timers?: RealtimeTimers;
	readonly random?: () => number;
	readonly now?: () => number;
	/** `subscriptionId` is the logical id from `subscribe()`, null for the socket. */
	readonly onStatus?: (
		status: AppSyncTransportStatus,
		subscriptionId: string | null,
	) => void;
	/** Receives short messages only: never payloads, tickets or channels. */
	readonly logger?: (message: string) => void;
	readonly handshakeTimeoutMs?: number;
};

export type AppSyncEventsTransport = {
	/** Returns a logical subscription id; subscribes now or right after the next ack. */
	readonly subscribe: (
		channel: string,
		onEvent: (rawEvent: unknown) => void,
	) => string;
	readonly unsubscribe: (id: string) => void;
	/**
	 * Re-authorizes `id` on the same socket: subscribes again with `authorization`
	 * and drops the old wire subscription once the new one is confirmed.
	 * Resolves false (never rejects) when that is not possible.
	 */
	readonly resubscribe: (id: string, authorization: string) => Promise<boolean>;
	/**
	 * Healthy socket: re-sends rejected subscribes (no wire id) only; one still
	 * waiting for its answer is left alone. Else (or `force`): new socket now.
	 */
	readonly reconnect: (options?: { readonly force?: boolean }) => void;
	readonly close: () => void;
	/** Open, acked, and heard from within `connectionTimeoutMs`. */
	readonly isConnected: () => boolean;
};

type Subscription = {
	readonly id: string;
	readonly channel: string;
	readonly onEvent: (rawEvent: unknown) => void;
	authorization: string | null;
	/** Primary wire id on the current socket (null = not sent on it). */
	wireId: string | null;
	subscribed: boolean;
};

type WireEntry = {
	readonly subscription: Subscription;
	kind: "primary" | "replacement";
};

type Replacement = {
	readonly subscription: Subscription;
	readonly resolve: (ok: boolean) => void;
	readonly timer: unknown;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const parseMessage = (data: unknown): Record<string, unknown> | null => {
	if (typeof data !== "string") return null;
	try {
		const value: unknown = JSON.parse(data);
		return isRecord(value) ? value : null;
	} catch {
		return null;
	}
};

export const createAppSyncEventsTransport = (
	options: AppSyncEventsTransportOptions,
): AppSyncEventsTransport => {
	const timers = options.timers ?? defaultRealtimeTimers;
	const random = options.random ?? Math.random;
	const now = options.now ?? Date.now;
	const log = options.logger ?? defaultRealtimeLogger;
	const handshakeTimeoutMs =
		options.handshakeTimeoutMs ?? APPSYNC_HANDSHAKE_TIMEOUT_MS;
	const WebSocketImpl =
		options.WebSocketImpl ??
		((globalThis as { WebSocket?: unknown }).WebSocket as
			| WebSocketConstructorLike
			| undefined);
	const url = `wss://${options.realtimeDomain}/event/realtime`;

	const subscriptions = new Map<string, Subscription>();
	const wire = new Map<string, WireEntry>();
	const replacements = new Map<string, Replacement>();
	let socket: WebSocketLike | null = null;
	let acked = false;
	let closed = false;
	let attempt = 0;
	let connectionTimeoutMs = APPSYNC_DEFAULT_CONNECTION_TIMEOUT_MS;
	let lastMessageAt = 0;
	let watchdog: unknown = null;
	let reconnectTimer: unknown = null;
	let counter = 0;

	const nextId = (prefix: string) => {
		counter += 1;
		return `${prefix}${counter}-${Math.floor(random() * 0x7fffffff).toString(36)}`;
	};

	const emit = (status: AppSyncTransportStatus, id: string | null) => {
		if (closed) return;
		try {
			options.onStatus?.(status, id);
		} catch (error) {
			log(`onStatus threw (${errorName(error)})`);
		}
	};

	const send = (message: Record<string, unknown>): boolean => {
		if (!socket) return false;
		try {
			socket.send(JSON.stringify(message));
			return true;
		} catch (error) {
			log(`send failed (${errorName(error)})`);
			return false;
		}
	};

	const authorizationFor = (subscription: Subscription) => {
		let token = subscription.authorization;
		if (token === null) {
			try {
				token = options.getAuthorization();
			} catch (error) {
				log(`getAuthorization threw (${errorName(error)})`);
				token = "";
			}
		}
		return { Authorization: token, host: options.httpDomain };
	};

	const sendSubscribe = (
		subscription: Subscription,
		kind: WireEntry["kind"],
	): string => {
		const wireId = nextId("w");
		wire.set(wireId, { subscription, kind });
		if (kind === "primary") subscription.wireId = wireId;
		send({
			type: "subscribe",
			id: wireId,
			channel: subscription.channel,
			authorization: authorizationFor(subscription),
		});
		return wireId;
	};

	const sendUnsubscribe = (wireId: string) => {
		if (acked) send({ type: "unsubscribe", id: wireId });
	};

	const settleReplacement = (wireId: string, ok: boolean) => {
		const pending = replacements.get(wireId);
		if (!pending) return;
		replacements.delete(wireId);
		timers.clearTimeout(pending.timer);
		if (!ok && wire.get(wireId)?.kind === "replacement") {
			wire.delete(wireId);
			sendUnsubscribe(wireId);
		}
		pending.resolve(ok);
	};

	const clearWatchdog = () => {
		if (watchdog !== null) timers.clearTimeout(watchdog);
		watchdog = null;
	};

	const armWatchdog = (ms: number) => {
		clearWatchdog();
		watchdog = timers.setTimeout(() => {
			watchdog = null;
			if (closed) return;
			log("no keep-alive within the connection timeout; reconnecting");
			emit("TIMED_OUT", null);
			dropSocket();
			scheduleReconnect();
		}, ms);
	};

	/** Forget everything bound to the current socket (subscriptions stay registered). */
	const resetSocketState = () => {
		acked = false;
		clearWatchdog();
		for (const wireId of [...replacements.keys()]) {
			settleReplacement(wireId, false);
		}
		wire.clear();
		for (const subscription of subscriptions.values()) {
			subscription.wireId = null;
			subscription.subscribed = false;
		}
	};

	const dropSocket = () => {
		const current = socket;
		resetSocketState();
		socket = null;
		if (!current) return;
		current.onopen = null;
		current.onmessage = null;
		current.onerror = null;
		current.onclose = null;
		try {
			current.close(1000, "client reconnect");
		} catch {
			// already closing
		}
	};

	const scheduleReconnect = () => {
		if (closed || reconnectTimer !== null) return;
		const delay = computeBackoffDelay(attempt, random);
		attempt += 1;
		reconnectTimer = timers.setTimeout(() => {
			reconnectTimer = null;
			connect();
		}, delay);
	};

	const handleMessage = (data: unknown) => {
		const message = parseMessage(data);
		if (!message) return;
		lastMessageAt = now();
		if (acked) armWatchdog(connectionTimeoutMs);
		const id = typeof message.id === "string" ? message.id : null;
		const entry = id === null ? undefined : wire.get(id);
		switch (message.type) {
			case "connection_ack": {
				if (acked) return;
				const announced = message.connectionTimeoutMs;
				connectionTimeoutMs =
					typeof announced === "number" &&
					Number.isFinite(announced) &&
					announced > 0
						? announced
						: APPSYNC_DEFAULT_CONNECTION_TIMEOUT_MS;
				acked = true;
				attempt = 0;
				armWatchdog(connectionTimeoutMs);
				for (const subscription of subscriptions.values()) {
					sendSubscribe(subscription, "primary");
				}
				return;
			}
			case "subscribe_success": {
				if (!entry || id === null) return;
				const { subscription } = entry;
				if (entry.kind === "replacement") {
					const previous = subscription.wireId;
					entry.kind = "primary";
					subscription.wireId = id;
					if (previous !== null && previous !== id) {
						wire.delete(previous);
						sendUnsubscribe(previous);
					}
					subscription.subscribed = true;
					settleReplacement(id, true);
				} else {
					subscription.subscribed = true;
				}
				emit("SUBSCRIBED", subscription.id);
				return;
			}
			case "subscribe_error": {
				if (!entry || id === null) return;
				log("subscribe rejected");
				if (entry.kind === "replacement") {
					settleReplacement(id, false);
					return;
				}
				wire.delete(id);
				entry.subscription.wireId = null;
				entry.subscription.subscribed = false;
				emit("CHANNEL_ERROR", entry.subscription.id);
				return;
			}
			case "data": {
				if (!entry || entry.kind !== "primary") return;
				const events = Array.isArray(message.event)
					? message.event
					: [message.event];
				for (const event of events) {
					try {
						entry.subscription.onEvent(event);
					} catch (error) {
						log(`onEvent threw (${errorName(error)})`);
					}
				}
				return;
			}
			case "connection_error":
			case "error": {
				log(`server ${message.type}`);
				emit("CHANNEL_ERROR", null);
				if (!acked) {
					dropSocket();
					scheduleReconnect();
				}
				return;
			}
			case "broadcast_error":
				log("broadcast_error");
				return;
			default:
				// ka, unsubscribe_success, unsubscribe_error: nothing to do
				return;
		}
	};

	const connect = () => {
		if (closed) return;
		if (reconnectTimer !== null) timers.clearTimeout(reconnectTimer);
		reconnectTimer = null;
		if (!WebSocketImpl) {
			log("no WebSocket implementation");
			emit("CHANNEL_ERROR", null);
			return;
		}
		let current: WebSocketLike;
		try {
			current = new WebSocketImpl(url, [
				APPSYNC_EVENTS_SUBPROTOCOL,
				appSyncAuthSubprotocol({
					host: options.httpDomain,
					Authorization: options.getAuthorization(),
				}),
			]);
		} catch (error) {
			log(`connect failed (${errorName(error)})`);
			scheduleReconnect();
			return;
		}
		socket = current;
		acked = false;
		current.onopen = () => {
			if (socket !== current) return;
			send({ type: "connection_init" });
		};
		current.onmessage = (event) => {
			if (socket !== current) return;
			handleMessage(event.data);
		};
		current.onerror = () => {
			// a close event follows; reconnect is handled there
		};
		current.onclose = () => {
			if (socket !== current) return;
			socket = null;
			resetSocketState();
			emit("CLOSED", null);
			scheduleReconnect();
		};
		armWatchdog(handshakeTimeoutMs);
	};

	const isConnected = () =>
		!closed &&
		socket !== null &&
		acked &&
		now() - lastMessageAt <= connectionTimeoutMs;

	const subscribe = (
		channel: string,
		onEvent: (rawEvent: unknown) => void,
	): string => {
		const id = nextId("s");
		if (closed) return id;
		const subscription: Subscription = {
			id,
			channel,
			onEvent,
			authorization: null,
			wireId: null,
			subscribed: false,
		};
		subscriptions.set(id, subscription);
		if (acked) sendSubscribe(subscription, "primary");
		return id;
	};

	const unsubscribe = (id: string) => {
		const subscription = subscriptions.get(id);
		if (!subscription) return;
		subscriptions.delete(id);
		for (const [wireId, entry] of [...wire.entries()]) {
			if (entry.subscription !== subscription) continue;
			wire.delete(wireId);
			sendUnsubscribe(wireId);
		}
		for (const [wireId, pending] of [...replacements.entries()]) {
			if (pending.subscription === subscription) {
				settleReplacement(wireId, false);
			}
		}
	};

	const resubscribe = (id: string, authorization: string): Promise<boolean> => {
		const subscription = subscriptions.get(id);
		if (!subscription || closed) return Promise.resolve(false);
		subscription.authorization = authorization;
		if (!acked || !socket) return Promise.resolve(false);
		return new Promise<boolean>((resolve) => {
			const wireId = sendSubscribe(subscription, "replacement");
			const timer = timers.setTimeout(() => {
				settleReplacement(wireId, false);
			}, handshakeTimeoutMs);
			replacements.set(wireId, { subscription, resolve, timer });
		});
	};

	const reconnect = (reconnectOptions: { readonly force?: boolean } = {}) => {
		if (closed) return;
		if (!reconnectOptions.force && isConnected()) {
			for (const subscription of subscriptions.values()) {
				if (subscription.wireId === null) {
					sendSubscribe(subscription, "primary");
				}
			}
			return;
		}
		dropSocket();
		connect();
	};

	const close = () => {
		if (closed) return;
		dropSocket();
		closed = true;
		if (reconnectTimer !== null) timers.clearTimeout(reconnectTimer);
		reconnectTimer = null;
		subscriptions.clear();
	};

	connect();

	return { subscribe, unsubscribe, resubscribe, reconnect, close, isConnected };
};
