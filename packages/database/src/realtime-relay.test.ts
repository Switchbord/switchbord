// BORD-1102 (ADR RT §4.4, PR RT-3): wiring between @repo/database and the
// @repo/realtime relay. Keys are generated at test time; no AWS (the relay
// functions are spies; the ticket signer and the authorizer are real).
import { generateKeyPairSync } from "node:crypto";
import {
	REALTIME_CATCH_UP_DEFAULT_LIMIT,
	REALTIME_CATCH_UP_MAX_LIMIT,
	REALTIME_RETENTION_DAYS,
	REALTIME_SIGNALS,
	REALTIME_SWEEP_MIN_INTERVAL_MS,
	resolveRealtimeBackend,
} from "@repo/realtime/v2";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRealtimeAuthorizer } from "../../realtime/src/authorizer/handler";
import { verifyRealtimeTicket } from "../../realtime/src/ticket/ticket";

const loads = vi.hoisted(() => ({ server: 0 }));
const relay = vi.hoisted(() => ({
	scheduleRealtimeFlush: vi.fn(),
	publishRealtimeSignal: vi.fn(),
	runRealtimeRelaySweep: vi.fn(),
}));

// Tripwire: counts evaluations of @repo/realtime/server. The ticket signer
// stays real; the relay entry points are spies.
vi.mock("@repo/realtime/server", async (importOriginal) => {
	loads.server += 1;
	const actual = await importOriginal<typeof import("@repo/realtime/server")>();
	return { ...actual, ...relay };
});

const admin = vi.hoisted(() => ({ rpc: vi.fn() }));
const createAdminClient = vi.hoisted(() => vi.fn(() => admin));
vi.mock("./admin-client", () => ({ createAdminClient }));

const wiring = await import("./realtime-relay");

const WS_A = "3f1c2b8e-1d2a-4c5b-9e7f-0a1b2c3d4e5f";
const WS_B = "7a6b5c4d-3e2f-4a1b-8c9d-0e1f2a3b4c5d";
const CONVERSATION = "9b2f7a10-4c3d-4e5f-8a9b-0c1d2e3f4a5b";
const RUN = "0f0e0d0c-0b0a-4908-8706-050403020100";
const SUFFIX_A = "0123456789abcdef";
const HTTP_DOMAIN = "rt3testapi.appsync-api.eu-south-1.amazonaws.com";
const REALTIME_DOMAIN =
	"rt3testapi.appsync-realtime-api.eu-south-1.amazonaws.com";

const FLAG_OFF_VALUES = [
	undefined,
	"",
	"supabase",
	" SUPABASE ",
	"appsync-v2",
	"off",
	"true",
	"1",
];

const setBackend = (value: string | undefined) => {
	if (value === undefined) vi.stubEnv("REALTIME_BACKEND", undefined);
	else vi.stubEnv("REALTIME_BACKEND", value);
};

const change = (seq: number) => ({
	v: 2,
	seq,
	type: "message.created",
	ids: { conversationId: CONVERSATION },
	fields: { status: "sent", direction: "outbound" },
	at: "2026-11-18T10:00:00.000Z",
});

const sinceRpc = (data: unknown, error: { message: string } | null = null) => ({
	rpc: vi.fn(async () => ({ data, error })),
});

beforeEach(() => {
	vi.clearAllMocks();
	wiring.resetRealtimeRelayWiringForTests();
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

// Must stay the first suite: the tripwire counts module evaluations, and the
// flag-on suites below load @repo/realtime/server.
describe("flag off: nothing is imported, built or called", () => {
	it.each(FLAG_OFF_VALUES)("REALTIME_BACKEND=%j", async (value) => {
		setBackend(value);
		expect(wiring.resolveServerRealtimeBackend()).toBe("supabase");
		expect(wiring.isRealtimeRelayEnabled()).toBe(false);
		await wiring.scheduleRealtimeFlushForWorkspace(WS_A);
		await wiring.publishRealtimeSignalForWorkspace(
			WS_A,
			"connector_draft_run_failed",
			{ runId: RUN },
		);
		await wiring.relayBroadcastEvent(WS_A, "message_received", {});
		await expect(wiring.runRealtimeRelaySweepTick(admin)).resolves.toEqual({
			status: "disabled",
		});
		expect(loads.server).toBe(0);
		expect(createAdminClient).not.toHaveBeenCalled();
		expect(admin.rpc).not.toHaveBeenCalled();
		for (const spy of Object.values(relay)) expect(spy).not.toHaveBeenCalled();
	});
});

describe("parity with the @repo/realtime contract (local copies stay import-free)", () => {
	it.each([
		...FLAG_OFF_VALUES,
		"appsync",
		" AppSync ",
		"both",
		"BOTH\t",
	])("backend %j", (value) => {
		expect(
			wiring.resolveServerRealtimeBackend({ REALTIME_BACKEND: value }),
		).toBe(resolveRealtimeBackend(value));
	});

	it("constants and signal names", () => {
		expect(wiring.REALTIME_SWEEP_MIN_MS).toBe(REALTIME_SWEEP_MIN_INTERVAL_MS);
		expect(wiring.REALTIME_CATCH_UP_LIMIT_DEFAULT).toBe(
			REALTIME_CATCH_UP_DEFAULT_LIMIT,
		);
		expect(wiring.REALTIME_CATCH_UP_LIMIT_MAX).toBe(
			REALTIME_CATCH_UP_MAX_LIMIT,
		);
		expect(wiring.REALTIME_PRUNE_OLDER_THAN).toBe(
			`${REALTIME_RETENTION_DAYS} days`,
		);
		expect([...wiring.REALTIME_SIGNAL_EVENTS].sort()).toEqual(
			[...REALTIME_SIGNALS].sort(),
		);
	});
});

describe("flag on: producer hooks", () => {
	it.each([
		"both",
		"appsync",
	])("%s: schedules one flush bound to the admin client", async (value) => {
		setBackend(value);
		expect(wiring.isRealtimeRelayEnabled()).toBe(true);
		await wiring.scheduleRealtimeFlushForWorkspace(WS_A);
		expect(relay.scheduleRealtimeFlush).toHaveBeenCalledTimes(1);
		const [workspaceId, getDb] = relay.scheduleRealtimeFlush.mock.calls[0];
		expect(workspaceId).toBe(WS_A);
		expect(createAdminClient).not.toHaveBeenCalled();
		expect(getDb()).toBe(admin);
	});

	it("broadcast hook: every event flushes; draft-run events also signal with an allow-listed payload", async () => {
		setBackend("both");
		await wiring.relayBroadcastEvent(WS_A, "message_received", {
			conversationId: CONVERSATION,
		});
		expect(relay.scheduleRealtimeFlush).toHaveBeenCalledTimes(1);
		expect(relay.publishRealtimeSignal).not.toHaveBeenCalled();

		await wiring.relayBroadcastEvent(WS_A, "connector_draft_run_failed", {
			runId: RUN,
			conversationId: CONVERSATION,
			status: "failed",
			reason: "connector said: call me at +1 555 0100",
			connectorStatus: "http_502",
			route: "draft_reply",
			noReplyReason: "has spaces, not a token",
			nested: { deep: true },
			count: 3,
		});
		expect(relay.scheduleRealtimeFlush).toHaveBeenCalledTimes(2);
		expect(relay.publishRealtimeSignal).toHaveBeenCalledTimes(1);
		const [workspaceId, signal, payload] =
			relay.publishRealtimeSignal.mock.calls[0];
		expect(workspaceId).toBe(WS_A);
		expect(signal).toBe("connector_draft_run_failed");
		expect(payload).toEqual({
			runId: RUN,
			conversationId: CONVERSATION,
			status: "failed",
			connectorStatus: "http_502",
			route: "draft_reply",
		});
	});

	it("never throws, even when the relay does", async () => {
		setBackend("appsync");
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		relay.scheduleRealtimeFlush.mockImplementationOnce(() => {
			throw new Error("boom");
		});
		await expect(
			wiring.relayBroadcastEvent(WS_A, "message_received", {}),
		).resolves.toBeUndefined();
		await expect(
			wiring.publishRealtimeSignalForWorkspace(WS_A, "not_a_signal", {}),
		).resolves.toBeUndefined();
		expect(relay.publishRealtimeSignal).not.toHaveBeenCalled();
	});
});

describe("resolveRealtimeSweepIntervalMs (default and minimum 30 s)", () => {
	it.each([
		[undefined, 30_000],
		["", 30_000],
		["45000", 45_000],
		["29999", 30_000],
		["1000", 30_000],
		["-5", 30_000],
		["abc", 30_000],
		["4.5e4", 30_000],
		["99999999999", 3_600_000],
	])("%j -> %d", (value, expected) => {
		expect(
			wiring.resolveRealtimeSweepIntervalMs({
				REALTIME_SWEEP_INTERVAL_MS: value,
			}),
		).toBe(expected);
	});
});

describe("runRealtimeRelaySweepTick", () => {
	const sweepResult = {
		ok: true,
		pending: 1,
		published: 1,
		idle: 0,
		busy: 0,
		errors: 0,
		changes: 3,
		skipped: 0,
	};

	it("sweeps every tick and prunes at most hourly", async () => {
		setBackend("both");
		vi.spyOn(console, "info").mockImplementation(() => undefined);
		relay.runRealtimeRelaySweep.mockResolvedValue(sweepResult);
		admin.rpc.mockResolvedValue({ data: 4, error: null });
		let now = 1_000_000;
		const tick = () =>
			wiring.runRealtimeRelaySweepTick(admin, { now: () => now });

		await expect(tick()).resolves.toMatchObject({ status: "ran", pruned: 4 });
		expect(relay.runRealtimeRelaySweep).toHaveBeenCalledWith({ db: admin });
		expect(admin.rpc).toHaveBeenCalledTimes(1);
		expect(admin.rpc).toHaveBeenCalledWith("realtime_prune_changes", {
			p_older_than: "7 days",
			p_limit: 10_000,
		});

		now += 30_000;
		await expect(tick()).resolves.toMatchObject({
			status: "ran",
			pruned: null,
		});
		now += 3_600_000 - 30_000 - 1;
		await tick();
		expect(admin.rpc).toHaveBeenCalledTimes(1);
		now += 1;
		await tick();
		expect(admin.rpc).toHaveBeenCalledTimes(2);
		expect(relay.runRealtimeRelaySweep).toHaveBeenCalledTimes(4);

		// A full prune batch means more is due: the next tick prunes again.
		admin.rpc.mockResolvedValueOnce({ data: 10_000, error: null });
		now += 3_600_000;
		await tick();
		now += 30_000;
		await tick();
		expect(admin.rpc).toHaveBeenCalledTimes(4);
	});

	it("is single-flight: a tick during a running sweep is skipped", async () => {
		setBackend("appsync");
		let release: (value: typeof sweepResult) => void = () => undefined;
		relay.runRealtimeRelaySweep.mockReturnValueOnce(
			new Promise((resolve) => {
				release = resolve;
			}),
		);
		admin.rpc.mockResolvedValue({ data: 0, error: null });
		const first = wiring.runRealtimeRelaySweepTick(admin);
		await vi.waitFor(() =>
			expect(relay.runRealtimeRelaySweep).toHaveBeenCalledTimes(1),
		);
		await expect(wiring.runRealtimeRelaySweepTick(admin)).resolves.toEqual({
			status: "skipped_in_flight",
		});
		release(sweepResult);
		await expect(first).resolves.toMatchObject({ status: "ran" });
		expect(relay.runRealtimeRelaySweep).toHaveBeenCalledTimes(1);
	});

	it("never throws when the sweep or the prune fails", async () => {
		setBackend("both");
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		relay.runRealtimeRelaySweep.mockRejectedValueOnce(new Error("down"));
		await expect(wiring.runRealtimeRelaySweepTick(admin)).resolves.toEqual({
			status: "failed",
		});
		relay.runRealtimeRelaySweep.mockResolvedValueOnce(sweepResult);
		admin.rpc.mockResolvedValueOnce({ data: null, error: { message: "x" } });
		await expect(
			wiring.runRealtimeRelaySweepTick(admin),
		).resolves.toMatchObject({ status: "ran", pruned: null });
	});
});

describe("parseRealtimeCatchUpQuery", () => {
	it.each([
		["after=0", { ok: true, after: 0, limit: 200 }],
		["after=41&limit=1", { ok: true, after: 41, limit: 1 }],
		["after=41&limit=500", { ok: true, after: 41, limit: 500 }],
		[
			"after=9007199254740991",
			{ ok: true, after: 9007199254740991, limit: 200 },
		],
	])("%s", (query, expected) => {
		expect(
			wiring.parseRealtimeCatchUpQuery(new URLSearchParams(query)),
		).toEqual(expected);
	});

	it.each([
		"",
		"after=",
		"after=-1",
		"after=1.5",
		"after=abc",
		"after=1e3",
		"after=%201",
		"after=9007199254740992",
		"after=1&after=2",
		"after=1&limit=0",
		"after=1&limit=501",
		"after=1&limit=abc",
		"after=1&limit=",
	])("rejects %j", (query) => {
		expect(
			wiring.parseRealtimeCatchUpQuery(new URLSearchParams(query)).ok,
		).toBe(false);
	});
});

describe("readRealtimeChangesSince", () => {
	const read = (data: unknown, after: number, limit = 200) => {
		const db = sinceRpc(data);
		return {
			db,
			result: wiring.readRealtimeChangesSince(
				{ workspaceId: WS_A, after, limit },
				db,
			),
		};
	};

	it("returns the page after N for the given workspace only", async () => {
		const { db, result } = read(
			{
				changes: [change(4), change(5), change(6)],
				head_seq: 9,
				min_retained_seq: 1,
				has_more: true,
			},
			3,
			3,
		);
		await expect(result).resolves.toEqual({
			kind: "ok",
			body: {
				v: 2,
				workspaceId: WS_A,
				after: 3,
				changes: [change(4), change(5), change(6)],
				nextAfter: 6,
				hasMore: true,
				headSeq: 9,
			},
		});
		expect(db.rpc).toHaveBeenCalledWith("realtime_changes_since", {
			p_workspace_id: WS_A,
			p_after: 3,
			p_limit: 3,
		});
	});

	it.each([
		["after = min_retained - 1 is still complete", 4, 5, 9, "ok"],
		["after = min_retained - 2 lost a change", 3, 5, 9, "expired"],
		["after = head (nothing new)", 9, 5, 9, "ok"],
		["after > head (cursor from the future)", 10, 5, 9, "expired"],
		["all pruned, head > after", 3, null, 9, "expired"],
		["all pruned, head = after", 9, null, 9, "ok"],
		["empty stream", 0, null, 0, "ok"],
	] as const)("410 boundary: %s", async (_name, after, min, head, kind) => {
		const changes =
			kind === "ok" && after < head
				? Array.from({ length: head - after }, (_, i) => change(after + 1 + i))
				: [];
		const { result } = read(
			{
				changes,
				head_seq: head,
				min_retained_seq: min,
				has_more: false,
			},
			after,
		);
		const outcome = await result;
		expect(outcome.kind).toBe(kind);
		if (outcome.kind === "expired") expect(outcome.headSeq).toBe(head);
		if (outcome.kind === "ok") {
			expect(outcome.body.nextAfter).toBe(after < head ? head : after);
		}
	});

	it("a hole inside the retained range (out-of-order prune) is expired", async () => {
		const { result } = read(
			{
				changes: [change(4), change(6)],
				head_seq: 6,
				min_retained_seq: 4,
				has_more: false,
			},
			3,
		);
		await expect(result).resolves.toEqual({ kind: "expired", headSeq: 6 });
	});

	it("an invalid change or an RPC error is an error, never a partial page", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const bad = { ...change(4), ids: { workspaceId: WS_B } };
		await expect(
			read(
				{ changes: [bad], head_seq: 4, min_retained_seq: 1, has_more: false },
				3,
			).result,
		).resolves.toMatchObject({ kind: "error" });
		const db = sinceRpc(null, { message: "permission denied" });
		await expect(
			wiring.readRealtimeChangesSince(
				{ workspaceId: WS_A, after: 0, limit: 1 },
				db,
			),
		).resolves.toMatchObject({ kind: "error" });
	});
});

describe("issueRealtimeTicket", () => {
	const { privateKey, publicKey } = generateKeyPairSync("ec", {
		namedCurve: "P-256",
	});
	const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
	const spki = publicKey.export({ type: "spki", format: "pem" }).toString();
	const KID = "rt3-test-1";
	const UID = "5d1c9e2a-7b3f-4a6e-9c8d-1e2f3a4b5c6d";
	const NOW = Date.UTC(2026, 10, 18, 12, 0, 0);

	const configure = (overrides: Record<string, string | undefined> = {}) => {
		const env: Record<string, string | undefined> = {
			REALTIME_BACKEND: "both",
			REALTIME_TICKET_PRIVATE_KEY: pem,
			REALTIME_TICKET_KEY_ID: KID,
			REALTIME_APPSYNC_HTTP_DOMAIN: HTTP_DOMAIN,
			REALTIME_APPSYNC_REALTIME_DOMAIN: REALTIME_DOMAIN,
			...overrides,
		};
		for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
	};

	const ensureDb = (data: unknown = { channel_key: SUFFIX_A, last_seq: 42 }) =>
		sinceRpc(data);

	const authorize = createRealtimeAuthorizer({
		ticketPublicKeys: JSON.stringify({ [KID]: spki }),
		now: () => NOW + 1000,
		log: () => undefined,
		logError: () => undefined,
	});

	const event = (
		ticket: string,
		operation: string,
		channel: string | null,
	) => ({
		authorizationToken: ticket,
		requestContext: {
			apiId: "api-1",
			accountId: "000000000000",
			requestId: "req-1",
			operation,
			channelNamespaceName: channel === null ? null : "ws",
			channel,
		},
		requestHeaders: {},
	});

	it.each([
		["a PKCS8 PEM", pem],
		["a PEM with literal \\n sequences", pem.trim().replace(/\n/g, "\\n")],
	])("mints a ticket for exactly the workspace channel (%s)", async (_n, key) => {
		configure({ REALTIME_TICKET_PRIVATE_KEY: key });
		const db = ensureDb();
		const logged: unknown[] = [];
		for (const level of ["log", "info", "warn", "error"] as const) {
			vi.spyOn(console, level).mockImplementation((...args) => {
				logged.push(...args);
			});
		}
		const outcome = await wiring.issueRealtimeTicket(
			{ uid: UID, workspaceId: WS_A },
			{ db, now: NOW },
		);
		expect(outcome.kind).toBe("ok");
		if (outcome.kind !== "ok") return;
		const channel = `/ws/${WS_A}/${SUFFIX_A}`;
		expect(outcome.response).toEqual({
			ticket: expect.any(String),
			expiresAt: new Date(NOW + 900_000).toISOString(),
			channel,
			realtimeDomain: REALTIME_DOMAIN,
			httpDomain: HTTP_DOMAIN,
			headSeq: 42,
		});
		expect(db.rpc).toHaveBeenCalledWith("realtime_ensure_workspace_state", {
			p_workspace_id: WS_A,
		});

		const { ticket } = outcome.response;
		const verified = verifyRealtimeTicket(ticket, {
			publicKeys: { [KID]: spki },
			now: NOW,
		});
		expect(verified).toMatchObject({
			ok: true,
			claims: { sub: UID, ws: WS_A, ch: channel },
		});

		expect(await authorize(event(ticket, "EVENT_CONNECT", null))).toMatchObject(
			{
				isAuthorized: true,
			},
		);
		expect(
			await authorize(event(ticket, "EVENT_SUBSCRIBE", channel)),
		).toMatchObject({
			isAuthorized: true,
			handlerContext: { ws: WS_A, ch: channel },
		});
		for (const other of [
			`/ws/${WS_B}/${SUFFIX_A}`,
			`/ws/${WS_A}/fedcba9876543210`,
			`/ws/${WS_A}/*`,
			"/ws/*",
			`${channel}/`,
			channel.toUpperCase(),
		]) {
			expect(await authorize(event(ticket, "EVENT_SUBSCRIBE", other))).toEqual({
				isAuthorized: false,
				ttlOverride: 0,
			});
		}
		expect(
			await authorize(event(ticket, "EVENT_PUBLISH", channel)),
		).toMatchObject({ isAuthorized: false });
		expect(JSON.stringify(logged)).not.toContain(ticket);
	});

	it.each([
		["no private key", { REALTIME_TICKET_PRIVATE_KEY: undefined }],
		["a garbage key", { REALTIME_TICKET_PRIVATE_KEY: "not a pem" }],
		[
			"a P-384 key",
			{
				REALTIME_TICKET_PRIVATE_KEY: generateKeyPairSync("ec", {
					namedCurve: "P-384",
				})
					.privateKey.export({ type: "pkcs8", format: "pem" })
					.toString(),
			},
		],
		["no key id", { REALTIME_TICKET_KEY_ID: undefined }],
		["an invalid key id", { REALTIME_TICKET_KEY_ID: "bad kid!" }],
		["no realtime domain", { REALTIME_APPSYNC_REALTIME_DOMAIN: undefined }],
		[
			"a bad realtime domain",
			{ REALTIME_APPSYNC_REALTIME_DOMAIN: "example.com" },
		],
		["no http domain", { REALTIME_APPSYNC_HTTP_DOMAIN: undefined }],
		["a bad http domain", { REALTIME_APPSYNC_HTTP_DOMAIN: "https://x/event" }],
	])("unconfigured with %s (no RPC, key never logged)", async (_n, overrides) => {
		configure(overrides);
		const errors: unknown[] = [];
		vi.spyOn(console, "error").mockImplementation((...args) => {
			errors.push(...args);
		});
		const db = ensureDb();
		await expect(
			wiring.issueRealtimeTicket(
				{ uid: UID, workspaceId: WS_A },
				{ db, now: NOW },
			),
		).resolves.toEqual({ kind: "unconfigured" });
		expect(db.rpc).not.toHaveBeenCalled();
		expect(errors.length).toBeGreaterThan(0);
		const text = JSON.stringify(errors);
		expect(text).not.toContain("PRIVATE KEY");
		expect(text).not.toContain(pem.split("\n")[1]);
	});

	it("an RPC failure or a malformed state row is an error", async () => {
		configure();
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		for (const db of [
			sinceRpc(null, { message: "down" }),
			ensureDb({ channel_key: "NOT-HEX", last_seq: 1 }),
			ensureDb({ channel_key: SUFFIX_A, last_seq: -1 }),
		]) {
			await expect(
				wiring.issueRealtimeTicket(
					{ uid: UID, workspaceId: WS_A },
					{ db, now: NOW },
				),
			).resolves.toEqual({ kind: "error" });
		}
	});
});
