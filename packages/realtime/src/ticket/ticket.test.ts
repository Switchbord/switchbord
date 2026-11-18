import { createSecretKey, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
	REALTIME_TICKET_AUDIENCE,
	REALTIME_TICKET_ISSUER,
	REALTIME_TICKET_MAX_BYTES,
	REALTIME_TICKET_TTL_SECONDS,
	workspaceChannelPath,
} from "../v2/contract";
import {
	mintRealtimeTicket,
	REALTIME_TICKET_COMPACT_PATTERN,
	REALTIME_TICKET_REJECTIONS,
	type RealtimeTicketPublicKeys,
	verifyRealtimeTicket,
} from "./ticket";
import {
	b64url,
	emptySigner,
	es256DerSigner,
	es256Signer,
	es384Signer,
	forgeCompact,
	forgeTicket,
	generateP256KeyPair,
	generateP384KeyPair,
	generateRsaKeyPair,
	hs256Signer,
	pkcs8Pem,
	rs256Signer,
	type Signer,
	spkiPem,
} from "./ticket.test-support";

const NOW_MS = Date.UTC(2026, 10, 18, 12, 0, 0);
const NOW_S = NOW_MS / 1000;
const WS_A = "0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a";
const WS_B = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b";
const UID = "0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c";
const CHANNEL_A = workspaceChannelPath(WS_A, "a".repeat(16));
const CHANNEL_B = workspaceChannelPath(WS_B, "b".repeat(16));
const KID = "k1";

const trusted = generateP256KeyPair();
const attacker = generateP256KeyPair();
const p384 = generateP384KeyPair();
const rsa = generateRsaKeyPair();
const publicKeys: RealtimeTicketPublicKeys = { [KID]: trusted.publicKey };
const signTrusted = es256Signer(trusted.privateKey);

const mint = (
	overrides: Partial<Parameters<typeof mintRealtimeTicket>[0]> = {},
) =>
	mintRealtimeTicket({
		privateKey: trusted.privateKey,
		keyId: KID,
		uid: UID,
		workspaceId: WS_A,
		channel: CHANNEL_A,
		now: NOW_MS,
		...overrides,
	});

const header = (overrides: Record<string, unknown> = {}) => ({
	alg: "ES256",
	typ: "JWT",
	kid: KID,
	...overrides,
});

const claims = (overrides: Record<string, unknown> = {}) => ({
	iss: REALTIME_TICKET_ISSUER,
	aud: REALTIME_TICKET_AUDIENCE,
	sub: UID,
	ws: WS_A,
	ch: CHANNEL_A,
	iat: NOW_S,
	exp: NOW_S + REALTIME_TICKET_TTL_SECONDS,
	jti: "jti-1",
	...overrides,
});

const without = (key: string) => {
	const value: Record<string, unknown> = claims();
	delete value[key];
	return value;
};

const forge = (
	headerValue: Record<string, unknown>,
	claimsValue: Record<string, unknown>,
	signer: Signer = signTrusted,
) => forgeTicket(headerValue, claimsValue, signer);

const segments = (token: string) => token.split(".");
const withSignature = (token: string, signature: string) =>
	`${segments(token).slice(0, 2).join(".")}.${signature}`;
const flipSignatureByte = (token: string) => {
	const signature = Buffer.from(segments(token)[2], "base64url");
	signature[10] ^= 0x01;
	return withSignature(token, signature.toString("base64url"));
};

const verifyAt = (
	token: unknown,
	options: {
		now?: number;
		skewSeconds?: number;
		keys?: RealtimeTicketPublicKeys;
	} = {},
) =>
	verifyRealtimeTicket(token, {
		publicKeys: options.keys ?? publicKeys,
		now: options.now ?? NOW_MS,
		skewSeconds: options.skewSeconds,
	});

describe("mintRealtimeTicket → verifyRealtimeTicket", () => {
	it("round-trips the exact claims, header and ES256 P1363 signature", () => {
		const token = mint({ jti: "fixed-jti" });
		expect(token).toMatch(REALTIME_TICKET_COMPACT_PATTERN);
		expect(Buffer.byteLength(token)).toBeLessThanOrEqual(
			REALTIME_TICKET_MAX_BYTES,
		);
		const [h, p, s] = segments(token);
		expect(Buffer.from(h, "base64url").toString()).toBe(
			'{"alg":"ES256","typ":"JWT","kid":"k1"}',
		);
		expect(JSON.parse(Buffer.from(p, "base64url").toString())).toEqual(
			claims({ jti: "fixed-jti" }),
		);
		expect(Buffer.from(s, "base64url")).toHaveLength(64);
		expect(verifyAt(token)).toEqual({
			ok: true,
			claims: claims({ jti: "fixed-jti" }),
		});
	});

	it("accepts PEM keys: PKCS8 private for minting, SPKI public for verifying", () => {
		const token = mint({ privateKey: pkcs8Pem(trusted.privateKey) });
		const result = verifyAt(token, {
			keys: { [KID]: spkiPem(trusted.publicKey) },
		});
		expect(result.ok).toBe(true);
	});

	it("defaults jti to a fresh UUID, iat to floor(now / 1000) and exp to iat + 900", () => {
		const first = verifyAt(mint({ now: NOW_MS + 999 }));
		const second = verifyAt(mint());
		if (!first.ok || !second.ok) throw new Error("expected valid tickets");
		expect(first.claims.jti).toMatch(/^[0-9a-f-]{36}$/);
		expect(first.claims.jti).not.toBe(second.claims.jti);
		expect(first.claims.iat).toBe(NOW_S);
		expect(first.claims.exp).toBe(NOW_S + REALTIME_TICKET_TTL_SECONDS);
		const short = verifyAt(mint({ ttlSeconds: 1 }));
		expect(short.ok && short.claims.exp - short.claims.iat).toBe(1);
	});

	const badInputs: Array<
		[string, Partial<Parameters<typeof mintRealtimeTicket>[0]>]
	> = [
		["uppercase uid", { uid: UID.toUpperCase() }],
		["non-UUID uid", { uid: "user-1" }],
		["uppercase workspace id", { workspaceId: WS_A.replace("a", "A") }],
		["channel of another workspace", { channel: CHANNEL_B }],
		["wildcard channel", { channel: `/ws/${WS_A}/*` }],
		["trailing-slash channel", { channel: `${CHANNEL_A}/` }],
		["ttl 0", { ttlSeconds: 0 }],
		["ttl above 900", { ttlSeconds: REALTIME_TICKET_TTL_SECONDS + 1 }],
		["fractional ttl", { ttlSeconds: 1.5 }],
		["empty keyId", { keyId: "" }],
		["keyId with a space", { keyId: "k 1" }],
		["jti over 64 chars", { jti: "j".repeat(65) }],
		["jti with a slash", { jti: "a/b" }],
		["NaN now", { now: Number.NaN }],
		["negative now", { now: -1 }],
		["public KeyObject", { privateKey: trusted.publicKey }],
		["P-384 private key", { privateKey: p384.privateKey }],
		["RSA private key", { privateKey: rsa.privateKey }],
		[
			"SEC1 (non-PKCS8) PEM",
			{
				privateKey: trusted.privateKey
					.export({ type: "sec1", format: "pem" })
					.toString(),
			},
		],
		["SPKI PEM", { privateKey: spkiPem(trusted.publicKey) }],
		["random text", { privateKey: "not a key" }],
	];

	it.each(
		badInputs,
	)("refuses to mint with %s (fixed message, no input echoed)", (_, input) => {
		let message = "";
		try {
			mint(input);
		} catch (error) {
			message = error instanceof Error ? error.message : String(error);
		}
		expect(message).toMatch(/^mintRealtimeTicket: /);
		expect(message).not.toContain(UID);
		expect(message).not.toContain("BEGIN");
	});
});

describe("verifyRealtimeTicket rejects (fail closed, never throws)", () => {
	const valid = mint({ jti: "jti-1" });
	const [validHeader, validPayload, validSignature] = segments(valid);
	const raw = (
		headerJson: string,
		payloadJson: string,
		signer: Signer = signTrusted,
	) => forgeCompact(headerJson, payloadJson, signer);
	const claimsJson = JSON.stringify(claims());

	const cases: Array<
		[string, () => unknown, (typeof REALTIME_TICKET_REJECTIONS)[number]]
	> = [
		["a number", () => 42, "malformed"],
		["null", () => null, "malformed"],
		["an object", () => ({ token: valid }), "malformed"],
		[
			"over REALTIME_TICKET_MAX_BYTES",
			() => "a".repeat(REALTIME_TICKET_MAX_BYTES + 1),
			"too_large",
		],
		[
			"a signed ticket padded over the size limit",
			() =>
				forge(header(), claims({ pad: "p".repeat(REALTIME_TICKET_MAX_BYTES) })),
			"too_large",
		],
		["two segments", () => `${validHeader}.${validPayload}`, "malformed"],
		["four segments", () => `${valid}.${validSignature}`, "malformed"],
		["base64 padding", () => `${valid}=`, "malformed"],
		["leading whitespace", () => ` ${valid}`, "malformed"],
		["trailing newline", () => `${valid}\n`, "malformed"],
		[
			"standard base64 characters",
			() => withSignature(valid, `${validSignature.slice(1)}+`),
			"malformed",
		],
		[
			"non-canonical base64url (malleable trailing bits)",
			() => {
				const last = validSignature.at(-1) ?? "A";
				const alphabet =
					"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
				const twin = alphabet[alphabet.indexOf(last) ^ 1];
				return withSignature(valid, `${validSignature.slice(0, -1)}${twin}`);
			},
			"malformed",
		],
		[
			"alg none with an empty signature",
			() => forge(header({ alg: "none" }), claims(), emptySigner),
			"malformed",
		],
		[
			"header that is not JSON",
			() => `${b64url("nope")}.${validPayload}.${validSignature}`,
			"header_invalid",
		],
		["header that is an array", () => raw("[]", claimsJson), "header_invalid"],
		[
			"alg none",
			() => forge(header({ alg: "none" }), claims()),
			"alg_not_allowed",
		],
		[
			"HS256 keyed with the public key PEM",
			() =>
				forge(
					header({ alg: "HS256" }),
					claims(),
					hs256Signer(spkiPem(trusted.publicKey)),
				),
			"alg_not_allowed",
		],
		[
			"RS256",
			() =>
				forge(header({ alg: "RS256" }), claims(), rs256Signer(rsa.privateKey)),
			"alg_not_allowed",
		],
		[
			"ES384",
			() =>
				forge(header({ alg: "ES384" }), claims(), es384Signer(p384.privateKey)),
			"alg_not_allowed",
		],
		[
			"lowercase es256",
			() => forge(header({ alg: "es256" }), claims()),
			"alg_not_allowed",
		],
		[
			"missing alg",
			() => raw(JSON.stringify({ typ: "JWT", kid: KID }), claimsJson),
			"alg_not_allowed",
		],
		[
			"typ at+jwt",
			() => forge(header({ typ: "at+jwt" }), claims()),
			"header_invalid",
		],
		[
			"missing typ",
			() => raw(JSON.stringify({ alg: "ES256", kid: KID }), claimsJson),
			"header_invalid",
		],
		[
			"header jku",
			() => forge(header({ jku: "https://attacker.invalid/jwks" }), claims()),
			"header_invalid",
		],
		[
			"header jwk",
			() => forge(header({ jwk: { kty: "EC", crv: "P-256" } }), claims()),
			"header_invalid",
		],
		[
			"header x5u",
			() => forge(header({ x5u: "https://attacker.invalid/cert" }), claims()),
			"header_invalid",
		],
		[
			"header x5c",
			() => forge(header({ x5c: ["MIIB"] }), claims()),
			"header_invalid",
		],
		[
			"header crit",
			() => forge(header({ crit: ["exp"] }), claims()),
			"header_invalid",
		],
		[
			"header reordered",
			() => raw(`{"kid":"${KID}","alg":"ES256","typ":"JWT"}`, claimsJson),
			"header_invalid",
		],
		[
			"header whitespace",
			() => raw(`{"alg":"ES256", "typ":"JWT","kid":"${KID}"}`, claimsJson),
			"header_invalid",
		],
		[
			"duplicate kid in the header",
			() =>
				raw(
					`{"alg":"ES256","typ":"JWT","kid":"zz","kid":"${KID}"}`,
					claimsJson,
				),
			"header_invalid",
		],
		[
			"kid with a slash",
			() => forge(header({ kid: "../k1" }), claims()),
			"header_invalid",
		],
		[
			"numeric kid",
			() => forge(header({ kid: 1 }), claims()),
			"header_invalid",
		],
		[
			"unknown kid signed by the trusted key",
			() => forge(header({ kid: "k9" }), claims()),
			"unknown_kid",
		],
		[
			"kid __proto__",
			() => forge(header({ kid: "__proto__" }), claims()),
			"unknown_kid",
		],
		[
			"kid constructor",
			() => forge(header({ kid: "constructor" }), claims()),
			"unknown_kid",
		],
		[
			"flipped signature byte",
			() => flipSignatureByte(valid),
			"signature_invalid",
		],
		[
			"DER-encoded signature",
			() => forge(header(), claims(), es256DerSigner(trusted.privateKey)),
			"signature_invalid",
		],
		[
			"signature by an untrusted P-256 key",
			() => forge(header(), claims(), es256Signer(attacker.privateKey)),
			"signature_invalid",
		],
		[
			"64 zero bytes",
			() => withSignature(valid, b64url(new Uint8Array(64))),
			"signature_invalid",
		],
		[
			"payload spliced from another ticket",
			() =>
				`${validHeader}.${segments(mint({ workspaceId: WS_B, channel: CHANNEL_B }))[1]}.${validSignature}`,
			"signature_invalid",
		],
		[
			"payload that is not JSON",
			() => raw(JSON.stringify(header()), "nope"),
			"claims_invalid",
		],
		[
			"payload that is an array",
			() => raw(JSON.stringify(header()), "[]"),
			"claims_invalid",
		],
		[
			"extra claim",
			() => forge(header(), claims({ admin: true })),
			"claims_invalid",
		],
		["missing jti", () => forge(header(), without("jti")), "claims_invalid"],
		["missing ch", () => forge(header(), without("ch")), "claims_invalid"],
		[
			"string iat",
			() => forge(header(), claims({ iat: String(NOW_S) })),
			"claims_invalid",
		],
		[
			"fractional exp",
			() => forge(header(), claims({ exp: NOW_S + 0.5 })),
			"claims_invalid",
		],
		[
			"negative iat",
			() => forge(header(), claims({ iat: -1 })),
			"claims_invalid",
		],
		[
			"array aud",
			() => forge(header(), claims({ aud: [REALTIME_TICKET_AUDIENCE] })),
			"claims_invalid",
		],
		[
			"claims reordered",
			() => {
				const { jti, ...rest } = claims();
				return forge(header(), { jti, ...rest });
			},
			"claims_invalid",
		],
		[
			"duplicate ws claim",
			() =>
				raw(
					JSON.stringify(header()),
					claimsJson.replace(`"ws":"${WS_A}"`, `"ws":"${WS_B}","ws":"${WS_A}"`),
				),
			"claims_invalid",
		],
		[
			"claims whitespace",
			() => raw(JSON.stringify(header()), claimsJson.replace(",", ", ")),
			"claims_invalid",
		],
		[
			"wrong iss",
			() => forge(header(), claims({ iss: "someone-else" })),
			"issuer_mismatch",
		],
		[
			"wrong aud",
			() => forge(header(), claims({ aud: "other-api" })),
			"audience_mismatch",
		],
		[
			"uppercase sub",
			() => forge(header(), claims({ sub: UID.replace(/c/g, "C") })),
			"subject_invalid",
		],
		[
			"non-UUID sub",
			() => forge(header(), claims({ sub: "admin" })),
			"subject_invalid",
		],
		[
			"uppercase ws",
			() => forge(header(), claims({ ws: WS_A.replace(/a/g, "A") })),
			"workspace_invalid",
		],
		[
			"wildcard ch",
			() => forge(header(), claims({ ch: "/ws/*" })),
			"channel_invalid",
		],
		[
			"workspace-wildcard ch",
			() => forge(header(), claims({ ch: `/ws/${WS_A}/*` })),
			"channel_invalid",
		],
		[
			"trailing-slash ch",
			() => forge(header(), claims({ ch: `${CHANNEL_A}/` })),
			"channel_invalid",
		],
		[
			"uppercase channel key",
			() =>
				forge(
					header(),
					claims({ ch: CHANNEL_A.replace(/a+$/, "A".repeat(16)) }),
				),
			"channel_invalid",
		],
		[
			"ch for another workspace",
			() => forge(header(), claims({ ch: CHANNEL_B })),
			"channel_workspace_mismatch",
		],
		[
			"jti over 64 chars",
			() => forge(header(), claims({ jti: "j".repeat(65) })),
			"jti_invalid",
		],
		["empty jti", () => forge(header(), claims({ jti: "" })), "jti_invalid"],
		[
			"exp - iat > 900",
			() =>
				forge(
					header(),
					claims({ exp: NOW_S + REALTIME_TICKET_TTL_SECONDS + 1 }),
				),
			"lifetime_invalid",
		],
		[
			"exp = iat",
			() => forge(header(), claims({ exp: NOW_S })),
			"lifetime_invalid",
		],
		[
			"iat 31 s in the future",
			() => forge(header(), claims({ iat: NOW_S + 31, exp: NOW_S + 931 })),
			"not_yet_valid",
		],
		[
			"expired 30 s ago (skew boundary)",
			() => forge(header(), claims({ iat: NOW_S - 930, exp: NOW_S - 30 })),
			"expired",
		],
		["expired long ago", () => mint({ now: NOW_MS - 3_600_000 }), "expired"],
	];

	it.each(cases)("%s → %s", (_, build, reason) => {
		expect(verifyAt(build())).toEqual({ ok: false, reason });
	});

	it("rejects keys that are not P-256 public keys (no HMAC or RSA confusion)", () => {
		const keyCases: Array<[string, unknown]> = [
			["RSA public key", rsa.publicKey],
			["P-384 public key", p384.publicKey],
			["P-256 private KeyObject", trusted.privateKey],
			["private key PEM", pkcs8Pem(trusted.privateKey)],
			["HMAC secret KeyObject", createSecretKey(randomBytes(32))],
			["RSA public PEM", spkiPem(rsa.publicKey)],
			[
				"garbage text",
				"-----BEGIN PUBLIC KEY-----\nnope\n-----END PUBLIC KEY-----",
			],
			["number", 7],
		];
		for (const [, key] of keyCases) {
			expect(
				verifyAt(valid, {
					keys: { [KID]: key } as unknown as RealtimeTicketPublicKeys,
				}),
			).toEqual({ ok: false, reason: "key_invalid" });
		}
	});

	it("applies the 30 s skew at both boundaries", () => {
		expect(
			verifyAt(forge(header(), claims({ iat: NOW_S - 929, exp: NOW_S - 29 })))
				.ok,
		).toBe(true);
		expect(
			verifyAt(forge(header(), claims({ iat: NOW_S + 30, exp: NOW_S + 930 })))
				.ok,
		).toBe(true);
		const atExp = forge(header(), claims({ iat: NOW_S - 900, exp: NOW_S }));
		expect(verifyAt(atExp, { skewSeconds: 0 })).toEqual({
			ok: false,
			reason: "expired",
		});
	});

	it("refuses a misconfigured verifier instead of guessing", () => {
		for (const options of [
			{ publicKeys, now: Number.NaN },
			{ publicKeys, now: NOW_MS, skewSeconds: -1 },
			{ publicKeys, now: NOW_MS, skewSeconds: 301 },
			{ publicKeys, now: NOW_MS, skewSeconds: 1.5 },
			{ publicKeys: null, now: NOW_MS },
			{ publicKeys: [trusted.publicKey], now: NOW_MS },
		]) {
			expect(
				verifyRealtimeTicket(
					valid,
					options as unknown as Parameters<typeof verifyRealtimeTicket>[1],
				),
			).toEqual({ ok: false, reason: "verifier_misconfigured" });
		}
	});

	it("never throws: hostile key maps and random input fail closed", () => {
		const hostile = new Proxy(
			{},
			{
				getOwnPropertyDescriptor() {
					throw new Error("boom");
				},
			},
		) as RealtimeTicketPublicKeys;
		expect(verifyAt(valid, { keys: hostile })).toEqual({
			ok: false,
			reason: "internal_error",
		});
		const alphabet =
			"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.";
		for (let round = 0; round < 500; round += 1) {
			const bytes = randomBytes(1 + (round % 120));
			const text = Array.from(
				bytes,
				(byte) => alphabet[byte % alphabet.length],
			).join("");
			const result = verifyAt(text);
			expect(result.ok).toBe(false);
			if (!result.ok)
				expect(REALTIME_TICKET_REJECTIONS).toContain(result.reason);
		}
	});
});
