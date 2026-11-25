/**
 * BORD-1111 (A6) RT-5a: the realtime subscribe ticket (impl/adr/rt.md §4.5).
 *
 * The app server mints a compact JWS (ES256) after it has verified the session
 * and the workspace membership. The AppSync Lambda authorizer verifies it. A
 * ticket covers one workspace and exactly one channel for at most 15 minutes.
 * The app holds the P-256 private key (`REALTIME_TICKET_PRIVATE_KEY`). The
 * Lambda holds only public keys (`TICKET_PUBLIC_KEYS`), selected by `kid`.
 *
 * Server-only (node:crypto, no dependencies). Verification is deliberately
 * narrower than a general JWT library: one algorithm, one header shape, one
 * claim set, and the exact serialization `mintRealtimeTicket` writes. Anything
 * else fails closed with a reason from a closed list. Verification never throws.
 */
import {
	createPrivateKey,
	createPublicKey,
	KeyObject,
	randomUUID,
	sign,
	verify,
} from "node:crypto";
import {
	parseWorkspaceChannelPath,
	REALTIME_TICKET_ALG,
	REALTIME_TICKET_AUDIENCE,
	REALTIME_TICKET_ISSUER,
	REALTIME_TICKET_MAX_BYTES,
	REALTIME_TICKET_TTL_SECONDS,
	REALTIME_UUID_PATTERN,
	type RealtimeTicketClaims,
} from "../v2/contract";

/** JOSE `typ` of every ticket. */
export const REALTIME_TICKET_TYP = "JWT" as const;
/** Default clock skew the verifier tolerates on `exp` and `iat`, in seconds. */
export const REALTIME_TICKET_SKEW_SECONDS = 30;
const MAX_SKEW_SECONDS = 300;
/** `kid`: `REALTIME_TICKET_KEY_ID` in the app, a key of `TICKET_PUBLIC_KEYS` in the Lambda. */
export const REALTIME_TICKET_KID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
/** `jti`: 1-64 URL-safe characters. The minter defaults to a random UUID. */
export const REALTIME_TICKET_JTI_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
/**
 * Compact JWS shape: three unpadded base64url segments, nothing else. The API
 * `identityValidationExpression` (RT-5b) pre-checks the same shape.
 */
export const REALTIME_TICKET_COMPACT_PATTERN =
	/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

const P256_CURVE = "prime256v1";
const ES256_SIGNATURE_BYTES = 64;
const HEADER_KEYS = ["alg", "typ", "kid"] as const;
const CLAIM_KEYS = [
	"iss",
	"aud",
	"sub",
	"ws",
	"ch",
	"iat",
	"exp",
	"jti",
] as const;

/** Every reason `verifyRealtimeTicket` can return (closed list). */
export const REALTIME_TICKET_REJECTIONS = [
	"verifier_misconfigured",
	"malformed",
	"too_large",
	"header_invalid",
	"alg_not_allowed",
	"unknown_kid",
	"key_invalid",
	"signature_invalid",
	"claims_invalid",
	"issuer_mismatch",
	"audience_mismatch",
	"subject_invalid",
	"workspace_invalid",
	"channel_invalid",
	"channel_workspace_mismatch",
	"jti_invalid",
	"lifetime_invalid",
	"not_yet_valid",
	"expired",
	"internal_error",
] as const;

export type RealtimeTicketRejection =
	(typeof REALTIME_TICKET_REJECTIONS)[number];

export type RealtimeTicketVerification =
	| { readonly ok: true; readonly claims: RealtimeTicketClaims }
	| { readonly ok: false; readonly reason: RealtimeTicketRejection };

/** `kid` → P-256 public key, as a `KeyObject` or an SPKI PEM. */
export type RealtimeTicketPublicKeys = Readonly<
	Record<string, KeyObject | string>
>;

export type VerifyRealtimeTicketOptions = {
	readonly publicKeys: RealtimeTicketPublicKeys;
	/** Epoch milliseconds (default `Date.now()`). */
	readonly now?: number;
	/** 0..300 (default 30). */
	readonly skewSeconds?: number;
};

export type MintRealtimeTicketInput = {
	/** P-256 private key: a `KeyObject` or a PKCS8 PEM (`REALTIME_TICKET_PRIVATE_KEY`). */
	readonly privateKey: KeyObject | string;
	/** `kid` header, naming the matching public key in `TICKET_PUBLIC_KEYS`. */
	readonly keyId: string;
	/** C1 uid (`auth.users.id`), a lowercase UUID. */
	readonly uid: string;
	/** Lowercase UUID; must be the workspace of `channel`. */
	readonly workspaceId: string;
	/** `workspaceChannelPath(workspaceId, channelKey)`. */
	readonly channel: string;
	/** Epoch milliseconds (default `Date.now()`); `iat` = floor(now / 1000). */
	readonly now?: number;
	/** 1..REALTIME_TICKET_TTL_SECONDS (default 900); `exp` = `iat` + ttl. */
	readonly ttlSeconds?: number;
	/** Default: a random UUID. */
	readonly jti?: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const hasExactKeys = (
	value: Record<string, unknown>,
	keys: readonly string[],
): boolean => {
	const own = Object.keys(value);
	return (
		own.length === keys.length && keys.every((key) => Object.hasOwn(value, key))
	);
};

const isEpochSeconds = (value: unknown): value is number =>
	typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

const isP256 = (key: KeyObject): boolean =>
	key.asymmetricKeyType === "ec" &&
	key.asymmetricKeyDetails?.namedCurve === P256_CURVE;

const base64url = (text: string): string =>
	Buffer.from(text, "utf8").toString("base64url");

/** The only header serialization a ticket may carry. */
const serializeHeader = (kid: string): string =>
	JSON.stringify({ alg: REALTIME_TICKET_ALG, typ: REALTIME_TICKET_TYP, kid });

/** The only claims serialization a ticket may carry (key order of `CLAIM_KEYS`). */
const serializeClaims = (claims: RealtimeTicketClaims): string =>
	JSON.stringify({
		iss: claims.iss,
		aud: claims.aud,
		sub: claims.sub,
		ws: claims.ws,
		ch: claims.ch,
		iat: claims.iat,
		exp: claims.exp,
		jti: claims.jti,
	});

/** Strict base64url: canonical, unpadded encodings only (no malleable trailing bits). */
const decodeSegment = (segment: string): Buffer | null => {
	if (segment.length % 4 === 1) return null;
	const bytes = Buffer.from(segment, "base64url");
	return bytes.toString("base64url") === segment ? bytes : null;
};

/** Fatal UTF-8 (no replacement characters, a BOM is not stripped), then a JSON object. */
const parseJsonObject = (
	bytes: Buffer,
): {
	readonly text: string;
	readonly value: Record<string, unknown>;
} | null => {
	try {
		const text = new TextDecoder("utf-8", {
			fatal: true,
			ignoreBOM: true,
		}).decode(bytes);
		const value: unknown = JSON.parse(text);
		return isRecord(value) ? { text, value } : null;
	} catch {
		return null;
	}
};

/** A P-256 public `KeyObject`, or null. PEM must be SPKI: private key material is refused. */
export const toRealtimeTicketPublicKey = (value: unknown): KeyObject | null => {
	try {
		if (value instanceof KeyObject) {
			return value.type === "public" && isP256(value) ? value : null;
		}
		if (typeof value !== "string") return null;
		const pem = value.trim();
		if (!pem.startsWith("-----BEGIN PUBLIC KEY-----")) return null;
		if (pem.includes("PRIVATE KEY")) return null;
		const key = createPublicKey({ key: pem, format: "pem" });
		return key.type === "public" && isP256(key) ? key : null;
	} catch {
		return null;
	}
};

const toP256PrivateKey = (value: unknown): KeyObject => {
	let key: KeyObject | null = null;
	if (value instanceof KeyObject) {
		key = value;
	} else if (
		typeof value === "string" &&
		value.trim().startsWith("-----BEGIN PRIVATE KEY-----")
	) {
		try {
			key = createPrivateKey({ key: value, format: "pem" });
		} catch {
			key = null;
		}
	}
	if (!key || key.type !== "private" || !isP256(key)) {
		throw new Error(
			"mintRealtimeTicket: privateKey must be a P-256 private key (KeyObject or PKCS8 PEM)",
		);
	}
	return key;
};

const isUuid = (value: unknown): value is string =>
	typeof value === "string" && REALTIME_UUID_PATTERN.test(value);

/**
 * Sign a ticket for one channel. Throws on invalid input (fixed messages that
 * never contain key material or ids): a caller bug, never a client error.
 */
export const mintRealtimeTicket = (input: MintRealtimeTicketInput): string => {
	const key = toP256PrivateKey(input.privateKey);
	const { keyId, uid, workspaceId, channel } = input;
	if (typeof keyId !== "string" || !REALTIME_TICKET_KID_PATTERN.test(keyId)) {
		throw new Error(
			"mintRealtimeTicket: keyId must match [A-Za-z0-9._-]{1,64}",
		);
	}
	if (!isUuid(uid)) {
		throw new Error("mintRealtimeTicket: uid must be a lowercase UUID");
	}
	if (!isUuid(workspaceId)) {
		throw new Error("mintRealtimeTicket: workspaceId must be a lowercase UUID");
	}
	const parsed = parseWorkspaceChannelPath(channel);
	if (!parsed || parsed.workspaceId !== workspaceId) {
		throw new Error(
			"mintRealtimeTicket: channel must be the workspace's /ws/{workspaceId}/{channelKey} path",
		);
	}
	const ttl = input.ttlSeconds ?? REALTIME_TICKET_TTL_SECONDS;
	if (
		!Number.isSafeInteger(ttl) ||
		ttl < 1 ||
		ttl > REALTIME_TICKET_TTL_SECONDS
	) {
		throw new Error(
			`mintRealtimeTicket: ttlSeconds must be an integer in 1..${REALTIME_TICKET_TTL_SECONDS}`,
		);
	}
	const now = input.now ?? Date.now();
	if (typeof now !== "number" || !Number.isFinite(now) || now < 0) {
		throw new Error("mintRealtimeTicket: now must be epoch milliseconds");
	}
	const jti = input.jti ?? randomUUID();
	if (typeof jti !== "string" || !REALTIME_TICKET_JTI_PATTERN.test(jti)) {
		throw new Error("mintRealtimeTicket: jti must match [A-Za-z0-9_-]{1,64}");
	}
	const iat = Math.floor(now / 1000);
	const claims: RealtimeTicketClaims = {
		iss: REALTIME_TICKET_ISSUER,
		aud: REALTIME_TICKET_AUDIENCE,
		sub: uid,
		ws: workspaceId,
		ch: channel,
		iat,
		exp: iat + ttl,
		jti,
	};
	const signingInput = `${base64url(serializeHeader(keyId))}.${base64url(serializeClaims(claims))}`;
	const signature = sign("sha256", Buffer.from(signingInput, "ascii"), {
		key,
		dsaEncoding: "ieee-p1363",
	});
	if (signature.length !== ES256_SIGNATURE_BYTES) {
		throw new Error("mintRealtimeTicket: unexpected ES256 signature length");
	}
	const ticket = `${signingInput}.${signature.toString("base64url")}`;
	if (ticket.length > REALTIME_TICKET_MAX_BYTES) {
		throw new Error(
			"mintRealtimeTicket: ticket exceeds REALTIME_TICKET_MAX_BYTES",
		);
	}
	return ticket;
};

const reject = (
	reason: RealtimeTicketRejection,
): RealtimeTicketVerification => ({
	ok: false,
	reason,
});

const verifyTicket = (
	token: unknown,
	options: VerifyRealtimeTicketOptions,
): RealtimeTicketVerification => {
	const publicKeys: unknown = options?.publicKeys;
	const nowMs = options?.now ?? Date.now();
	const skew = options?.skewSeconds ?? REALTIME_TICKET_SKEW_SECONDS;
	if (
		!isRecord(publicKeys) ||
		typeof nowMs !== "number" ||
		!Number.isFinite(nowMs) ||
		nowMs < 0 ||
		!Number.isSafeInteger(skew) ||
		skew < 0 ||
		skew > MAX_SKEW_SECONDS
	) {
		return reject("verifier_misconfigured");
	}

	// 1. Shape: a bounded string of three canonical base64url segments.
	if (typeof token !== "string") return reject("malformed");
	if (
		token.length > REALTIME_TICKET_MAX_BYTES ||
		Buffer.byteLength(token, "utf8") > REALTIME_TICKET_MAX_BYTES
	) {
		return reject("too_large");
	}
	if (!REALTIME_TICKET_COMPACT_PATTERN.test(token)) return reject("malformed");
	const [headerSegment, payloadSegment, signatureSegment] = token.split(".");
	const headerBytes = decodeSegment(headerSegment);
	const payloadBytes = decodeSegment(payloadSegment);
	const signature = decodeSegment(signatureSegment);
	if (!headerBytes || !payloadBytes || !signature) return reject("malformed");

	// 2. Header: exactly {alg: "ES256", typ: "JWT", kid}, in mint's serialization.
	//    No crit/jku/jwk/x5u/x5c/none/HS*/RS*/ES384: the algorithm is never negotiated.
	const header = parseJsonObject(headerBytes);
	if (!header) return reject("header_invalid");
	if (header.value.alg !== REALTIME_TICKET_ALG)
		return reject("alg_not_allowed");
	if (
		!hasExactKeys(header.value, HEADER_KEYS) ||
		header.value.typ !== REALTIME_TICKET_TYP
	) {
		return reject("header_invalid");
	}
	const kid = header.value.kid;
	if (
		typeof kid !== "string" ||
		!REALTIME_TICKET_KID_PATTERN.test(kid) ||
		header.text !== serializeHeader(kid)
	) {
		return reject("header_invalid");
	}

	// 3. Key: a configured kid whose key is a P-256 public key (no HMAC/RSA confusion).
	if (!Object.hasOwn(publicKeys, kid)) return reject("unknown_kid");
	const key = toRealtimeTicketPublicKey(publicKeys[kid]);
	if (!key) return reject("key_invalid");

	// 4. Signature: raw r||s (IEEE P1363, 64 bytes) over the first two segments.
	if (signature.length !== ES256_SIGNATURE_BYTES) {
		return reject("signature_invalid");
	}
	let valid = false;
	try {
		valid = verify(
			"sha256",
			Buffer.from(`${headerSegment}.${payloadSegment}`, "ascii"),
			{ key, dsaEncoding: "ieee-p1363" },
			signature,
		);
	} catch {
		valid = false;
	}
	if (!valid) return reject("signature_invalid");

	// 5. Claims: exactly the eight claims, typed, in mint's serialization.
	const payload = parseJsonObject(payloadBytes);
	if (!payload || !hasExactKeys(payload.value, CLAIM_KEYS)) {
		return reject("claims_invalid");
	}
	const { iss, aud, sub, ws, ch, iat, exp, jti } = payload.value;
	if (
		typeof iss !== "string" ||
		typeof aud !== "string" ||
		typeof sub !== "string" ||
		typeof ws !== "string" ||
		typeof ch !== "string" ||
		typeof jti !== "string" ||
		!isEpochSeconds(iat) ||
		!isEpochSeconds(exp)
	) {
		return reject("claims_invalid");
	}
	if (iss !== REALTIME_TICKET_ISSUER) return reject("issuer_mismatch");
	if (aud !== REALTIME_TICKET_AUDIENCE) return reject("audience_mismatch");
	const claims: RealtimeTicketClaims = { iss, aud, sub, ws, ch, iat, exp, jti };
	if (payload.text !== serializeClaims(claims)) return reject("claims_invalid");
	if (!isUuid(sub)) return reject("subject_invalid");
	if (!isUuid(ws)) return reject("workspace_invalid");
	const channel = parseWorkspaceChannelPath(ch);
	if (!channel) return reject("channel_invalid");
	if (channel.workspaceId !== ws) return reject("channel_workspace_mismatch");
	if (!REALTIME_TICKET_JTI_PATTERN.test(jti)) return reject("jti_invalid");

	// 6. Time: lifetime ≤ 15 min, issued not in the future, not expired (± skew).
	if (exp <= iat || exp - iat > REALTIME_TICKET_TTL_SECONDS) {
		return reject("lifetime_invalid");
	}
	const nowSeconds = Math.floor(nowMs / 1000);
	if (iat > nowSeconds + skew) return reject("not_yet_valid");
	if (exp <= nowSeconds - skew) return reject("expired");

	return { ok: true, claims: Object.freeze(claims) };
};

/** Verify a ticket. Never throws: every failure is `{ ok: false, reason }`. */
export const verifyRealtimeTicket = (
	token: unknown,
	options: VerifyRealtimeTicketOptions,
): RealtimeTicketVerification => {
	try {
		return verifyTicket(token, options);
	} catch {
		return reject("internal_error");
	}
};
