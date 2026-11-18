import type { SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { ConfigError } from "./config";

/** Secret `sb12/cognito/identity`: `{"hmacSecret": "...", "vercelProtectionBypass"?: "..."}`. */
export interface IdentitySecret {
	hmacSecret: string;
	vercelProtectionBypass?: string;
}

export type SecretStringLoader = (
	secretArn: string,
	signal: AbortSignal,
) => Promise<string>;

export interface SecretCache {
	get(secretArn: string, signal: AbortSignal): Promise<IdentitySecret>;
	/** Forget the cached value (after a 401, e.g. a rotated secret). */
	invalidate(): void;
}

// The identity endpoint stays dark with a shorter secret (PR D).
const MIN_SECRET_BYTES = 32;

export const parseIdentitySecret = (raw: string): IdentitySecret => {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		throw new ConfigError("identity secret");
	}
	const { hmacSecret, vercelProtectionBypass } = (parsed ?? {}) as Record<
		string,
		unknown
	>;
	if (
		typeof hmacSecret !== "string" ||
		Buffer.byteLength(hmacSecret, "utf8") < MIN_SECRET_BYTES
	) {
		throw new ConfigError("identity secret");
	}
	return typeof vercelProtectionBypass === "string" && vercelProtectionBypass
		? { hmacSecret, vercelProtectionBypass }
		: { hmacSecret };
};

/** Cached per container; a failed load is not cached, so the next call retries. */
export const createSecretCache = (load: SecretStringLoader): SecretCache => {
	let cached: { arn: string; value: Promise<IdentitySecret> } | undefined;
	return {
		get(secretArn, signal) {
			if (cached?.arn === secretArn) return cached.value;
			const entry = {
				arn: secretArn,
				value: load(secretArn, signal).then(parseIdentitySecret),
			};
			cached = entry;
			entry.value.catch(() => {
				if (cached === entry) cached = undefined;
			});
			return entry.value;
		},
		invalidate() {
			cached = undefined;
		},
	};
};

let client: SecretsManagerClient | undefined;

/** GetSecretValue via the AWS SDK of the nodejs22.x runtime (external in the bundle). */
export const loadSecretFromSecretsManager: SecretStringLoader = async (
	secretArn,
	signal,
) => {
	const sdk = await import("@aws-sdk/client-secrets-manager");
	client ??= new sdk.SecretsManagerClient({ maxAttempts: 2 });
	const output = await client.send(
		new sdk.GetSecretValueCommand({ SecretId: secretArn }),
		{ abortSignal: signal },
	);
	if (typeof output.SecretString !== "string") {
		throw new ConfigError("identity secret");
	}
	return output.SecretString;
};
