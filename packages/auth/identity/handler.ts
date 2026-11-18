/**
 * BORD-1112 (AUTH wave 3, ADR §3.7, PR D): the identity endpoint the Cognito triggers call
 * (POST /api/internal/cognito/identity in apps/app; the route only reads the body and
 * injects the store).
 *
 * - Dark (404) unless AUTH_BACKEND=cognito and COGNITO_IDENTITY_HMAC_SECRET has ≥ 32 bytes.
 * - HMAC per ./signature (±300 s), checked before the body is parsed; 401 otherwise.
 * - Replays inside the window are accepted on purpose: there is no nonce store, and every
 *   op is read-only (migrate, lookup, signup-check) or idempotent (provision: a replay
 *   answers "exists" and writes nothing).
 * - Every negative outcome of an op is 200 `{ok:false}` (provision conflict adds
 *   `status:"conflict"`), so callers learn nothing extra. `migrate` runs exactly one bcrypt
 *   compare on every path.
 * - The uid is the identity (custom:uid): `signup-check {email, uid}` refuses an existing
 *   uid as well as an existing email, and `provision` answers "conflict" for an existing
 *   uid with another email (the SQL decides).
 * - Logs one line per request: op + outcome. Never the body, email, password, hash or uid.
 */
import { z } from "zod";
import {
	legacyEligibility,
	profileNames,
	verifyLegacyPassword,
} from "./password";
import {
	IDENTITY_SIGNATURE_HEADER,
	IDENTITY_TIMESTAMP_HEADER,
	verifyIdentitySignature,
} from "./signature";
import type { IdentityProvisionInput, IdentityStore } from "./types";

export const IDENTITY_MAX_BODY_BYTES = 4096;
const MIN_SECRET_BYTES = 32;

export type IdentityEnv = Readonly<Record<string, string | undefined>>;

/**
 * The HMAC secret when the endpoint is on, else null. A local copy of the flag rule
 * (PR A owns packages/auth/backend.ts; dedupe once both are merged).
 */
const identitySecret = (env: IdentityEnv): string | null => {
	if (env.AUTH_BACKEND?.trim().toLowerCase() !== "cognito") return null;
	const secret = env.COGNITO_IDENTITY_HMAC_SECRET?.trim() ?? "";
	return Buffer.byteLength(secret, "utf8") >= MIN_SECRET_BYTES ? secret : null;
};

export const isIdentityEndpointEnabled = (env: IdentityEnv): boolean =>
	identitySecret(env) !== null;

/** Reads the raw body as text, refusing more than `limit` bytes (declared or streamed). */
export const readIdentityBody = async (
	request: Pick<Request, "headers" | "body">,
	limit = IDENTITY_MAX_BODY_BYTES,
): Promise<
	| { readonly ok: true; readonly rawBody: string }
	| { readonly ok: false; readonly status: 413 }
> => {
	const declared = request.headers.get("content-length")?.trim();
	if (declared && /^[0-9]+$/.test(declared) && Number(declared) > limit) {
		return { ok: false, status: 413 };
	}
	if (request.body === null) return { ok: true, rawBody: "" };
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.byteLength;
		if (total > limit) {
			await reader.cancel().catch(() => undefined);
			return { ok: false, status: 413 };
		}
		chunks.push(value);
	}
	const bytes = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	// ignoreBOM: keep the bytes exactly as signed
	return {
		ok: true,
		rawBody: new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes),
	};
};

const UUID_RE =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const emailSchema = z
	.string()
	.trim()
	.toLowerCase()
	.min(3)
	.max(320)
	.regex(/^[^\s@]+@[^\s@]+$/);
const uidSchema = z.string().regex(UUID_RE);
// Cognito caps passwords at 256 characters
const passwordSchema = z.string().min(1).max(256);
const nameSchema = z.string().max(256).optional();

const identityRequestSchema = z.discriminatedUnion("op", [
	z.object({
		op: z.literal("migrate"),
		email: emailSchema,
		password: passwordSchema,
	}),
	z.object({ op: z.literal("lookup"), email: emailSchema }),
	// uid: the custom:uid the sign-up claims (PR C sends it); required
	z.object({
		op: z.literal("signup-check"),
		email: emailSchema,
		uid: uidSchema,
	}),
	z.object({
		op: z.literal("provision"),
		uid: uidSchema,
		email: emailSchema,
		firstName: nameSchema,
		lastName: nameSchema,
		fullName: nameSchema,
	}),
]);

type IdentityOperation = z.infer<typeof identityRequestSchema>;
export type IdentityOp = IdentityOperation["op"];

export type IdentityLogEntry = {
	readonly op: IdentityOp | null;
	readonly outcome: string;
};

export type IdentityHeaders = { get(name: string): string | null };

export type IdentityRequest = {
	readonly rawBody: string;
	readonly headers: IdentityHeaders;
	/** Epoch milliseconds. */
	readonly now: number;
	readonly env: IdentityEnv;
	readonly store: IdentityStore;
	readonly log?: (entry: IdentityLogEntry) => void;
};

export type IdentityResponse = {
	readonly status: 200 | 400 | 401 | 404 | 413;
	readonly body: Readonly<Record<string, unknown>> | null;
};

const defaultLog = (entry: IdentityLogEntry) => {
	console.info(JSON.stringify({ event: "cognito_identity", ...entry }));
};

type OpResult = {
	readonly body: Readonly<Record<string, unknown>>;
	readonly outcome: string;
};

const FAILED = { ok: false } as const;

const migrate = async (
	input: Extract<IdentityOperation, { op: "migrate" }>,
	store: IdentityStore,
	now: number,
): Promise<OpResult> => {
	let row: Awaited<ReturnType<IdentityStore["findUserByEmail"]>> = null;
	let storeFailed = false;
	try {
		row = await store.findUserByEmail(input.email);
	} catch {
		storeFailed = true;
	}
	const eligibility = row === null ? null : legacyEligibility(row, now);
	const usable = row !== null && eligibility === "eligible" ? row : null;
	// exactly one compare on every path: the dummy hash when there is no usable row
	const matched = await verifyLegacyPassword(
		input.password,
		usable?.encryptedPassword ?? null,
	);
	if (storeFailed) return { body: FAILED, outcome: "store_error" };
	if (row === null) return { body: FAILED, outcome: "no_user" };
	if (usable === null)
		return { body: FAILED, outcome: `ineligible:${eligibility}` };
	if (!matched) return { body: FAILED, outcome: "wrong_password" };
	return {
		body: { ok: true, uid: usable.id, ...profileNames(usable.userMetadata) },
		outcome: "ok",
	};
};

const lookup = async (
	email: string,
	store: IdentityStore,
	now: number,
): Promise<OpResult> => {
	let row: Awaited<ReturnType<IdentityStore["findUserByEmail"]>>;
	try {
		row = await store.findUserByEmail(email);
	} catch {
		return { body: FAILED, outcome: "store_error" };
	}
	if (row === null) return { body: FAILED, outcome: "no_user" };
	const eligibility = legacyEligibility(row, now);
	if (eligibility !== "eligible") {
		return { body: FAILED, outcome: `ineligible:${eligibility}` };
	}
	return {
		body: { ok: true, uid: row.id, ...profileNames(row.userMetadata) },
		outcome: "ok",
	};
};

/**
 * `allowed` only when no auth.users row has the email AND no row has the uid. The uid
 * becomes the custom:uid claim (the identity), so a sign-up must never claim an existing
 * one, whatever its email. Both lookups run; any store error fails closed.
 */
const signupCheck = async (
	input: Extract<IdentityOperation, { op: "signup-check" }>,
	store: IdentityStore,
): Promise<OpResult> => {
	try {
		const [row, profile] = await Promise.all([
			store.findUserByEmail(input.email),
			store.getUserProfile(input.uid),
		]);
		if (row !== null) {
			return { body: { ok: true, allowed: false }, outcome: "taken:email" };
		}
		if (profile !== null) {
			return { body: { ok: true, allowed: false }, outcome: "taken:uid" };
		}
		return { body: { ok: true, allowed: true }, outcome: "allowed" };
	} catch {
		return { body: FAILED, outcome: "store_error" };
	}
};

const provision = async (
	input: Extract<IdentityOperation, { op: "provision" }>,
	store: IdentityStore,
): Promise<OpResult> => {
	const metadata: {
		first_name?: string;
		last_name?: string;
		full_name?: string;
	} = {};
	const names = profileNames({
		first_name: input.firstName,
		last_name: input.lastName,
		full_name: input.fullName,
	});
	if (names.firstName !== undefined) metadata.first_name = names.firstName;
	if (names.lastName !== undefined) metadata.last_name = names.lastName;
	if (names.fullName !== undefined) metadata.full_name = names.fullName;
	const request: IdentityProvisionInput = {
		uid: input.uid,
		email: input.email,
		metadata,
	};
	try {
		const status = await store.provisionUser(request);
		if (status === "conflict") {
			return { body: { ok: false, status: "conflict" }, outcome: "conflict" };
		}
		return { body: { ok: true, status }, outcome: status };
	} catch {
		return { body: FAILED, outcome: "store_error" };
	}
};

const runOperation = (
	operation: IdentityOperation,
	store: IdentityStore,
	now: number,
): Promise<OpResult> => {
	switch (operation.op) {
		case "migrate":
			return migrate(operation, store, now);
		case "lookup":
			return lookup(operation.email, store, now);
		case "signup-check":
			return signupCheck(operation, store);
		case "provision":
			return provision(operation, store);
	}
};

export const handleIdentityRequest = async (
	request: IdentityRequest,
): Promise<IdentityResponse> => {
	const log = request.log ?? defaultLog;
	const secret = identitySecret(request.env);
	if (secret === null) return { status: 404, body: null };

	if (Buffer.byteLength(request.rawBody, "utf8") > IDENTITY_MAX_BODY_BYTES) {
		log({ op: null, outcome: "payload_too_large" });
		return { status: 413, body: { ok: false, error: "payload_too_large" } };
	}

	const signature = verifyIdentitySignature({
		secret,
		timestamp: request.headers.get(IDENTITY_TIMESTAMP_HEADER),
		signature: request.headers.get(IDENTITY_SIGNATURE_HEADER),
		rawBody: request.rawBody,
		nowSeconds: Math.floor(request.now / 1000),
	});
	if (!signature.ok) {
		log({ op: null, outcome: `unauthorized:${signature.reason}` });
		return { status: 401, body: { ok: false, error: "unauthorized" } };
	}

	let json: unknown;
	try {
		json = JSON.parse(request.rawBody);
	} catch {
		log({ op: null, outcome: "bad_request:json" });
		return { status: 400, body: { ok: false, error: "bad_request" } };
	}
	const parsed = identityRequestSchema.safeParse(json);
	if (!parsed.success) {
		log({ op: null, outcome: "bad_request:input" });
		return { status: 400, body: { ok: false, error: "bad_request" } };
	}

	const result = await runOperation(parsed.data, request.store, request.now);
	log({ op: parsed.data.op, outcome: result.outcome });
	return { status: 200, body: result.body };
};
