import { ConfigError, type IdentityConfig } from "./config";
import {
	IDENTITY_SIGNATURE_HEADER,
	IDENTITY_TIMESTAMP_HEADER,
	signIdentityRequest,
} from "./hmac";
import type { SecretCache } from "./secret";

/**
 * Client for `POST /api/internal/cognito/identity` (ADR auth §3.7, PR D).
 * Budgets cover the whole call (secret load + HTTP) and stay inside
 * Cognito's fixed 5 s trigger limit. Nothing is logged here.
 */
export const IDENTITY_TIMEOUT_MS = 3_500;
export const PROVISION_BUDGET_MS = 1_500;
const MAX_RESPONSE_CHARS = 16_384;

export type IdentityOp = "migrate" | "lookup" | "signup-check" | "provision";
export type IdentityFailure =
	| "timeout"
	| "unavailable"
	| "unauthorized"
	| "invalid_response"
	| "config_error";
export type IdentityResult = Record<string, unknown> & { ok: boolean };

export class IdentityError extends Error {
	constructor(readonly kind: IdentityFailure) {
		super(`Identity request failed (${kind})`);
		this.name = "IdentityError";
	}
}

export interface IdentityDeps {
	config: IdentityConfig;
	secrets: SecretCache;
	fetch: typeof fetch;
	now: () => number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const send = async (
	deps: IdentityDeps,
	op: IdentityOp,
	payload: Record<string, unknown>,
	signal: AbortSignal,
): Promise<IdentityResult> => {
	const secret = await deps.secrets.get(deps.config.secretArn, signal);
	const body = JSON.stringify({ op, ...payload });
	const timestamp = Math.floor(deps.now() / 1000);
	const headers: Record<string, string> = {
		"content-type": "application/json",
		[IDENTITY_TIMESTAMP_HEADER]: String(timestamp),
		[IDENTITY_SIGNATURE_HEADER]: signIdentityRequest(
			secret.hmacSecret,
			timestamp,
			body,
		),
	};
	if (secret.vercelProtectionBypass) {
		headers["x-vercel-protection-bypass"] = secret.vercelProtectionBypass;
	}
	// Never follow a redirect: it would replay a signed body (maybe a password).
	const response = await deps.fetch(deps.config.endpoint, {
		method: "POST",
		headers,
		body,
		redirect: "error",
		signal,
	});
	if (response.status === 401) {
		deps.secrets.invalidate();
		throw new IdentityError("unauthorized");
	}
	if (response.status !== 200) throw new IdentityError("unavailable");
	const text = await response.text();
	let parsed: unknown;
	try {
		parsed = text.length <= MAX_RESPONSE_CHARS ? JSON.parse(text) : undefined;
	} catch {
		parsed = undefined;
	}
	if (!isRecord(parsed) || typeof parsed.ok !== "boolean") {
		throw new IdentityError("invalid_response");
	}
	return parsed as IdentityResult;
};

/** One signed op; every failure (incl. the deadline) is an IdentityError. */
export const callIdentity = (
	deps: IdentityDeps,
	op: IdentityOp,
	payload: Record<string, unknown>,
	timeoutMs = IDENTITY_TIMEOUT_MS,
): Promise<IdentityResult> => {
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const deadline = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			controller.abort();
			reject(new IdentityError("timeout"));
		}, timeoutMs);
	});
	const attempt = send(deps, op, payload, controller.signal).catch(
		(error: unknown) => {
			if (error instanceof IdentityError) throw error;
			if (error instanceof ConfigError) throw new IdentityError("config_error");
			throw new IdentityError(
				controller.signal.aborted ? "timeout" : "unavailable",
			);
		},
	);
	return Promise.race([attempt, deadline]).finally(() => clearTimeout(timer));
};
