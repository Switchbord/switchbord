import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	APPSYNC_EVENTS_SUBPROTOCOL,
	type AppSyncTransportStatus,
	computeBackoffDelay,
	createAppSyncEventsTransport,
	RECONNECT_BASE_DELAY_MS,
	RECONNECT_MAX_DELAY_MS,
	type WebSocketLike,
} from "./appsync-transport";

const REALTIME_DOMAIN =
	"example-rt.appsync-realtime-api.eu-south-1.amazonaws.com";
const HTTP_DOMAIN = "example-http.appsync-api.eu-south-1.amazonaws.com";
const WS = "0b9b1c7e-5d2a-4f53-9c3e-8a1d2b3c4d5e";
const CHANNEL_A = `/ws/${WS}/0123456789abcdef`;
const CHANNEL_B = `/ws/${WS}/fedcba9876543210`;
const SUBSCRIPTION_ID = /^[a-zA-Z0-9-_+]{1,128}$/;

type Sent = Record<string, unknown>;

/** A WebSocket double: records what the client sends, lets the test play the server. */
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
		ack(connectionTimeoutMs = 300_000): void {
			this.receive({ type: "connection_ack", connectionTimeoutMs });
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

const decodeAuthHeader = (protocol: string): unknown => {
	const base64 = protocol
		.slice("header-".length)
		.replace(/-/g, "+")
		.replace(/_/g, "/");
	const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
	const bytes = Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
	return JSON.parse(new TextDecoder().decode(bytes));
};

const setup = (random: () => number = () => 0) => {
	const { FakeSocket, instances } = createFakeSocketClass();
	const statuses: [AppSyncTransportStatus, string | null][] = [];
	let authorization = "ticket-fixture-1";
	const transport = createAppSyncEventsTransport({
		realtimeDomain: REALTIME_DOMAIN,
		httpDomain: HTTP_DOMAIN,
		getAuthorization: () => authorization,
		WebSocketImpl: FakeSocket,
		random,
		onStatus: (status, id) => {
			statuses.push([status, id]);
		},
		logger: () => {},
	});
	const socket = (index = instances.length - 1) => {
		const found = instances[index];
		if (!found) throw new Error(`no socket #${index}`);
		return found;
	};
	const setAuthorization = (value: string) => {
		authorization = value;
	};
	return { transport, instances, statuses, socket, setAuthorization };
};

type Context = ReturnType<typeof setup>;

const connectAndSubscribe = (ctx: Context, channel = CHANNEL_A) => {
	const events: unknown[] = [];
	const id = ctx.transport.subscribe(channel, (event) => {
		events.push(event);
	});
	const s = ctx.socket();
	s.open();
	s.ack();
	const wire = String(s.ofType("subscribe").at(-1)?.id);
	s.receive({ type: "subscribe_success", id: wire });
	return { id, events, wire, s };
};

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

describe("AppSync Events transport: protocol", () => {
	it("opens wss://<realtimeDomain>/event/realtime with the event subprotocol and a base64url auth header", () => {
		const ctx = setup();
		expect(ctx.instances).toHaveLength(1);
		const s = ctx.socket();
		expect(s.url).toBe(`wss://${REALTIME_DOMAIN}/event/realtime`);
		expect(s.protocols).toHaveLength(2);
		expect(s.protocols[0]).toBe("aws-appsync-event-ws");
		expect(APPSYNC_EVENTS_SUBPROTOCOL).toBe("aws-appsync-event-ws");
		const header = s.protocols[1] ?? "";
		// base64url: no '+', '/' or '=' padding
		expect(header).toMatch(/^header-[A-Za-z0-9_-]+$/);
		expect(decodeAuthHeader(header)).toEqual({
			host: HTTP_DOMAIN,
			Authorization: "ticket-fixture-1",
		});
	});

	it("sends connection_init on open and subscribes only after connection_ack, with per-message authorization", () => {
		const ctx = setup();
		const id = ctx.transport.subscribe(CHANNEL_A, () => {});
		expect(id).toMatch(SUBSCRIPTION_ID);
		const s = ctx.socket();
		s.open();
		expect(s.sent).toEqual([{ type: "connection_init" }]);
		s.ack();
		expect(s.ofType("subscribe")).toEqual([
			{
				type: "subscribe",
				id: expect.stringMatching(SUBSCRIPTION_ID),
				channel: CHANNEL_A,
				authorization: {
					Authorization: "ticket-fixture-1",
					host: HTTP_DOMAIN,
				},
			},
		]);
		const second = ctx.transport.subscribe(CHANNEL_B, () => {});
		expect(second).not.toBe(id);
		const wireIds = s.ofType("subscribe").map((message) => message.id);
		expect(wireIds).toHaveLength(2);
		expect(new Set(wireIds).size).toBe(2);
		for (const wireId of wireIds)
			expect(String(wireId)).toMatch(SUBSCRIPTION_ID);
	});

	it("maps subscribe_success, subscribe_error, error and close to the legacy status strings", () => {
		const ctx = setup();
		const a = ctx.transport.subscribe(CHANNEL_A, () => {});
		const b = ctx.transport.subscribe(CHANNEL_B, () => {});
		const s = ctx.socket();
		s.open();
		s.ack();
		const [wireA, wireB] = s.ofType("subscribe").map((message) => message.id);
		s.receive({ type: "subscribe_success", id: wireA });
		s.receive({
			type: "subscribe_error",
			id: wireB,
			errors: [{ errorType: "UnauthorizedException" }],
		});
		s.receive({ type: "error", errors: [{ errorType: "UnknownOperation" }] });
		s.serverClose();
		expect(ctx.statuses).toEqual([
			["SUBSCRIBED", a],
			["CHANNEL_ERROR", b],
			["CHANNEL_ERROR", null],
			["CLOSED", null],
		]);
	});

	it("delivers data events sent as one JSON string or as an array of strings", () => {
		const ctx = setup();
		const { events, wire, s } = connectAndSubscribe(ctx);
		s.receive({ type: "data", id: wire, event: '{"n":1}' });
		s.receive({ type: "data", id: wire, event: ['{"n":2}', '{"n":3}'] });
		s.receive({ type: "data", id: "someone-else", event: '{"n":4}' });
		s.receive({ type: "broadcast_error", id: wire, errors: [] });
		s.receive({ type: "unsubscribe_success", id: "someone-else" });
		expect(events).toEqual(['{"n":1}', '{"n":2}', '{"n":3}']);
	});

	it("unsubscribe(id) tells the server and stops delivery", () => {
		const ctx = setup();
		const { id, events, wire, s } = connectAndSubscribe(ctx);
		ctx.transport.unsubscribe(id);
		expect(s.ofType("unsubscribe")).toEqual([
			{ type: "unsubscribe", id: wire },
		]);
		s.receive({ type: "data", id: wire, event: "{}" });
		expect(events).toEqual([]);
	});
});

describe("AppSync Events transport: keep-alive watchdog", () => {
	it("reconnects when nothing arrives within connectionTimeoutMs; ka re-arms the watchdog", () => {
		const ctx = setup();
		connectAndSubscribe(ctx);
		vi.advanceTimersByTime(299_999);
		ctx.socket(0).receive({ type: "ka" });
		vi.advanceTimersByTime(299_999);
		expect(ctx.statuses.map(([status]) => status)).not.toContain("TIMED_OUT");
		expect(ctx.transport.isConnected()).toBe(true);
		vi.advanceTimersByTime(2);
		expect(ctx.statuses.at(-1)).toEqual(["TIMED_OUT", null]);
		expect(ctx.socket(0).closed).toBe(true);
		expect(ctx.transport.isConnected()).toBe(false);
		expect(ctx.instances).toHaveLength(1);
		vi.advanceTimersByTime(RECONNECT_BASE_DELAY_MS);
		expect(ctx.instances).toHaveLength(2);
	});

	it("uses the connectionTimeoutMs announced in connection_ack", () => {
		const ctx = setup();
		ctx.transport.subscribe(CHANNEL_A, () => {});
		ctx.socket().open();
		ctx.socket().ack(10_000);
		vi.advanceTimersByTime(9_999);
		expect(ctx.statuses).toEqual([]);
		vi.advanceTimersByTime(2);
		expect(ctx.statuses).toEqual([["TIMED_OUT", null]]);
	});

	it("times out a handshake that never receives connection_ack", () => {
		const ctx = setup();
		ctx.socket().open();
		vi.advanceTimersByTime(15_001);
		expect(ctx.statuses).toEqual([["TIMED_OUT", null]]);
		expect(ctx.socket(0).closed).toBe(true);
	});
});

describe("AppSync Events transport: backoff and re-subscribe", () => {
	it("keeps every delay within [d/2, d] for d = min(30 s, 1 s * 2^attempt)", () => {
		for (let attempt = 0; attempt <= 12; attempt += 1) {
			const ceiling = Math.min(
				RECONNECT_MAX_DELAY_MS,
				RECONNECT_BASE_DELAY_MS * 2 ** attempt,
			);
			for (const r of [0, 0.25, 0.5, 0.75, 0.999999]) {
				const delay = computeBackoffDelay(attempt, () => r);
				expect(delay).toBeGreaterThanOrEqual(ceiling / 2);
				expect(delay).toBeLessThanOrEqual(ceiling);
			}
		}
		expect(computeBackoffDelay(0, () => 0)).toBe(500);
		expect(computeBackoffDelay(40, () => 0.999999)).toBe(30_000);
		// jitter: the same attempt spreads over the window
		expect(computeBackoffDelay(3, () => 0)).toBe(4_000);
		expect(computeBackoffDelay(3, () => 0.5)).toBe(6_000);
	});

	it("grows the delay between failed connection attempts and resets it on connection_ack", () => {
		const ctx = setup();
		const waits: number[] = [];
		for (let failure = 0; failure < 7; failure += 1) {
			const count = ctx.instances.length;
			ctx.socket().serverClose();
			let waited = 0;
			while (ctx.instances.length === count) {
				vi.advanceTimersByTime(100);
				waited += 100;
				if (waited > 60_000) throw new Error("no reconnect");
			}
			waits.push(waited);
		}
		expect(waits).toEqual([500, 1_000, 2_000, 4_000, 8_000, 15_000, 15_000]);
		ctx.socket().open();
		ctx.socket().ack();
		const count = ctx.instances.length;
		ctx.socket().serverClose();
		vi.advanceTimersByTime(499);
		expect(ctx.instances).toHaveLength(count);
		vi.advanceTimersByTime(1);
		expect(ctx.instances).toHaveLength(count + 1);
	});

	it("re-subscribes every active channel on the new socket once it is acked", () => {
		const ctx = setup();
		const eventsB: unknown[] = [];
		ctx.transport.subscribe(CHANNEL_A, () => {});
		ctx.transport.subscribe(CHANNEL_B, (event) => {
			eventsB.push(event);
		});
		const first = ctx.socket();
		first.open();
		first.ack();
		const dropped = ctx.transport.subscribe(CHANNEL_B, () => {});
		ctx.transport.unsubscribe(dropped);
		first.serverClose();
		expect(ctx.statuses.at(-1)).toEqual(["CLOSED", null]);
		vi.advanceTimersByTime(RECONNECT_BASE_DELAY_MS);
		const second = ctx.socket();
		expect(second).not.toBe(first);
		second.open();
		expect(second.ofType("subscribe")).toEqual([]);
		ctx.setAuthorization("ticket-fixture-2");
		second.ack();
		const subscribes = second.ofType("subscribe");
		expect(subscribes.map((message) => message.channel)).toEqual([
			CHANNEL_A,
			CHANNEL_B,
		]);
		expect(subscribes.map((message) => message.authorization)).toEqual([
			{ Authorization: "ticket-fixture-2", host: HTTP_DOMAIN },
			{ Authorization: "ticket-fixture-2", host: HTTP_DOMAIN },
		]);
		second.receive({ type: "data", id: subscribes[1]?.id, event: "{}" });
		expect(eventsB).toEqual(["{}"]);
	});

	it("resubscribe(id, authorization) swaps the subscription on the same socket", async () => {
		const ctx = setup();
		const { id, events, wire, s } = connectAndSubscribe(ctx);
		const result = ctx.transport.resubscribe(id, "ticket-fixture-2");
		const replacement = s.ofType("subscribe").at(-1);
		expect(replacement).toMatchObject({
			type: "subscribe",
			channel: CHANNEL_A,
			authorization: { Authorization: "ticket-fixture-2", host: HTTP_DOMAIN },
		});
		expect(replacement?.id).not.toBe(wire);
		// the old subscription keeps delivering until the new one is confirmed
		expect(s.ofType("unsubscribe")).toEqual([]);
		s.receive({ type: "data", id: wire, event: '"old"' });
		s.receive({ type: "subscribe_success", id: replacement?.id });
		await expect(result).resolves.toBe(true);
		expect(s.ofType("unsubscribe")).toEqual([
			{ type: "unsubscribe", id: wire },
		]);
		s.receive({ type: "data", id: wire, event: '"late-old"' });
		s.receive({ type: "data", id: replacement?.id, event: '"new"' });
		expect(events).toEqual(['"old"', '"new"']);
		expect(ctx.instances).toHaveLength(1);
		expect(ctx.statuses.at(-1)).toEqual(["SUBSCRIBED", id]);
	});

	it("resubscribe resolves false when the new subscribe is rejected and keeps the old one", async () => {
		const ctx = setup();
		const { id, events, wire, s } = connectAndSubscribe(ctx);
		const result = ctx.transport.resubscribe(id, "ticket-fixture-2");
		const replacement = s.ofType("subscribe").at(-1);
		s.receive({ type: "subscribe_error", id: replacement?.id, errors: [] });
		await expect(result).resolves.toBe(false);
		expect(s.ofType("unsubscribe").map((message) => message.id)).not.toContain(
			wire,
		);
		s.receive({ type: "data", id: wire, event: '"still-old"' });
		expect(events).toEqual(['"still-old"']);
	});

	it("reconnect(): no-op on a healthy socket, immediate new socket when forced or unhealthy", () => {
		const ctx = setup();
		connectAndSubscribe(ctx);
		ctx.transport.reconnect();
		expect(ctx.instances).toHaveLength(1);
		ctx.transport.reconnect({ force: true });
		expect(ctx.instances).toHaveLength(2);
		expect(ctx.socket(0).closed).toBe(true);
		ctx.socket(1).serverClose();
		ctx.transport.reconnect();
		// immediately, without waiting for the backoff timer (which is cancelled)
		expect(ctx.instances).toHaveLength(3);
		vi.advanceTimersByTime(14_000);
		expect(ctx.instances).toHaveLength(3);
	});

	it("close() stops everything: socket closed, no timers, no statuses, no reconnects", () => {
		const ctx = setup();
		const { s } = connectAndSubscribe(ctx);
		const statusCount = ctx.statuses.length;
		ctx.transport.close();
		expect(s.closed).toBe(true);
		expect(vi.getTimerCount()).toBe(0);
		s.serverClose();
		ctx.transport.reconnect();
		ctx.transport.subscribe(CHANNEL_B, () => {});
		vi.advanceTimersByTime(3_600_000);
		expect(ctx.instances).toHaveLength(1);
		expect(ctx.statuses).toHaveLength(statusCount);
		expect(ctx.transport.isConnected()).toBe(false);
	});
});
