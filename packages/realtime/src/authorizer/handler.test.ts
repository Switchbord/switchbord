/**
 * RT-5a attack checklist (impl/adr/rt.md §9): every case goes through the real
 * authorizer with freshly generated keys and must fail closed with the
 * expected reason; then the allow paths, ttlOverride bounds and key rotation.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mintRealtimeTicket } from "../ticket/ticket";
import {
	emptySigner,
	es256Signer,
	es384Signer,
	forgeTicket,
	generateP256KeyPair,
	generateP384KeyPair,
	generateRsaKeyPair,
	hs256Signer,
	pkcs8Pem,
	rs256Signer,
	type Signer,
	spkiPem,
} from "../ticket/ticket.test-support";
import {
	REALTIME_TICKET_AUDIENCE,
	REALTIME_TICKET_ISSUER,
	REALTIME_TICKET_MAX_BYTES,
	REALTIME_TICKET_TTL_SECONDS,
	workspaceChannelPath,
} from "../v2/contract";
import {
	createRealtimeAuthorizer,
	type RealtimeAuthorizerReason,
} from "./handler";

const NOW_MS = Date.UTC(2026, 10, 18, 12, 0, 0);
const NOW_S = NOW_MS / 1000;
const WS_A = "0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a";
const WS_B = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b";
const UID = "0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c";
const CH_A = workspaceChannelPath(WS_A, "a".repeat(16));
const CH_A_OTHER = workspaceChannelPath(WS_A, "c".repeat(16));
const CH_B = workspaceChannelPath(WS_B, "b".repeat(16));

const current = generateP256KeyPair();
const next = generateP256KeyPair();
const attacker = generateP256KeyPair();
const rsa = generateRsaKeyPair();
const p384 = generateP384KeyPair();
const CONFIG = JSON.stringify({ k1: spkiPem(current.publicKey) });
const UNSET = Symbol("unset");

const ticket = (
	overrides: Partial<Parameters<typeof mintRealtimeTicket>[0]> = {},
) =>
	mintRealtimeTicket({
		privateKey: current.privateKey,
		keyId: "k1",
		uid: UID,
		workspaceId: WS_A,
		channel: CH_A,
		now: NOW_MS,
		...overrides,
	});

const forged = (
	header: Record<string, unknown> = {},
	claims: Record<string, unknown> = {},
	signer: Signer = es256Signer(current.privateKey),
) =>
	forgeTicket(
		{ alg: "ES256", typ: "JWT", kid: "k1", ...header },
		{
			iss: REALTIME_TICKET_ISSUER,
			aud: REALTIME_TICKET_AUDIENCE,
			sub: UID,
			ws: WS_A,
			ch: CH_A,
			iat: NOW_S,
			exp: NOW_S + REALTIME_TICKET_TTL_SECONDS,
			jti: "jti-1",
			...claims,
		},
		signer,
	);

const subscribe = (
	token: unknown,
	channel: unknown = CH_A,
	namespace: unknown = "ws",
) => ({
	authorizationToken: token,
	requestContext: {
		apiId: "api-1",
		accountId: "000000000000",
		requestId: "req-1",
		operation: "EVENT_SUBSCRIBE",
		channelNamespaceName: namespace,
		channel,
	},
	requestHeaders: { host: "example.invalid" },
});

const operation = (token: unknown, name: string) => ({
	authorizationToken: token,
	requestContext: {
		apiId: "api-1",
		accountId: "000000000000",
		requestId: "req-1",
		operation: name,
		channelNamespaceName: name === "EVENT_CONNECT" ? null : "ws",
		channel: name === "EVENT_CONNECT" ? null : CH_A,
	},
	requestHeaders: {},
});

const connect = (token: unknown) => operation(token, "EVENT_CONNECT");

const authorizeOnce = async (
	event: unknown,
	options: { keys?: string | typeof UNSET; nowMs?: number } = {},
) => {
	const lines: string[] = [];
	const errors: string[] = [];
	const authorize = createRealtimeAuthorizer({
		ticketPublicKeys:
			options.keys === UNSET ? undefined : (options.keys ?? CONFIG),
		now: () => options.nowMs ?? NOW_MS,
		log: (line) => lines.push(line),
		logError: (line) => errors.push(line),
	});
	const response = await authorize(event);
	return { response, lines, errors };
};

type Attack = {
	readonly name: string;
	readonly event: () => unknown;
	readonly reason: RealtimeAuthorizerReason;
	readonly keys?: string | typeof UNSET;
};

const upper = (value: string) => value.toUpperCase();

const ATTACKS: readonly Attack[] = [
	// Channel scope: exactly one channel per ticket.
	{
		name: "subscribe to another workspace's channel",
		event: () => subscribe(ticket(), CH_B),
		reason: "channel_mismatch",
	},
	{
		name: "same workspace, another channel key",
		event: () => subscribe(ticket(), CH_A_OTHER),
		reason: "channel_mismatch",
	},
	{
		name: "namespace wildcard /ws/*",
		event: () => subscribe(ticket(), "/ws/*"),
		reason: "channel_mismatch",
	},
	{
		name: "workspace wildcard /ws/<ws>/*",
		event: () => subscribe(ticket(), `/ws/${WS_A}/*`),
		reason: "channel_mismatch",
	},
	{
		name: "trailing slash",
		event: () => subscribe(ticket(), `${CH_A}/`),
		reason: "channel_mismatch",
	},
	{
		name: "deeper path under the ticket channel",
		event: () => subscribe(ticket(), `${CH_A}/x`),
		reason: "channel_mismatch",
	},
	{
		name: "no leading slash",
		event: () => subscribe(ticket(), CH_A.slice(1)),
		reason: "channel_mismatch",
	},
	{
		name: "uppercase workspace UUID in the channel",
		event: () => subscribe(ticket(), CH_A.replace(WS_A, upper(WS_A))),
		reason: "channel_mismatch",
	},
	{
		name: "uppercase channel key",
		event: () => subscribe(ticket(), CH_A.replace(/a{16}$/, "A".repeat(16))),
		reason: "channel_mismatch",
	},
	{
		name: "null channel on subscribe",
		event: () => subscribe(ticket(), null),
		reason: "channel_mismatch",
	},
	{
		name: "another namespace",
		event: () => subscribe(ticket(), CH_A, "other"),
		reason: "namespace_mismatch",
	},
	{
		name: "null namespace on subscribe",
		event: () => subscribe(ticket(), CH_A, null),
		reason: "namespace_mismatch",
	},
	{
		name: "ticket ch for another workspace, subscribing to that channel",
		event: () => subscribe(forged({}, { ch: CH_B }), CH_B),
		reason: "channel_workspace_mismatch",
	},
	{
		name: "uppercase ws claim (trusted signature)",
		event: () => subscribe(forged({}, { ws: upper(WS_A) })),
		reason: "workspace_invalid",
	},
	{
		name: "missing ch claim",
		event: () => subscribe(forged({}, { ch: undefined })),
		reason: "claims_invalid",
	},
	// Algorithm and key confusion.
	{
		name: "alg none, empty signature",
		event: () => subscribe(forged({ alg: "none" }, {}, emptySigner)),
		reason: "malformed",
	},
	{
		name: "alg none, any signature",
		event: () => subscribe(forged({ alg: "none" })),
		reason: "alg_not_allowed",
	},
	{
		name: "HS256 keyed with the public key PEM",
		event: () =>
			subscribe(
				forged({ alg: "HS256" }, {}, hs256Signer(spkiPem(current.publicKey))),
			),
		reason: "alg_not_allowed",
	},
	{
		name: "RS256",
		event: () =>
			subscribe(forged({ alg: "RS256" }, {}, rs256Signer(rsa.privateKey))),
		reason: "alg_not_allowed",
	},
	{
		name: "ES384",
		event: () =>
			subscribe(forged({ alg: "ES384" }, {}, es384Signer(p384.privateKey))),
		reason: "alg_not_allowed",
	},
	{
		name: "header jku",
		event: () => subscribe(forged({ jku: "https://attacker.invalid/jwks" })),
		reason: "header_invalid",
	},
	{
		name: "header jwk (attacker key embedded, attacker signature)",
		event: () =>
			subscribe(
				forged(
					{ jwk: attacker.publicKey.export({ format: "jwk" }) },
					{},
					es256Signer(attacker.privateKey),
				),
			),
		reason: "header_invalid",
	},
	{
		name: "unknown kid, trusted signature",
		event: () => subscribe(forged({ kid: "k9" })),
		reason: "unknown_kid",
	},
	{
		name: "unknown kid, attacker signature",
		event: () =>
			subscribe(forged({ kid: "k9" }, {}, es256Signer(attacker.privateKey))),
		reason: "unknown_kid",
	},
	{
		name: "trusted kid, attacker signature",
		event: () => subscribe(forged({}, {}, es256Signer(attacker.privateKey))),
		reason: "signature_invalid",
	},
	{
		name: "bad signature (one byte flipped)",
		event: () => {
			const [h, p, s] = ticket().split(".");
			const bytes = Buffer.from(s, "base64url");
			bytes[0] ^= 0x80;
			return subscribe(`${h}.${p}.${bytes.toString("base64url")}`);
		},
		reason: "signature_invalid",
	},
	// Lifetime and claims.
	{
		name: "expired (exp = now - 30)",
		event: () => subscribe(forged({}, { iat: NOW_S - 930, exp: NOW_S - 30 })),
		reason: "expired",
	},
	{
		name: "expired an hour ago",
		event: () => subscribe(ticket({ now: NOW_MS - 3_600_000 })),
		reason: "expired",
	},
	{
		name: "future iat (now + 31)",
		event: () => subscribe(forged({}, { iat: NOW_S + 31, exp: NOW_S + 931 })),
		reason: "not_yet_valid",
	},
	{
		name: "exp - iat > 900",
		event: () =>
			subscribe(forged({}, { exp: NOW_S + REALTIME_TICKET_TTL_SECONDS + 1 })),
		reason: "lifetime_invalid",
	},
	{
		name: "wrong iss",
		event: () => subscribe(forged({}, { iss: "someone-else" })),
		reason: "issuer_mismatch",
	},
	{
		name: "wrong aud",
		event: () => subscribe(forged({}, { aud: "another-api" })),
		reason: "audience_mismatch",
	},
	{
		name: "extra claim",
		event: () => subscribe(forged({}, { role: "admin" })),
		reason: "claims_invalid",
	},
	{
		name: "oversized token",
		event: () =>
			subscribe(forged({}, { pad: "p".repeat(REALTIME_TICKET_MAX_BYTES) })),
		reason: "too_large",
	},
	{
		name: "lowercase bearer scheme",
		event: () => subscribe(`bearer ${ticket()}`),
		reason: "malformed",
	},
	// Operations and request shape.
	{
		name: "EVENT_PUBLISH with a valid ticket",
		event: () => operation(ticket(), "EVENT_PUBLISH"),
		reason: "operation_denied",
	},
	{
		name: "unknown operation",
		event: () => operation(ticket(), "EVENT_ADMIN"),
		reason: "operation_denied",
	},
	{
		name: "CONNECT with an expired ticket",
		event: () => connect(ticket({ now: NOW_MS - 3_600_000 })),
		reason: "expired",
	},
	{
		name: "CONNECT with an HS256 ticket",
		event: () =>
			connect(
				forged({ alg: "HS256" }, {}, hs256Signer(spkiPem(current.publicKey))),
			),
		reason: "alg_not_allowed",
	},
	{
		name: "null requestContext",
		event: () => ({ authorizationToken: ticket(), requestContext: null }),
		reason: "event_invalid",
	},
	{
		name: "missing requestContext",
		event: () => ({ authorizationToken: ticket() }),
		reason: "event_invalid",
	},
	{
		name: "event is not an object",
		event: () => "EVENT_CONNECT",
		reason: "event_invalid",
	},
	{ name: "null event", event: () => null, reason: "event_invalid" },
	{
		name: "missing authorizationToken",
		event: () => subscribe(undefined),
		reason: "token_missing",
	},
	{
		name: "empty authorizationToken",
		event: () => subscribe(""),
		reason: "token_missing",
	},
	{
		name: "Bearer prefix only",
		event: () => subscribe("Bearer "),
		reason: "token_missing",
	},
	{
		name: "non-string authorizationToken",
		event: () => subscribe({ token: ticket() }),
		reason: "token_missing",
	},
	// Configuration: anything but a valid public-key map denies everything.
	{
		name: "TICKET_PUBLIC_KEYS unset",
		event: () => connect(ticket()),
		reason: "config_invalid",
		keys: UNSET,
	},
	{
		name: "TICKET_PUBLIC_KEYS not JSON",
		event: () => connect(ticket()),
		reason: "config_invalid",
		keys: "{nope",
	},
	{
		name: "TICKET_PUBLIC_KEYS an array",
		event: () => connect(ticket()),
		reason: "config_invalid",
		keys: JSON.stringify([spkiPem(current.publicKey)]),
	},
	{
		name: "TICKET_PUBLIC_KEYS empty",
		event: () => connect(ticket()),
		reason: "config_invalid",
		keys: "{}",
	},
	{
		name: "TICKET_PUBLIC_KEYS with an RSA key next to the valid one",
		event: () => connect(ticket()),
		reason: "config_invalid",
		keys: JSON.stringify({
			k1: spkiPem(current.publicKey),
			k2: spkiPem(rsa.publicKey),
		}),
	},
	{
		name: "TICKET_PUBLIC_KEYS holding a private key",
		event: () => connect(ticket()),
		reason: "config_invalid",
		keys: JSON.stringify({ k1: pkcs8Pem(current.privateKey) }),
	},
	{
		name: "TICKET_PUBLIC_KEYS with an invalid kid",
		event: () => connect(ticket()),
		reason: "config_invalid",
		keys: JSON.stringify({ "k 1": spkiPem(current.publicKey) }),
	},
];

describe("RT-5a attack checklist: every case fails closed", () => {
	for (const { name, event, reason, keys } of ATTACKS) {
		it(`${name} → deny (${reason})`, async () => {
			const input = event();
			const { response, lines } = await authorizeOnce(input, { keys });
			expect(response.isAuthorized).toBe(false);
			expect(response).toEqual({ isAuthorized: false, ttlOverride: 0 });
			expect(lines).toHaveLength(1);
			const line = JSON.parse(lines[0]);
			expect(Object.keys(line).sort()).toEqual([
				"decision",
				"operation",
				"reason",
				"requestId",
			]);
			expect(line).toMatchObject({ decision: "deny", reason });
			expect(lines[0]).not.toContain(UID);
			const token = (input as { authorizationToken?: unknown } | null)
				?.authorizationToken;
			if (typeof token === "string" && token.length > 8)
				expect(lines[0]).not.toContain(token);
		});
	}
});

describe("RT-5a allow paths", () => {
	it("allows CONNECT with a valid ticket and returns the flat handlerContext", async () => {
		const token = ticket();
		const { response, lines } = await authorizeOnce(connect(token));
		expect(response).toEqual({
			isAuthorized: true,
			ttlOverride: 300,
			handlerContext: { uid: UID, ws: WS_A, ch: CH_A },
		});
		expect(JSON.parse(lines[0])).toEqual({
			requestId: "req-1",
			operation: "EVENT_CONNECT",
			decision: "allow",
			reason: "connect_allowed",
		});
		expect(lines[0]).not.toContain(UID);
		expect(lines[0]).not.toContain(token);
	});

	it("allows SUBSCRIBE to exactly the ticket channel, with or without a Bearer prefix", async () => {
		for (const token of [ticket(), `Bearer ${ticket()}`]) {
			const { response, lines } = await authorizeOnce(subscribe(token));
			expect(response).toEqual({
				isAuthorized: true,
				ttlOverride: 300,
				handlerContext: { uid: UID, ws: WS_A, ch: CH_A },
			});
			expect(JSON.parse(lines[0])).toMatchObject({
				decision: "allow",
				reason: "subscribe_allowed",
			});
		}
	});

	it.each([
		0, 1, 300, 569, 570, 571, 800, 869, 870, 871, 899, 929,
	])("ttlOverride ≤ min(300, remaining - 30) at iat + %i s", async (elapsed) => {
		const { response } = await authorizeOnce(subscribe(ticket()), {
			nowMs: NOW_MS + elapsed * 1000,
		});
		if (!response.isAuthorized) throw new Error("expected an allow");
		const remaining = REALTIME_TICKET_TTL_SECONDS - elapsed;
		expect(response.ttlOverride).toBe(
			Math.max(0, Math.min(300, remaining - 30)),
		);
		expect(response.ttlOverride).toBeLessThanOrEqual(300);
		expect(response.ttlOverride).toBeLessThanOrEqual(
			Math.max(0, remaining - 30),
		);
		expect(Number.isInteger(response.ttlOverride)).toBe(true);
	});

	it("caps a short ticket's cache at its lifetime minus 30 s and denies once past the skew", async () => {
		const short = ticket({ ttlSeconds: 60 });
		expect((await authorizeOnce(connect(short))).response).toMatchObject({
			isAuthorized: true,
			ttlOverride: 30,
		});
		const late = await authorizeOnce(subscribe(ticket()), {
			nowMs: NOW_MS + 930_000,
		});
		expect(late.response).toEqual({ isAuthorized: false, ttlOverride: 0 });
		expect(JSON.parse(late.lines[0]).reason).toBe("expired");
	});

	it("accepts both kids during a key rotation, and only the matching key per kid", async () => {
		const keys = JSON.stringify({
			k1: spkiPem(current.publicKey),
			k2: spkiPem(next.publicKey),
		});
		const byNext = ticket({ privateKey: next.privateKey, keyId: "k2" });
		expect(
			(await authorizeOnce(subscribe(ticket()), { keys })).response
				.isAuthorized,
		).toBe(true);
		expect(
			(await authorizeOnce(subscribe(byNext), { keys })).response.isAuthorized,
		).toBe(true);
		const crossed = ticket({ privateKey: next.privateKey, keyId: "k1" });
		const crossedResult = await authorizeOnce(subscribe(crossed), { keys });
		expect(JSON.parse(crossedResult.lines[0]).reason).toBe("signature_invalid");
		const retired = await authorizeOnce(subscribe(ticket()), {
			keys: JSON.stringify({ k2: spkiPem(next.publicKey) }),
		});
		expect(JSON.parse(retired.lines[0]).reason).toBe("unknown_kid");
	});
});

describe("RT-5a robustness", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
	});

	it("parses TICKET_PUBLIC_KEYS once: one error line, then every request is denied", async () => {
		const lines: string[] = [];
		const errors: string[] = [];
		const authorize = createRealtimeAuthorizer({
			ticketPublicKeys: '{"k1":"not a pem"}',
			now: () => NOW_MS,
			log: (line) => lines.push(line),
			logError: (line) => errors.push(line),
		});
		for (const event of [
			connect(ticket()),
			subscribe(ticket()),
			connect(ticket()),
		]) {
			expect(await authorize(event)).toEqual({
				isAuthorized: false,
				ttlOverride: 0,
			});
		}
		expect(errors).toHaveLength(1);
		expect(JSON.parse(errors[0])).toMatchObject({
			level: "error",
			reason: "key_invalid",
		});
		expect(errors[0]).not.toContain("not a pem");
		expect(lines.map((line) => JSON.parse(line).reason)).toEqual([
			"config_invalid",
			"config_invalid",
			"config_invalid",
		]);
	});

	it("never throws: hostile events and a throwing logger still return a deny", async () => {
		const throwingEvent = {
			get requestContext(): unknown {
				throw new Error("boom");
			},
		};
		const trap = new Proxy(
			{},
			{
				get() {
					throw new Error("boom");
				},
			},
		);
		for (const event of [throwingEvent, trap]) {
			const { response, lines } = await authorizeOnce(event);
			expect(response).toEqual({ isAuthorized: false, ttlOverride: 0 });
			expect(JSON.parse(lines[0])).toEqual({
				requestId: null,
				operation: null,
				decision: "deny",
				reason: "internal_error",
			});
		}
		const authorize = createRealtimeAuthorizer({
			ticketPublicKeys: CONFIG,
			now: () => NOW_MS,
			log: () => {
				throw new Error("log sink down");
			},
		});
		expect(await authorize(subscribe(ticket()))).toMatchObject({
			isAuthorized: true,
		});
		expect(await authorize(subscribe(ticket(), CH_B))).toEqual({
			isAuthorized: false,
			ttlOverride: 0,
		});
	});

	it("bounds the logged requestId and operation", async () => {
		const event = subscribe(ticket());
		const { lines } = await authorizeOnce({
			...event,
			requestContext: { ...event.requestContext, requestId: "r".repeat(1000) },
		});
		expect(JSON.parse(lines[0]).requestId).toHaveLength(128);
	});

	it("the exported Lambda handler reads TICKET_PUBLIC_KEYS from the environment", async () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		vi.stubEnv("TICKET_PUBLIC_KEYS", CONFIG);
		vi.resetModules();
		const configured = await import("./handler");
		const live = ticket({ now: Date.now() });
		await expect(configured.handler(connect(live))).resolves.toMatchObject({
			isAuthorized: true,
		});
		await expect(configured.handler(subscribe(live, CH_B))).resolves.toEqual({
			isAuthorized: false,
			ttlOverride: 0,
		});
		expect(error).not.toHaveBeenCalled();

		vi.stubEnv("TICKET_PUBLIC_KEYS", "");
		vi.resetModules();
		const unconfigured = await import("./handler");
		await expect(unconfigured.handler(connect(live))).resolves.toEqual({
			isAuthorized: false,
			ttlOverride: 0,
		});
		await expect(unconfigured.handler(connect(live))).resolves.toEqual({
			isAuthorized: false,
			ttlOverride: 0,
		});
		expect(error).toHaveBeenCalledTimes(1);
		expect(log).toHaveBeenCalledTimes(4);
	});
});
