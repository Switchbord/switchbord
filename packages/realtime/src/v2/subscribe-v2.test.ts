import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceEventCallbacks } from "../subscribe";
import type { WebSocketLike } from "./appsync-transport";
import type { RealtimeChange, RealtimeTicketResponse } from "./contract";
import type { RealtimeCatchUpResult } from "./seq-tracker";
import { SEQ_TRACKER_MAX_RETRIES } from "./seq-tracker";
import {
	createRealtimeHttpFetchers,
	REALTIME_TICKET_MAX_RETRIES,
	REALTIME_TICKET_SLOW_RETRY_MS,
	type RealtimeTicketResult,
	subscribeToWorkspaceV2,
} from "./subscribe-v2";

const WS = "0b9b1c7e-5d2a-4f53-9c3e-8a1d2b3c4d5e";
const OTHER_WS = "7f6e5d4c-3b2a-4190-8f7e-6d5c4b3a2910";
const CONV = "11111111-2222-4333-8444-555555555555";
const MSG = "22222222-3333-4444-8555-666666666666";
const DRAFT = "33333333-4444-4555-8666-777777777777";
const CHANNEL_A = `/ws/${WS}/0123456789abcdef`;
const CHANNEL_B = `/ws/${WS}/fedcba9876543210`;
const REALTIME_DOMAIN =
	"example-rt.appsync-realtime-api.eu-south-1.amazonaws.com";
const HTTP_DOMAIN = "example-http.appsync-api.eu-south-1.amazonaws.com";
const T0 = new Date("2026-11-18T12:00:00.000Z");

type Sent = Record<string, unknown>;

const createFakeSocketClass = () => {
	const instances: FakeSocket[] = [];
	class FakeSocket implements WebSocketLike {
		readyState = 0;
		onopen: ((event: unknown) => void) | null = null;
		onmessage: ((event: { readonly data: unknown }) => void) | null = null;
		onerror: ((event: unknown) => void) | null = null;
		onclose: ((event: unknown) => void) | null = null;
		readonly url: string;
		readonly protocols: string[];
		readonly sent: Sent[] = [];
		closed = false;
		constructor(url: string, protocols?: string | string[]) {
			this.url = url;
			this.protocols =
				typeof protocols === "string" ? [protocols] : [...(protocols ?? [])];
			instances.push(this);
		}
		send(data: string): void {
			this.sent.push(JSON.parse(data) as Sent);
		}
		close(): void {
			this.closed = true;
			this.readyState = 3;
		}
		open(): void {
			this.readyState = 1;
			this.onopen?.({});
		}
		receive(message: unknown): void {
			this.onmessage?.({ data: JSON.stringify(message) });
		}
		serverClose(): void {
			this.readyState = 3;
			this.onclose?.({ code: 1006 });
		}
		ofType(type: string): Sent[] {
			return this.sent.filter((message) => message.type === type);
		}
	}
	return { FakeSocket, instances };
};

type FakeSocket = InstanceType<
	ReturnType<typeof createFakeSocketClass>["FakeSocket"]
>;

const decodeAuthHeader = (protocol: string): unknown => {
	const base64 = protocol
		.slice("header-".length)
		.replace(/-/g, "+")
		.replace(/_/g, "/");
	const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
	const bytes = Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
	return JSON.parse(new TextDecoder().decode(bytes));
};

const ticketFixture = (
	n: number,
	channel = CHANNEL_A,
	expiresAt = "2026-11-18T12:15:00.000Z",
	headSeq = 40,
): RealtimeTicketResponse => ({
	ticket: `ticket-fixture-${n}`,
	expiresAt,
	channel,
	realtimeDomain: REALTIME_DOMAIN,
	httpDomain: HTTP_DOMAIN,
	headSeq,
});

const okTicket = (ticket: RealtimeTicketResponse): RealtimeTicketResult => ({
	kind: "ok",
	ticket,
});

const change = (
	seq: number,
	type: RealtimeChange["type"],
	ids: RealtimeChange["ids"] = { conversationId: CONV },
	fields: RealtimeChange["fields"] = {},
): RealtimeChange => ({
	v: 2,
	seq,
	type,
	ids,
	fields,
	at: "2026-11-18T12:00:00.000Z",
});

const changesFrame = (changes: RealtimeChange[], workspaceId = WS) => ({
	v: 2,
	kind: "changes",
	workspaceId,
	fromSeq: changes[0]?.seq,
	toSeq: changes.at(-1)?.seq,
	changes,
});

const okPage = (
	after: number,
	changes: RealtimeChange[] = [],
): RealtimeCatchUpResult => ({
	kind: "ok",
	body: {
		v: 2,
		workspaceId: WS,
		after,
		changes,
		nextAfter: changes.at(-1)?.seq ?? after,
		hasMore: false,
		headSeq: changes.at(-1)?.seq ?? after,
	},
});

const flush = async () => {
	for (let index = 0; index < 30; index += 1) await Promise.resolve();
};

type SetupOptions = {
	readonly workspaceId?: string;
	readonly tickets?: RealtimeTicketResult[];
	readonly fetchTicket?: () => Promise<RealtimeTicketResult>;
	readonly fetchChanges?: (after: number) => Promise<RealtimeCatchUpResult>;
	readonly callbacks?: WorkspaceEventCallbacks;
};

const setup = (options: SetupOptions = {}) => {
	const { FakeSocket, instances } = createFakeSocketClass();
	const queue = [...(options.tickets ?? [okTicket(ticketFixture(1))])];
	const fetchTicket = vi.fn(
		options.fetchTicket ??
			(async (): Promise<RealtimeTicketResult> =>
				queue.shift() ?? { kind: "error" }),
	);
	const fetchChanges = vi.fn(
		options.fetchChanges ?? (async (after: number) => okPage(after)),
	);
	const calls: [string, unknown][] = [];
	const record = (name: string) => (payload: Record<string, unknown>) => {
		calls.push([name, payload]);
	};
	const callbacks: WorkspaceEventCallbacks = options.callbacks ?? {
		onMessageNew: record("onMessageNew"),
		onMessageUpdated: record("onMessageUpdated"),
		onConversationUpdated: record("onConversationUpdated"),
		onConversationCreated: record("onConversationCreated"),
		onConnectorDraftRunOutcome: record("onConnectorDraftRunOutcome"),
		onDraftChanged: record("onDraftChanged"),
		onTypingStart: record("onTypingStart"),
		onTypingStop: record("onTypingStop"),
		onConnectionStatus: (status, channel) => {
			calls.push(["status", `${status}|${channel}`]);
		},
	};
	const onUnavailable = vi.fn();
	const onResync = vi.fn();
	const logs: string[] = [];
	const handle = subscribeToWorkspaceV2({
		workspaceId: options.workspaceId ?? WS,
		callbacks,
		fetchTicket,
		fetchChanges,
		WebSocketImpl: FakeSocket,
		random: () => 0,
		onUnavailable,
		onResync,
		logger: (message) => {
			logs.push(message);
		},
	});
	const socket = (index = instances.length - 1): FakeSocket => {
		const found = instances[index];
		if (!found) throw new Error(`no socket #${index}`);
		return found;
	};
	const events = (name: string) =>
		calls.filter(([callName]) => callName === name).map(([, value]) => value);
	const callbackCalls = () =>
		calls.filter(([callName]) => callName !== "status");
	return {
		handle,
		instances,
		socket,
		fetchTicket,
		fetchChanges,
		calls,
		events,
		callbackCalls,
		onUnavailable,
		onResync,
		logs,
	};
};

type Context = ReturnType<typeof setup>;

/** Ticket -> socket -> ack -> subscribe_success: the steady state. */
const connect = async (ctx: Context) => {
	await flush();
	const s = ctx.socket();
	s.open();
	// a long keep-alive window so the watchdog stays out of these tests
	s.receive({ type: "connection_ack", connectionTimeoutMs: 3_600_000 });
	const wire = String(s.ofType("subscribe").at(-1)?.id);
	s.receive({ type: "subscribe_success", id: wire });
	await flush();
	return { s, wire };
};

const deliver = (s: FakeSocket, wire: string, frame: unknown) => {
	s.receive({ type: "data", id: wire, event: JSON.stringify(frame) });
};

const seqsOf = (payloads: unknown[]) =>
	payloads.map((payload) => (payload as { v2Seq?: number }).v2Seq);

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(T0);
});

afterEach(() => {
	vi.useRealTimers();
});

describe("subscribeToWorkspaceV2: start", () => {
	it("falls back when the ticket route is unavailable: onUnavailable once, no socket, no callbacks", async () => {
		const ctx = setup({ tickets: [{ kind: "unavailable" }] });
		await flush();
		expect(ctx.onUnavailable).toHaveBeenCalledTimes(1);
		expect(ctx.instances).toHaveLength(0);
		ctx.handle.reconnect();
		await ctx.handle.catchUp();
		await vi.advanceTimersByTimeAsync(3_600_000);
		expect(ctx.onUnavailable).toHaveBeenCalledTimes(1);
		expect(ctx.fetchTicket).toHaveBeenCalledTimes(1);
		expect(ctx.fetchChanges).not.toHaveBeenCalled();
		expect(ctx.instances).toHaveLength(0);
		expect(ctx.calls).toEqual([]);
		expect(ctx.handle.isConnected()).toBe(false);
	});

	it("subscribes to the ticket channel with the ticket, then catches up from headSeq once subscribed", async () => {
		const ctx = setup();
		await flush();
		const s = ctx.socket();
		expect(s.url).toBe(`wss://${REALTIME_DOMAIN}/event/realtime`);
		expect(decodeAuthHeader(s.protocols[1] ?? "")).toEqual({
			host: HTTP_DOMAIN,
			Authorization: "ticket-fixture-1",
		});
		s.open();
		s.receive({ type: "connection_ack", connectionTimeoutMs: 3_600_000 });
		expect(s.ofType("subscribe")).toEqual([
			{
				type: "subscribe",
				id: expect.any(String),
				channel: CHANNEL_A,
				authorization: { Authorization: "ticket-fixture-1", host: HTTP_DOMAIN },
			},
		]);
		expect(ctx.handle.isConnected()).toBe(false);
		expect(ctx.fetchChanges).not.toHaveBeenCalled();
		s.receive({ type: "subscribe_success", id: s.ofType("subscribe")[0]?.id });
		await flush();
		expect(ctx.events("status")).toEqual(["SUBSCRIBED|realtime:v2"]);
		expect(ctx.fetchChanges.mock.calls).toEqual([[40]]);
		expect(ctx.handle.isConnected()).toBe(true);
	});

	it("never opens a socket when unsubscribed before the ticket arrives", async () => {
		let resolveTicket: (result: RealtimeTicketResult) => void = () => {};
		const ctx = setup({
			fetchTicket: () =>
				new Promise<RealtimeTicketResult>((resolve) => {
					resolveTicket = resolve;
				}),
		});
		ctx.handle.unsubscribe();
		resolveTicket(okTicket(ticketFixture(1)));
		await flush();
		expect(ctx.instances).toHaveLength(0);
		expect(ctx.calls).toEqual([]);
		expect(vi.getTimerCount()).toBe(0);
	});
});

describe("subscribeToWorkspaceV2: change mapping", () => {
	it("maps every change type to the legacy callback with the right ids", async () => {
		const ctx = setup();
		const { s, wire } = await connect(ctx);
		deliver(
			s,
			wire,
			changesFrame([
				change(
					41,
					"message.created",
					{ conversationId: CONV, messageId: MSG },
					{
						direction: "inbound",
						status: "received",
						createdAt: "2026-11-18T12:00:00.000Z",
					},
				),
				change(
					42,
					"message.status",
					{ conversationId: CONV, messageId: MSG },
					{ status: "failed", errorCode: "131026" },
				),
				change(43, "message.updated", { conversationId: CONV, messageId: MSG }),
				change(
					44,
					"conversation.created",
					{ conversationId: CONV },
					{
						status: "open",
					},
				),
				change(
					45,
					"conversation.updated",
					{ conversationId: CONV },
					{
						status: "closed",
						changed: ["status"],
					},
				),
				change(46, "conversation.deleted"),
				change(
					47,
					"draft.changed",
					{ conversationId: CONV, draftId: DRAFT },
					{ status: "pending" },
				),
			]),
		);
		expect(ctx.callbackCalls()).toEqual([
			[
				"onMessageNew",
				{
					conversationId: CONV,
					messageId: MSG,
					direction: "inbound",
					status: "received",
					v2: true,
					v2Seq: 41,
					v2Type: "message.created",
				},
			],
			[
				"onMessageUpdated",
				{
					conversationId: CONV,
					messageId: MSG,
					status: "failed",
					errorCode: "131026",
					v2: true,
					v2Seq: 42,
					v2Type: "message.status",
				},
			],
			[
				"onMessageUpdated",
				{
					conversationId: CONV,
					messageId: MSG,
					v2: true,
					v2Seq: 43,
					v2Type: "message.updated",
				},
			],
			[
				"onConversationCreated",
				{
					conversationId: CONV,
					v2: true,
					v2Seq: 44,
					v2Type: "conversation.created",
					v2Fields: { status: "open" },
				},
			],
			[
				"onConversationUpdated",
				{
					conversationId: CONV,
					v2: true,
					v2Seq: 45,
					v2Type: "conversation.updated",
					v2Fields: { status: "closed", changed: ["status"] },
				},
			],
			[
				"onConversationUpdated",
				{
					conversationId: CONV,
					v2: true,
					v2Seq: 46,
					v2Type: "conversation.deleted",
					v2Fields: {},
				},
			],
			[
				"onDraftChanged",
				{
					conversationId: CONV,
					draftId: DRAFT,
					v2: true,
					v2Seq: 47,
					v2Type: "draft.changed",
				},
			],
		]);
	});

	it("routes draft.changed to onConversationUpdated when onDraftChanged is not provided", async () => {
		const seen: unknown[] = [];
		const ctx = setup({
			callbacks: {
				onConversationUpdated: (payload) => {
					seen.push(payload);
				},
			},
		});
		const { s, wire } = await connect(ctx);
		deliver(
			s,
			wire,
			changesFrame([
				change(41, "draft.changed", { conversationId: CONV, draftId: DRAFT }),
			]),
		);
		expect(seen).toEqual([
			{
				conversationId: CONV,
				draftId: DRAFT,
				v2: true,
				v2Seq: 41,
				v2Type: "draft.changed",
			},
		]);
	});

	it("passes connector draft-run signals to onConnectorDraftRunOutcome, unsequenced", async () => {
		const ctx = setup();
		const { s, wire } = await connect(ctx);
		s.receive({
			type: "data",
			id: wire,
			event: [
				JSON.stringify({
					v: 2,
					kind: "signal",
					workspaceId: WS,
					signal: "connector_draft_run_started",
					payload: { conversationId: CONV },
				}),
				JSON.stringify({
					v: 2,
					kind: "signal",
					workspaceId: WS,
					signal: "connector_draft_run_failed",
					payload: { conversationId: CONV, status: "failed" },
				}),
			],
		});
		expect(ctx.events("onConnectorDraftRunOutcome")).toEqual([
			{
				conversationId: CONV,
				status: "started",
				signal: "connector_draft_run_started",
				v2: true,
			},
			{
				conversationId: CONV,
				status: "failed",
				signal: "connector_draft_run_failed",
				v2: true,
			},
		]);
		expect(ctx.fetchChanges).toHaveBeenCalledTimes(1);
	});

	it("ignores frames for another workspace and malformed frames", async () => {
		const ctx = setup();
		const { s, wire } = await connect(ctx);
		deliver(
			s,
			wire,
			changesFrame([change(41, "conversation.updated")], OTHER_WS),
		);
		deliver(s, wire, {
			v: 2,
			kind: "signal",
			workspaceId: OTHER_WS,
			signal: "connector_draft_run_started",
			payload: { conversationId: CONV },
		});
		s.receive({ type: "data", id: wire, event: "not json" });
		deliver(s, wire, { v: 1, kind: "changes" });
		deliver(s, wire, {
			...changesFrame([change(41, "conversation.updated")]),
			toSeq: 42,
		});
		await flush();
		expect(ctx.callbackCalls()).toEqual([]);
		expect(ctx.fetchChanges).toHaveBeenCalledTimes(1);
		deliver(s, wire, changesFrame([change(41, "conversation.updated")]));
		expect(seqsOf(ctx.events("onConversationUpdated"))).toEqual([41]);
	});

	it("applies a duplicated frame once and fills a gap through fetchChanges, in order", async () => {
		const ctx = setup({
			fetchChanges: async (after) =>
				after === 41
					? okPage(41, [
							change(42, "conversation.updated"),
							change(43, "conversation.updated"),
						])
					: okPage(after),
		});
		const { s, wire } = await connect(ctx);
		const first = changesFrame([change(41, "conversation.updated")]);
		deliver(s, wire, first);
		deliver(s, wire, first);
		deliver(s, wire, changesFrame([change(44, "conversation.updated")]));
		await flush();
		expect(seqsOf(ctx.events("onConversationUpdated"))).toEqual([
			41, 42, 43, 44,
		]);
		expect(ctx.fetchChanges.mock.calls).toEqual([[40], [41]]);
	});

	it("reports an expired cursor once through onResync(headSeq)", async () => {
		let expired = false;
		const ctx = setup({
			fetchChanges: async (after) =>
				expired ? { kind: "expired", headSeq: 90 } : okPage(after),
		});
		const { s, wire } = await connect(ctx);
		expired = true;
		deliver(s, wire, changesFrame([change(50, "conversation.updated")]));
		deliver(s, wire, changesFrame([change(51, "conversation.updated")]));
		await flush();
		expect(ctx.onResync.mock.calls).toEqual([[90]]);
		deliver(s, wire, changesFrame([change(91, "conversation.updated")]));
		expect(seqsOf(ctx.events("onConversationUpdated"))).toEqual([91]);
	});

	it("catches callback exceptions and logs them without payloads", async () => {
		const seen: unknown[] = [];
		const ctx = setup({
			callbacks: {
				onMessageNew: () => {
					throw new Error(`boom ${CONV}`);
				},
				onMessageUpdated: (payload) => {
					seen.push(payload);
				},
				onConnectionStatus: () => {
					throw new Error("status boom");
				},
			},
		});
		const { s, wire } = await connect(ctx);
		expect(() =>
			deliver(
				s,
				wire,
				changesFrame([
					change(
						41,
						"message.created",
						{ conversationId: CONV, messageId: MSG },
						{ direction: "inbound", status: "received" },
					),
					change(42, "message.updated", {
						conversationId: CONV,
						messageId: MSG,
					}),
				]),
			),
		).not.toThrow();
		expect(seen).toHaveLength(1);
		expect(ctx.logs.length).toBeGreaterThan(0);
		const logged = ctx.logs.join("\n");
		expect(logged).not.toContain(CONV);
		expect(logged).not.toContain(MSG);
		expect(logged).not.toContain("boom");
	});
});

describe("subscribeToWorkspaceV2: tickets, rotation, reconnect, teardown", () => {
	it("on channel.rotated fetches a new ticket, subscribes the new channel, unsubscribes the old and catches up", async () => {
		const ctx = setup({
			tickets: [
				okTicket(ticketFixture(1)),
				okTicket(ticketFixture(2, CHANNEL_B, "2026-11-18T12:15:00.000Z", 41)),
			],
		});
		const { s, wire } = await connect(ctx);
		deliver(s, wire, changesFrame([change(41, "channel.rotated", {})]));
		await flush();
		expect(ctx.fetchTicket).toHaveBeenCalledTimes(2);
		const subscribes = s.ofType("subscribe");
		expect(subscribes.map((message) => message.channel)).toEqual([
			CHANNEL_A,
			CHANNEL_B,
		]);
		expect(subscribes[1]?.authorization).toEqual({
			Authorization: "ticket-fixture-2",
			host: HTTP_DOMAIN,
		});
		expect(s.ofType("unsubscribe")).toEqual([
			{ type: "unsubscribe", id: wire },
		]);
		const nextWire = String(subscribes[1]?.id);
		s.receive({ type: "subscribe_success", id: nextWire });
		await flush();
		expect(ctx.fetchChanges.mock.calls).toEqual([[40], [41]]);
		deliver(s, wire, changesFrame([change(42, "conversation.updated")]));
		deliver(s, nextWire, changesFrame([change(42, "conversation.updated")]));
		expect(seqsOf(ctx.events("onConversationUpdated"))).toEqual([42]);
		expect(ctx.instances).toHaveLength(1);
		expect(ctx.callbackCalls().map(([name]) => name)).toEqual([
			"onConversationUpdated",
		]);
	});

	it("refreshes the ticket 120 s before expiresAt by resubscribing on the same socket, then catches up", async () => {
		const ctx = setup({
			tickets: [
				okTicket(ticketFixture(1)),
				okTicket(ticketFixture(2, CHANNEL_A, "2026-11-18T12:30:00.000Z")),
			],
		});
		const { s, wire } = await connect(ctx);
		const catchUps = ctx.fetchChanges.mock.calls.length;
		await vi.advanceTimersByTimeAsync(13 * 60_000 - 1);
		expect(ctx.fetchTicket).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1);
		await flush();
		expect(ctx.fetchTicket).toHaveBeenCalledTimes(2);
		const replacement = s.ofType("subscribe").at(-1);
		expect(replacement).toMatchObject({
			channel: CHANNEL_A,
			authorization: { Authorization: "ticket-fixture-2", host: HTTP_DOMAIN },
		});
		expect(replacement?.id).not.toBe(wire);
		s.receive({ type: "subscribe_success", id: replacement?.id });
		await flush();
		expect(s.ofType("unsubscribe")).toEqual([
			{ type: "unsubscribe", id: wire },
		]);
		expect(ctx.instances).toHaveLength(1);
		expect(ctx.fetchChanges.mock.calls.length).toBe(catchUps + 1);
		// the next refresh is scheduled from the new expiresAt (12:28)
		await vi.advanceTimersByTimeAsync(15 * 60_000 - 1);
		expect(ctx.fetchTicket).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(1);
		expect(ctx.fetchTicket).toHaveBeenCalledTimes(3);
	});

	it("reconnects with the new ticket when the same-socket resubscribe fails", async () => {
		const ctx = setup({
			tickets: [
				okTicket(ticketFixture(1)),
				okTicket(ticketFixture(2, CHANNEL_A, "2026-11-18T12:30:00.000Z")),
			],
		});
		const { s } = await connect(ctx);
		await vi.advanceTimersByTimeAsync(13 * 60_000);
		await flush();
		const replacement = s.ofType("subscribe").at(-1);
		s.receive({ type: "subscribe_error", id: replacement?.id, errors: [] });
		await flush();
		expect(ctx.instances).toHaveLength(2);
		expect(s.closed).toBe(true);
		expect(decodeAuthHeader(ctx.socket().protocols[1] ?? "")).toEqual({
			host: HTTP_DOMAIN,
			Authorization: "ticket-fixture-2",
		});
	});

	it("re-tickets when the connection itself is rejected before connection_ack", async () => {
		const ctx = setup({
			tickets: [okTicket(ticketFixture(1)), okTicket(ticketFixture(2))],
		});
		await flush();
		const first = ctx.socket();
		first.open();
		first.receive({
			type: "error",
			errors: [{ errorType: "UnauthorizedException" }],
		});
		expect(ctx.events("status")).toEqual(["CHANNEL_ERROR|realtime:v2"]);
		expect(first.closed).toBe(true);
		await vi.advanceTimersByTimeAsync(500);
		await flush();
		expect(ctx.fetchTicket).toHaveBeenCalledTimes(2);
		expect(decodeAuthHeader(ctx.socket().protocols[1] ?? "")).toEqual({
			host: HTTP_DOMAIN,
			Authorization: "ticket-fixture-2",
		});
		expect(ctx.handle.isConnected()).toBe(false);
	});

	it("reconnect(): a healthy socket re-reports SUBSCRIBED and catches up; a dead one reconnects at once", async () => {
		const ctx = setup();
		const { s } = await connect(ctx);
		const before = ctx.fetchChanges.mock.calls.length;
		ctx.handle.reconnect();
		await flush();
		expect(ctx.instances).toHaveLength(1);
		expect(ctx.fetchChanges.mock.calls.length).toBe(before + 1);
		expect(ctx.events("status").at(-1)).toBe("SUBSCRIBED|realtime:v2");
		s.serverClose();
		expect(ctx.events("status").at(-1)).toBe("CLOSED|realtime:v2");
		expect(ctx.handle.isConnected()).toBe(false);
		ctx.handle.reconnect();
		expect(ctx.instances).toHaveLength(2);
		const next = ctx.socket();
		next.open();
		next.receive({ type: "connection_ack", connectionTimeoutMs: 3_600_000 });
		expect(next.ofType("subscribe").map((message) => message.channel)).toEqual([
			CHANNEL_A,
		]);
		next.receive({
			type: "subscribe_success",
			id: next.ofType("subscribe")[0]?.id,
		});
		await flush();
		expect(ctx.handle.isConnected()).toBe(true);
		expect(ctx.fetchChanges.mock.calls.length).toBe(before + 3);
	});

	it("unsubscribe() stops everything: socket closed, no timers, no callback afterwards", async () => {
		let resolvePending: (result: RealtimeCatchUpResult) => void = () => {};
		let calls = 0;
		const ctx = setup({
			fetchChanges: (after) => {
				calls += 1;
				if (calls === 1) return Promise.resolve(okPage(after));
				return new Promise<RealtimeCatchUpResult>((resolve) => {
					resolvePending = resolve;
				});
			},
		});
		const { s, wire } = await connect(ctx);
		deliver(s, wire, changesFrame([change(43, "conversation.updated")]));
		expect(ctx.fetchChanges).toHaveBeenCalledTimes(2);
		ctx.handle.unsubscribe();
		expect(s.closed).toBe(true);
		expect(vi.getTimerCount()).toBe(0);
		resolvePending(
			okPage(40, [
				change(41, "conversation.updated"),
				change(42, "conversation.updated"),
			]),
		);
		deliver(s, wire, changesFrame([change(41, "conversation.updated")]));
		s.serverClose();
		ctx.handle.reconnect();
		await ctx.handle.catchUp();
		await vi.advanceTimersByTimeAsync(3_600_000);
		expect(ctx.callbackCalls()).toEqual([]);
		expect(ctx.events("status")).toEqual(["SUBSCRIBED|realtime:v2"]);
		expect(ctx.fetchTicket).toHaveBeenCalledTimes(1);
		expect(ctx.fetchChanges).toHaveBeenCalledTimes(2);
		expect(ctx.instances).toHaveLength(1);
		expect(ctx.handle.isConnected()).toBe(false);
	});
});

const authOf = (s: FakeSocket) => decodeAuthHeader(s.protocols[1] ?? "");

describe("subscribeToWorkspaceV2: isolation guards and ticket recovery (review B2, notes 1 and 11)", () => {
	it("pins M6: a ticket whose channel belongs to another workspace opens no socket and is retried with backoff", async () => {
		const ctx = setup({
			tickets: [
				okTicket(ticketFixture(1, `/ws/${OTHER_WS}/0123456789abcdef`)),
				okTicket(ticketFixture(2)),
			],
		});
		await flush();
		expect(ctx.instances).toHaveLength(0);
		expect(ctx.events("status")).toEqual(["CHANNEL_ERROR|realtime:v2"]);
		await vi.advanceTimersByTimeAsync(499);
		expect(ctx.fetchTicket).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1);
		const { s } = await connect(ctx);
		expect(ctx.fetchTicket).toHaveBeenCalledTimes(2);
		expect(ctx.instances).toHaveLength(1);
		expect(authOf(s)).toEqual({
			host: HTTP_DOMAIN,
			Authorization: "ticket-fixture-2",
		});
		expect(s.ofType("subscribe").map((message) => message.channel)).toEqual([
			CHANNEL_A,
		]);
	});

	it("pins M5: a catch-up answer for another workspace delivers nothing, keeps the cursor and resyncs once after the retries", async () => {
		const ctx = setup({
			fetchChanges: async (after) => ({
				kind: "ok",
				body: {
					v: 2,
					workspaceId: OTHER_WS,
					after,
					changes: [
						change(
							41,
							"message.created",
							{ conversationId: CONV, messageId: MSG },
							{ direction: "inbound" },
						),
					],
					nextAfter: 41,
					hasMore: false,
					headSeq: 41,
				},
			}),
		});
		const { s, wire } = await connect(ctx);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(ctx.callbackCalls()).toEqual([]);
		expect(ctx.fetchChanges.mock.calls).toEqual(
			Array.from({ length: SEQ_TRACKER_MAX_RETRIES + 1 }, () => [40]),
		);
		expect(ctx.onResync.mock.calls).toEqual([[40]]);
		expect(ctx.logs).toContain("catch-up answered for another workspace");
		deliver(s, wire, changesFrame([change(41, "conversation.updated")]));
		expect(seqsOf(ctx.events("onConversationUpdated"))).toEqual([41]);
	});

	it("note 1: after the retry cap keeps re-ticketing slowly, and the new ticket replaces the stale one on the socket", async () => {
		const ctx = setup({
			tickets: [
				okTicket(ticketFixture(1)),
				...Array.from(
					{ length: REALTIME_TICKET_MAX_RETRIES + 1 },
					(): RealtimeTicketResult => ({ kind: "error" }),
				),
				okTicket(ticketFixture(2, CHANNEL_A, "2026-11-18T12:45:00.000Z")),
			],
		});
		const { s } = await connect(ctx);
		// refresh at 13 min, then 6 backed-off retries (0.5 + 1 + 2 + 4 + 8 + 15 s): all fail
		await vi.advanceTimersByTimeAsync(13 * 60_000);
		await vi.advanceTimersByTimeAsync(30_500);
		expect(ctx.fetchTicket).toHaveBeenCalledTimes(
			REALTIME_TICKET_MAX_RETRIES + 2,
		);
		s.serverClose();
		await vi.advanceTimersByTimeAsync(REALTIME_TICKET_SLOW_RETRY_MS - 1);
		expect(ctx.fetchTicket).toHaveBeenCalledTimes(
			REALTIME_TICKET_MAX_RETRIES + 2,
		);
		const reconnects = ctx.instances.slice(1);
		expect(reconnects.length).toBeGreaterThan(0);
		for (const socket of reconnects) {
			expect(authOf(socket)).toMatchObject({
				Authorization: "ticket-fixture-1",
			});
		}
		await vi.advanceTimersByTimeAsync(1);
		await flush();
		expect(ctx.fetchTicket).toHaveBeenCalledTimes(
			REALTIME_TICKET_MAX_RETRIES + 3,
		);
		expect(authOf(ctx.socket())).toEqual({
			host: HTTP_DOMAIN,
			Authorization: "ticket-fixture-2",
		});
	});

	it("note 1: re-tickets at once when the socket drops with an expired ticket (e.g. a tab that slept)", async () => {
		const ctx = setup({
			tickets: [
				okTicket(ticketFixture(1)),
				okTicket(ticketFixture(2, CHANNEL_A, "2026-11-18T12:45:00.000Z")),
			],
		});
		const { s } = await connect(ctx);
		// the clock jumps past expiresAt while no timer runs
		vi.setSystemTime(new Date("2026-11-18T12:20:00.000Z"));
		s.serverClose();
		await flush();
		expect(ctx.fetchTicket).toHaveBeenCalledTimes(2);
		expect(ctx.instances).toHaveLength(2);
		expect(authOf(ctx.socket())).toEqual({
			host: HTTP_DOMAIN,
			Authorization: "ticket-fixture-2",
		});
	});

	it("note 1: a clock that makes every ticket look expired cannot turn socket drops into a ticket loop", async () => {
		const ctx = setup({
			tickets: Array.from({ length: 40 }, (_, index) =>
				okTicket(
					ticketFixture(index + 1, CHANNEL_A, "2026-11-18T11:59:00.000Z"),
				),
			),
		});
		await connect(ctx);
		for (let index = 0; index < 10; index += 1) {
			ctx.socket().serverClose();
			await vi.advanceTimersByTimeAsync(1_000);
		}
		expect(ctx.fetchTicket).toHaveBeenCalledTimes(1);
	});

	it("note 11: a non-canonical workspaceId falls back at once: onUnavailable once, no ticket, no socket", async () => {
		const ctx = setup({ workspaceId: WS.toUpperCase() });
		expect(ctx.onUnavailable).not.toHaveBeenCalled();
		await flush();
		expect(ctx.onUnavailable).toHaveBeenCalledTimes(1);
		expect(ctx.fetchTicket).not.toHaveBeenCalled();
		expect(ctx.instances).toHaveLength(0);
	});
});

describe("createRealtimeHttpFetchers", () => {
	type FakeResponse = {
		readonly status: number;
		readonly ok: boolean;
		readonly json: () => Promise<unknown>;
	};
	const response = (status: number, body: unknown): FakeResponse => ({
		status,
		ok: status >= 200 && status < 300,
		json: async () => body,
	});

	it("maps the ticket route: 404 -> unavailable, valid 200 -> ok, anything else -> error", async () => {
		const fetchImpl = vi.fn(
			async (_url: string, _init?: RequestInit): Promise<FakeResponse> =>
				response(404, { error: "not_found" }),
		);
		const { fetchTicket } = createRealtimeHttpFetchers({ fetchImpl });
		await expect(fetchTicket()).resolves.toEqual({ kind: "unavailable" });
		expect(fetchImpl).toHaveBeenCalledWith(
			"/api/realtime/ticket",
			expect.objectContaining({
				method: "POST",
				credentials: "same-origin",
				cache: "no-store",
			}),
		);
		fetchImpl.mockResolvedValueOnce(response(200, ticketFixture(1)));
		await expect(fetchTicket()).resolves.toEqual(okTicket(ticketFixture(1)));
		fetchImpl.mockResolvedValueOnce(response(200, { ticket: 1 }));
		await expect(fetchTicket()).resolves.toEqual({ kind: "error" });
		fetchImpl.mockResolvedValueOnce(response(403, { error: "forbidden" }));
		await expect(fetchTicket()).resolves.toEqual({ kind: "error" });
		fetchImpl.mockRejectedValueOnce(new TypeError("network down"));
		await expect(fetchTicket()).resolves.toEqual({ kind: "error" });
	});

	it("maps the catch-up route: valid 200 -> ok, 410 -> expired(headSeq), invalid -> error", async () => {
		const body = {
			v: 2,
			workspaceId: WS,
			after: 7,
			changes: [change(8, "conversation.updated")],
			nextAfter: 8,
			hasMore: false,
			headSeq: 8,
		};
		const fetchImpl = vi.fn(
			async (_url: string, _init?: RequestInit): Promise<FakeResponse> =>
				response(200, body),
		);
		const { fetchChanges } = createRealtimeHttpFetchers({ fetchImpl });
		await expect(fetchChanges(7)).resolves.toEqual({ kind: "ok", body });
		expect(fetchImpl).toHaveBeenCalledWith(
			"/api/realtime/changes?after=7&limit=500",
			expect.objectContaining({ method: "GET", cache: "no-store" }),
		);
		fetchImpl.mockResolvedValueOnce(
			response(410, { error: "cursor_expired", headSeq: 99 }),
		);
		await expect(fetchChanges(7)).resolves.toEqual({
			kind: "expired",
			headSeq: 99,
		});
		fetchImpl.mockResolvedValueOnce(
			response(200, { ...body, changes: [{ seq: 8 }] }),
		);
		await expect(fetchChanges(7)).resolves.toEqual({ kind: "error" });
		fetchImpl.mockResolvedValueOnce(response(500, {}));
		await expect(fetchChanges(7)).resolves.toEqual({ kind: "error" });
	});
});
