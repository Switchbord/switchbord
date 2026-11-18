/**
 * BORD-1102 (RT-4a): `subscribeToWorkspaceV2()` drives the existing
 * `WorkspaceEventCallbacks` from AppSync Events instead of Supabase Realtime.
 * Browser-safe. Design: impl/adr/rt.md §4.6.
 *
 * Flow: ticket (`POST /api/realtime/ticket`) → one AppSync socket subscribed
 * to the ticket's channel → frames parsed with the C2 contract → changes go
 * through the seq tracker (gaps and reconnects catch up through
 * `GET /api/realtime/changes`) → legacy callbacks. Payloads carry ids, enums
 * and seqs only (no bodies), so hosts treat them as "refetch this
 * conversation" hints, or apply status deltas.
 *
 * The handle is a superset of the legacy `{unsubscribe, reconnect}` handle.
 * `unavailable` (route off / 404) calls `onUnavailable()` once and stops, so
 * the host can fall back to the legacy Supabase subscribe.
 */
import type { WorkspaceEventCallbacks } from "../subscribe";
import {
	type AppSyncEventsTransport,
	type AppSyncTransportStatus,
	computeBackoffDelay,
	createAppSyncEventsTransport,
	defaultRealtimeLogger,
	defaultRealtimeTimers,
	errorName,
	type RealtimeTimers,
	type WebSocketConstructorLike,
} from "./appsync-transport";
import {
	parseRealtimeChange,
	parseRealtimeFrame,
	parseWorkspaceChannelPath,
	REALTIME_CATCH_UP_MAX_LIMIT,
	REALTIME_CATCH_UP_PATH,
	REALTIME_EVENT_VERSION,
	REALTIME_TICKET_MAX_BYTES,
	REALTIME_TICKET_PATH,
	REALTIME_TICKET_REFRESH_LEAD_SECONDS,
	REALTIME_UUID_PATTERN,
	type RealtimeCatchUpResponse,
	type RealtimeChange,
	type RealtimeSignal,
	type RealtimeTicketResponse,
} from "./contract";
import {
	createSeqTracker,
	type RealtimeCatchUpResult,
	type SeqTracker,
} from "./seq-tracker";

export type RealtimeTicketResult =
	| { readonly kind: "ok"; readonly ticket: RealtimeTicketResponse }
	/** Route off (404): the host falls back to the legacy subscribe. */
	| { readonly kind: "unavailable" }
	| { readonly kind: "error" };

export type SubscribeToWorkspaceV2Options = {
	readonly workspaceId: string;
	readonly callbacks: WorkspaceEventCallbacks;
	/** Must not throw (a throw counts as `error`). See `createRealtimeHttpFetchers`. */
	readonly fetchTicket: () => Promise<RealtimeTicketResult>;
	readonly fetchChanges: (after: number) => Promise<RealtimeCatchUpResult>;
	readonly WebSocketImpl?: WebSocketConstructorLike;
	readonly now?: () => number;
	readonly timers?: RealtimeTimers;
	readonly random?: () => number;
	/** Called at most once; no other callback fires afterwards. */
	readonly onUnavailable?: () => void;
	/** Changes were lost (410, unrecoverable gap): do one broad refresh. */
	readonly onResync?: (headSeq: number) => void;
	/** Short messages only: never payloads, tickets or channel keys. */
	readonly logger?: (message: string) => void;
};

/** Superset of the legacy `subscribeToWorkspace()` handle. */
export type WorkspaceSubscriptionV2 = {
	readonly unsubscribe: () => void;
	/** Wake/heartbeat: re-ticket if due, reconnect if unhealthy, then catch up. */
	readonly reconnect: () => void;
	readonly catchUp: () => Promise<void>;
	readonly isConnected: () => boolean;
};

/** The `channel` argument of `onConnectionStatus` (the channel path holds the key). */
export const REALTIME_V2_STATUS_CHANNEL = "realtime:v2";
/** Never re-ticket more often than this, even with a skewed client clock. */
export const REALTIME_TICKET_MIN_REFRESH_DELAY_MS = 30_000;
/** Ticket/subscribe failures retried with backoff before the slow retry below. */
export const REALTIME_TICKET_MAX_RETRIES = 6;
/**
 * After that, re-ticket at this pace instead of stopping: the transport keeps
 * reconnecting with the last ticket, which expires, so only a new ticket can
 * bring the connection back.
 */
export const REALTIME_TICKET_SLOW_RETRY_MS = 300_000;

const SIGNAL_STATUS: Readonly<Record<RealtimeSignal, string>> = {
	connector_draft_run_started: "started",
	connector_draft_run_completed: "completed",
	connector_draft_run_failed: "failed",
};

const HOSTNAME_PATTERN = /^[A-Za-z0-9.-]{1,253}$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const isCount = (value: unknown): value is number =>
	typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

const stringField = (
	fields: RealtimeChange["fields"],
	key: string,
): string | undefined => {
	const value = fields[key];
	return typeof value === "string" ? value : undefined;
};

/** Shape check of a ticket response (the route is same-origin, but stay strict). */
export const isRealtimeTicketResponse = (
	value: unknown,
): value is RealtimeTicketResponse =>
	isRecord(value) &&
	typeof value.ticket === "string" &&
	value.ticket.length > 0 &&
	value.ticket.length <= REALTIME_TICKET_MAX_BYTES &&
	typeof value.expiresAt === "string" &&
	Number.isFinite(Date.parse(value.expiresAt)) &&
	parseWorkspaceChannelPath(value.channel) !== null &&
	typeof value.realtimeDomain === "string" &&
	HOSTNAME_PATTERN.test(value.realtimeDomain) &&
	typeof value.httpDomain === "string" &&
	HOSTNAME_PATTERN.test(value.httpDomain) &&
	isCount(value.headSeq);

/** Strict parse of a catch-up body; null when anything is off. */
export const parseRealtimeCatchUpResponse = (
	value: unknown,
): RealtimeCatchUpResponse | null => {
	if (!isRecord(value) || value.v !== REALTIME_EVENT_VERSION) return null;
	if (
		typeof value.workspaceId !== "string" ||
		!REALTIME_UUID_PATTERN.test(value.workspaceId)
	) {
		return null;
	}
	if (!isCount(value.after) || !isCount(value.nextAfter)) return null;
	if (!isCount(value.headSeq) || typeof value.hasMore !== "boolean") {
		return null;
	}
	if (!Array.isArray(value.changes)) return null;
	const changes: RealtimeChange[] = [];
	for (const item of value.changes) {
		const parsed = parseRealtimeChange(item);
		if (!parsed) return null;
		changes.push(parsed);
	}
	return {
		v: REALTIME_EVENT_VERSION,
		workspaceId: value.workspaceId,
		after: value.after,
		changes,
		nextAfter: value.nextAfter,
		hasMore: value.hasMore,
		headSeq: value.headSeq,
	};
};

type FetchResponseLike = {
	readonly status: number;
	readonly ok: boolean;
	readonly json: () => Promise<unknown>;
};

export type RealtimeHttpFetchersOptions = {
	readonly fetchImpl?: (
		input: string,
		init?: RequestInit,
	) => Promise<FetchResponseLike>;
	/** Defaults to same-origin relative URLs. */
	readonly baseUrl?: string;
	readonly limit?: number;
	/** Per request; a hung request must not wedge the single-flight callers. */
	readonly timeoutMs?: number;
};

export const REALTIME_HTTP_TIMEOUT_MS = 10_000;

/**
 * Same-origin fetchers for the ticket and catch-up routes (RT-3):
 * ticket 404 → `unavailable`; catch-up 410 → `expired`; anything unexpected → `error`.
 */
export const createRealtimeHttpFetchers = (
	options: RealtimeHttpFetchersOptions = {},
): {
	readonly fetchTicket: () => Promise<RealtimeTicketResult>;
	readonly fetchChanges: (after: number) => Promise<RealtimeCatchUpResult>;
} => {
	const fetchImpl =
		options.fetchImpl ??
		((input: string, init?: RequestInit) => globalThis.fetch(input, init));
	const baseUrl = options.baseUrl ?? "";
	const timeoutMs = options.timeoutMs ?? REALTIME_HTTP_TIMEOUT_MS;
	const limit = Math.min(
		Math.max(1, Math.floor(options.limit ?? REALTIME_CATCH_UP_MAX_LIMIT)),
		REALTIME_CATCH_UP_MAX_LIMIT,
	);
	const request = async (
		url: string,
		method: "GET" | "POST",
	): Promise<FetchResponseLike> => {
		const controller =
			typeof AbortController === "function" ? new AbortController() : null;
		const timer = controller
			? globalThis.setTimeout(() => controller.abort(), timeoutMs)
			: undefined;
		try {
			return await fetchImpl(url, {
				method,
				credentials: "same-origin",
				cache: "no-store",
				headers: { accept: "application/json" },
				...(controller ? { signal: controller.signal } : {}),
			});
		} finally {
			globalThis.clearTimeout(timer);
		}
	};

	const fetchTicket = async (): Promise<RealtimeTicketResult> => {
		try {
			const response = await request(
				`${baseUrl}${REALTIME_TICKET_PATH}`,
				"POST",
			);
			if (response.status === 404) return { kind: "unavailable" };
			if (!response.ok) return { kind: "error" };
			const body = await response.json();
			return isRealtimeTicketResponse(body)
				? { kind: "ok", ticket: body }
				: { kind: "error" };
		} catch {
			return { kind: "error" };
		}
	};

	const fetchChanges = async (
		after: number,
	): Promise<RealtimeCatchUpResult> => {
		try {
			const response = await request(
				`${baseUrl}${REALTIME_CATCH_UP_PATH}?after=${encodeURIComponent(String(after))}&limit=${limit}`,
				"GET",
			);
			if (response.status === 410) {
				const body = await response.json();
				return isRecord(body) && isCount(body.headSeq)
					? { kind: "expired", headSeq: body.headSeq }
					: { kind: "error" };
			}
			if (!response.ok) return { kind: "error" };
			const body = parseRealtimeCatchUpResponse(await response.json());
			return body ? { kind: "ok", body } : { kind: "error" };
		} catch {
			return { kind: "error" };
		}
	};

	return { fetchTicket, fetchChanges };
};

export const subscribeToWorkspaceV2 = (
	options: SubscribeToWorkspaceV2Options,
): WorkspaceSubscriptionV2 => {
	const { workspaceId, callbacks } = options;
	const timers = options.timers ?? defaultRealtimeTimers;
	const now = options.now ?? Date.now;
	const random = options.random ?? Math.random;
	const log = options.logger ?? defaultRealtimeLogger;

	let disposed = false;
	let unavailable = false;
	let ticket: RealtimeTicketResponse | null = null;
	/** `now()` when the current ticket arrived. */
	let ticketReceivedAt = 0;
	let transport: AppSyncEventsTransport | null = null;
	let tracker: SeqTracker | null = null;
	let subscriptionId: string | null = null;
	let subscribed = false;
	/** A ticket is needed before the subscription can work again. */
	let needsTicket = false;
	let failures = 0;
	let ticketTimer: unknown = null;
	let ticketTask: Promise<void> | null = null;
	let ticketRerun = false;

	const active = () => !disposed && !unavailable;

	const invoke = <T>(
		name: string,
		callback: ((payload: T) => void) | undefined,
		payload: T,
	) => {
		if (!active() || !callback) return;
		try {
			callback(payload);
		} catch (error) {
			log(`callback ${name} threw (${errorName(error)})`);
		}
	};

	const reportStatus = (status: AppSyncTransportStatus) => {
		if (!active() || !callbacks.onConnectionStatus) return;
		try {
			callbacks.onConnectionStatus(status, REALTIME_V2_STATUS_CHANNEL);
		} catch (error) {
			log(`callback onConnectionStatus threw (${errorName(error)})`);
		}
	};

	const clearTicketTimer = () => {
		if (ticketTimer !== null) timers.clearTimeout(ticketTimer);
		ticketTimer = null;
	};

	const setTicketTimer = (delay: number) => {
		clearTicketTimer();
		if (!active()) return;
		ticketTimer = timers.setTimeout(() => {
			ticketTimer = null;
			requestTicket();
		}, delay);
	};

	const refreshLeadMs = REALTIME_TICKET_REFRESH_LEAD_SECONDS * 1000;

	const ticketExpiring = () =>
		!ticket || Date.parse(ticket.expiresAt) - now() <= refreshLeadMs;

	const scheduleRefresh = () => {
		if (!ticket) return;
		setTicketTimer(
			Math.max(
				REALTIME_TICKET_MIN_REFRESH_DELAY_MS,
				Date.parse(ticket.expiresAt) - refreshLeadMs - now(),
			),
		);
	};

	const teardown = () => {
		clearTicketTimer();
		tracker?.dispose();
		transport?.close();
		tracker = null;
		transport = null;
		subscriptionId = null;
		subscribed = false;
	};

	const becomeUnavailable = () => {
		if (!active()) return;
		teardown();
		unavailable = true;
		try {
			options.onUnavailable?.();
		} catch (error) {
			log(`onUnavailable threw (${errorName(error)})`);
		}
	};

	/** Ticket fetch or subscribe failed: back off, bounded, then re-ticket slowly. */
	const noteFailure = () => {
		needsTicket = true;
		failures += 1;
		if (!subscribed) reportStatus("CHANNEL_ERROR");
		if (failures > REALTIME_TICKET_MAX_RETRIES) {
			log("realtime ticket/subscribe keeps failing; retrying slowly");
			setTicketTimer(REALTIME_TICKET_SLOW_RETRY_MS);
			return;
		}
		setTicketTimer(computeBackoffDelay(failures - 1, random));
	};

	const dispatch = (change: RealtimeChange) => {
		const { conversationId, messageId } = change.ids;
		const base = {
			...(conversationId ? { conversationId } : {}),
			v2: true,
			v2Seq: change.seq,
			v2Type: change.type,
		};
		const withMessage = messageId ? { messageId } : {};
		switch (change.type) {
			case "message.created": {
				const direction = stringField(change.fields, "direction");
				const status = stringField(change.fields, "status");
				invoke("onMessageNew", callbacks.onMessageNew, {
					...base,
					...withMessage,
					...(direction ? { direction } : {}),
					...(status ? { status } : {}),
				});
				return;
			}
			case "message.status": {
				const status = stringField(change.fields, "status");
				const errorCode = stringField(change.fields, "errorCode");
				invoke("onMessageUpdated", callbacks.onMessageUpdated, {
					...base,
					...withMessage,
					...(status ? { status } : {}),
					...(errorCode ? { errorCode } : {}),
				});
				return;
			}
			case "message.updated":
				// No status: the host refetches the conversation.
				invoke("onMessageUpdated", callbacks.onMessageUpdated, {
					...base,
					...withMessage,
				});
				return;
			case "conversation.created":
				invoke("onConversationCreated", callbacks.onConversationCreated, {
					...base,
					v2Fields: change.fields,
				});
				return;
			case "conversation.updated":
			case "conversation.deleted":
				invoke("onConversationUpdated", callbacks.onConversationUpdated, {
					...base,
					v2Fields: change.fields,
				});
				return;
			case "draft.changed": {
				const draftId =
					change.ids.draftId ?? stringField(change.fields, "draftId");
				const payload = { ...base, ...(draftId ? { draftId } : {}) };
				if (callbacks.onDraftChanged) {
					invoke("onDraftChanged", callbacks.onDraftChanged, payload);
				} else {
					invoke(
						"onConversationUpdated",
						callbacks.onConversationUpdated,
						payload,
					);
				}
				return;
			}
			case "channel.rotated":
				// A member was removed: the old channel goes quiet. Re-ticket.
				requestTicket();
				return;
			default:
				return;
		}
	};

	const onRawEvent = (raw: unknown) => {
		if (!active()) return;
		const frame = parseRealtimeFrame(raw);
		if (!frame) {
			log("dropped an invalid frame");
			return;
		}
		if (frame.workspaceId !== workspaceId) {
			log("dropped a frame for another workspace");
			return;
		}
		if (frame.kind === "signal") {
			const status =
				typeof frame.payload.status === "string"
					? frame.payload.status
					: SIGNAL_STATUS[frame.signal];
			invoke(
				"onConnectorDraftRunOutcome",
				callbacks.onConnectorDraftRunOutcome,
				{ ...frame.payload, status, signal: frame.signal, v2: true },
			);
			return;
		}
		tracker?.push(frame);
	};

	const handleTransportStatus = (
		status: AppSyncTransportStatus,
		id: string | null,
	) => {
		if (!active()) return;
		if (id !== null && id !== subscriptionId) return;
		if (status === "SUBSCRIBED") {
			subscribed = true;
			failures = 0;
			reportStatus(status);
			// Closes the ticket→subscribe window and any outage before this.
			void tracker?.catchUp();
			return;
		}
		if (id === null && status === "CHANNEL_ERROR") {
			// Connection-level error. Subscribed: the socket and subscription may
			// be intact, so only report it. Not subscribed (e.g. the connect was
			// rejected before connection_ack): re-ticket, with backoff.
			if (subscribed) reportStatus(status);
			else noteFailure();
			return;
		}
		subscribed = false;
		if (status === "CHANNEL_ERROR") {
			noteFailure();
			return;
		}
		reportStatus(status);
		// The socket dropped; the transport reconnects with the current ticket.
		// If that one has (nearly) expired, e.g. after a sleeping tab, the
		// reconnect cannot succeed: fetch a new ticket first. A failing ticket
		// flow keeps its own backoff, and a skewed clock (every ticket looks
		// expired) gets at most one such re-ticket per min refresh delay.
		if (
			id === null &&
			failures === 0 &&
			!ticketTask &&
			ticketExpiring() &&
			now() - ticketReceivedAt >= REALTIME_TICKET_MIN_REFRESH_DELAY_MS
		) {
			requestTicket();
		}
	};

	const guardedFetchChanges = async (
		after: number,
	): Promise<RealtimeCatchUpResult> => {
		try {
			const result = await options.fetchChanges(after);
			if (result.kind === "ok" && result.body.workspaceId !== workspaceId) {
				log("catch-up answered for another workspace");
				return { kind: "error" };
			}
			return result;
		} catch (error) {
			log(`fetchChanges threw (${errorName(error)})`);
			return { kind: "error" };
		}
	};

	const openTransport = (current: RealtimeTicketResponse) => {
		tracker = createSeqTracker({
			initialCursor: current.headSeq,
			fetchChanges: guardedFetchChanges,
			onChanges: (changes) => {
				for (const item of changes) {
					if (!active()) return;
					dispatch(item);
				}
			},
			onResync: (headSeq) => {
				invoke("onResync", options.onResync, headSeq);
			},
			timers,
			random,
			logger: log,
		});
		transport = createAppSyncEventsTransport({
			realtimeDomain: current.realtimeDomain,
			httpDomain: current.httpDomain,
			getAuthorization: () => ticket?.ticket ?? "",
			WebSocketImpl: options.WebSocketImpl,
			timers,
			random,
			now,
			logger: log,
			onStatus: handleTransportStatus,
		});
		subscriptionId = transport.subscribe(current.channel, onRawEvent);
	};

	const runTicket = async () => {
		let result: RealtimeTicketResult;
		try {
			result = await options.fetchTicket();
		} catch (error) {
			log(`fetchTicket threw (${errorName(error)})`);
			result = { kind: "error" };
		}
		if (!active()) return;
		if (result.kind === "unavailable") {
			becomeUnavailable();
			return;
		}
		if (
			result.kind !== "ok" ||
			!isRealtimeTicketResponse(result.ticket) ||
			parseWorkspaceChannelPath(result.ticket.channel)?.workspaceId !==
				workspaceId
		) {
			noteFailure();
			return;
		}
		const previous = ticket;
		const next = result.ticket;
		ticket = next;
		ticketReceivedAt = now();
		needsTicket = false;
		scheduleRefresh();
		if (!transport || !tracker) {
			openTransport(next);
			return;
		}
		if (previous && previous.channel !== next.channel) {
			// Rotation: subscribe the new channel, drop the old one; the new
			// subscription's SUBSCRIBED triggers the catch-up.
			const old = subscriptionId;
			subscribed = false;
			subscriptionId = transport.subscribe(next.channel, onRawEvent);
			if (old !== null) transport.unsubscribe(old);
			return;
		}
		if (subscriptionId === null) return;
		const swapped = await transport.resubscribe(subscriptionId, next.ticket);
		if (!active() || swapped) return;
		// Same-socket swap failed: a new socket authorizes with the new ticket.
		transport.reconnect({ force: true });
	};

	/** Single-flight ticket fetch; a request during one schedules a trailing run. */
	const requestTicket = () => {
		if (!active()) return;
		if (ticketTask) {
			ticketRerun = true;
			return;
		}
		clearTicketTimer();
		const task = (async () => {
			try {
				do {
					ticketRerun = false;
					await runTicket();
				} while (ticketRerun && active());
			} catch (error) {
				log(`ticket flow failed (${errorName(error)})`);
			} finally {
				ticketTask = null;
			}
		})();
		ticketTask = task;
	};

	const reconnect = () => {
		if (!active()) return;
		if (ticketTask) {
			// A ticket is on its way; it re-subscribes (or reconnects) itself.
		} else if (!transport || needsTicket || ticketExpiring()) {
			failures = 0;
			requestTicket();
		} else if (transport.isConnected() && subscribed) {
			reportStatus("SUBSCRIBED");
		} else {
			transport.reconnect();
		}
		void tracker?.catchUp();
	};

	const catchUp = () =>
		active() && tracker ? tracker.catchUp() : Promise.resolve();

	const isConnected = () =>
		active() && subscribed && transport?.isConnected() === true;

	const unsubscribe = () => {
		if (disposed) return;
		teardown();
		disposed = true;
	};

	if (REALTIME_UUID_PATTERN.test(workspaceId)) {
		requestTicket();
	} else {
		// Tickets and frames carry the canonical id, so nothing would ever
		// match: fall back to the legacy subscribe (after this call returns).
		log("workspaceId is not a canonical uuid; realtime v2 unavailable");
		void Promise.resolve().then(becomeUnavailable);
	}

	return { unsubscribe, reconnect, catchUp, isConnected };
};
