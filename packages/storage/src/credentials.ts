import {
	DEFAULT_SIGNED_URL_TTL_SECONDS,
	DEFAULT_UPLOAD_URL_TTL_SECONDS,
	resolveMediaUrlTtlSeconds,
	resolveProviderUrlTtlSeconds,
	type StorageDriver,
} from "./keys";

/**
 * Where the S3 client gets its credentials (BORD-1109). Highest first:
 *
 * 1. `vercel-oidc`: STORAGE_DRIVER=aws_s3 + STORAGE_AWS_ROLE_ARN, running on
 *    Vercel (VERCEL=1). The function's Vercel OIDC token is exchanged for a
 *    role session (sts:AssumeRoleWithWebIdentity) by
 *    `@vercel/oidc-aws-credentials-provider`. No static keys.
 * 2. `static-keys`: STORAGE_ACCESS_KEY + STORAGE_SECRET_KEY (MinIO, legacy).
 * 3. `default-chain`: the SDK default provider chain. On the ECS worker that
 *    is the task role; this path is unchanged.
 *
 * Outside Vercel a role ARN is ignored, so a leaked STORAGE_AWS_ROLE_ARN can
 * never move the worker off its task role.
 */
export type StorageCredentialSource =
	| "vercel-oidc"
	| "static-keys"
	| "default-chain";

export type CredentialEnv = {
	readonly STORAGE_DRIVER?: StorageDriver | null;
	readonly STORAGE_ACCESS_KEY?: string | null;
	readonly STORAGE_SECRET_KEY?: string | null;
	readonly STORAGE_AWS_ROLE_ARN?: string | null;
	readonly STORAGE_AWS_ROLE_SESSION_SECONDS?: string | null;
	readonly STORAGE_MEDIA_URL_TTL_SECONDS?: string | null;
	readonly STORAGE_PROVIDER_URL_TTL_SECONDS?: string | null;
};

/** Runtime facts outside the STORAGE_* schema. Vercel sets VERCEL=1. */
export type StorageRuntime = { readonly VERCEL?: string | null };

export const currentStorageRuntime = (): StorageRuntime => ({
	VERCEL: process.env.VERCEL,
});

/** Requested role session length (STS DurationSeconds). */
export const DEFAULT_ROLE_SESSION_SECONDS = 7200;
/** STS AssumeRoleWithWebIdentity bounds (IAM max_session_duration ≤ 12 h). */
const MIN_ROLE_SESSION_SECONDS = 900;
const MAX_ROLE_SESSION_SECONDS = 43_200;
/** Lifetime kept on top of the longest presign TTL (clock skew, slow requests). */
export const ROLE_SESSION_SAFETY_SECONDS = 300;
/** The SDK replaces cached credentials 5 minutes before their expiry. */
const SDK_REFRESH_WINDOW_SECONDS = 300;
/** A session must stay usable for signing at least this long. */
const MIN_SESSION_REUSE_SECONDS = 300;
const ROLE_SESSION_NAME = "sb12-vercel-storage";
const ROLE_ARN_PATTERN =
	/^arn:aws[a-z-]*:iam::\d{12}:role\/[\w+=,.@/-]{1,512}$/;

export const resolveStorageCredentialSource = (
	env: CredentialEnv,
	runtime: StorageRuntime = currentStorageRuntime(),
): StorageCredentialSource => {
	if (
		env.STORAGE_DRIVER === "aws_s3" &&
		env.STORAGE_AWS_ROLE_ARN?.trim() &&
		runtime.VERCEL === "1"
	) {
		return "vercel-oidc";
	}
	if (env.STORAGE_ACCESS_KEY && env.STORAGE_SECRET_KEY) return "static-keys";
	return "default-chain";
};

/**
 * Longest TTL the code signs with by default (review N2): the env TTLs
 * (provider 3600 s and browser 600 s by default), getSignedUrl's 3600 s
 * default and the 300 s upload default. Lowering an env TTL never shrinks it
 * below a hard-coded default.
 */
export const resolveLongestPresignTtlSeconds = (env: CredentialEnv): number =>
	Math.max(
		resolveProviderUrlTtlSeconds(env),
		resolveMediaUrlTtlSeconds(env),
		DEFAULT_SIGNED_URL_TTL_SECONDS,
		DEFAULT_UPLOAD_URL_TTL_SECONDS,
	);

/**
 * Lifetime a session must still have when it signs: the longest presign TTL
 * plus a safety margin. A presigned URL stops working when the session that
 * signed it expires, whatever its X-Amz-Expires says.
 */
export const resolveSigningHeadroomSeconds = (env: CredentialEnv): number =>
	resolveLongestPresignTtlSeconds(env) + ROLE_SESSION_SAFETY_SECONDS;

/**
 * On the Vercel OIDC path a session only guarantees the longest presign TTL,
 * so a longer `expiresInSeconds` is refused with an error instead of signing
 * a URL that dies with its session (review N2). Other sources are unchanged.
 */
export const assertPresignTtlCoveredBySession = (
	env: CredentialEnv,
	expiresInSeconds: number,
	runtime: StorageRuntime = currentStorageRuntime(),
): void => {
	if (resolveStorageCredentialSource(env, runtime) !== "vercel-oidc") return;
	const longest = resolveLongestPresignTtlSeconds(env);
	if (expiresInSeconds <= longest) return;
	throw new Error(
		`Presigned URL TTL ${expiresInSeconds} s exceeds the ${longest} s the Vercel OIDC role session covers, so the URL would stop working early. Request at most ${longest} s, or raise STORAGE_PROVIDER_URL_TTL_SECONDS together with STORAGE_AWS_ROLE_SESSION_SECONDS and the role's max_session_duration.`,
	);
};

export const resolveRoleSessionSeconds = (env: CredentialEnv): number => {
	const raw = env.STORAGE_AWS_ROLE_SESSION_SECONDS?.trim();
	if (!raw) return DEFAULT_ROLE_SESSION_SECONDS;
	const value = /^\d+$/.test(raw) ? Number.parseInt(raw, 10) : Number.NaN;
	if (
		!(value >= MIN_ROLE_SESSION_SECONDS && value <= MAX_ROLE_SESSION_SECONDS)
	) {
		throw new Error(
			`STORAGE_AWS_ROLE_SESSION_SECONDS must be a whole number of seconds between ${MIN_ROLE_SESSION_SECONDS} and ${MAX_ROLE_SESSION_SECONDS}.`,
		);
	}
	return value;
};

export type VercelOidcSettings = {
	readonly roleArn: string;
	readonly region: string;
	readonly durationSeconds: number;
	readonly headroomSeconds: number;
};

/** Validates the OIDC env. Throws a configuration error instead of signing short-lived URLs. */
export const resolveVercelOidcSettings = (
	env: CredentialEnv,
	region: string,
): VercelOidcSettings => {
	const roleArn = env.STORAGE_AWS_ROLE_ARN?.trim() ?? "";
	if (!ROLE_ARN_PATTERN.test(roleArn)) {
		throw new Error(
			"STORAGE_AWS_ROLE_ARN must be an IAM role ARN (arn:aws:iam::<account>:role/<name>).",
		);
	}
	const durationSeconds = resolveRoleSessionSeconds(env);
	const headroomSeconds = resolveSigningHeadroomSeconds(env);
	const longestTtl = headroomSeconds - ROLE_SESSION_SAFETY_SECONDS;
	const minimum =
		headroomSeconds + SDK_REFRESH_WINDOW_SECONDS + MIN_SESSION_REUSE_SECONDS;
	if (durationSeconds < minimum) {
		throw new Error(
			`STORAGE_AWS_ROLE_SESSION_SECONDS (${durationSeconds}) must be at least ${minimum}: the longest presign TTL (${longestTtl} s) plus ${minimum - longestTtl} s. Raise it together with the role's max_session_duration, or lower the TTLs.`,
		);
	}
	return { roleArn, region, durationSeconds, headroomSeconds };
};

type ExpiringCredentials = {
	readonly accessKeyId: string;
	readonly expiration?: Date;
};

/**
 * Refresh-ahead memo around a role-session provider, shared by every S3
 * client of the process (default and presign-upload).
 *
 * The SDK keeps credentials until 5 minutes before `expiration`. This wrapper
 * advertises `expiration - headroom`, so the SDK swaps sessions while the old
 * one still has `headroom` (≥ the longest presign TTL) left, and every URL it
 * signs lives its full TTL. Concurrent refreshes share one STS call.
 */
export const createRefreshAheadProvider = <T extends ExpiringCredentials>(
	source: () => Promise<T>,
	headroomSeconds: number,
	now: () => number = Date.now,
): (() => Promise<T>) => {
	const headroomMs = headroomSeconds * 1000;
	const reuseMs = headroomMs + SDK_REFRESH_WINDOW_SECONDS * 1000;
	let cached: T | undefined;
	let pending: Promise<T> | undefined;
	const usable = (credentials: T | undefined): credentials is T =>
		credentials !== undefined &&
		(credentials.expiration === undefined ||
			credentials.expiration.getTime() - now() > reuseMs);
	const advertise = (credentials: T): T =>
		credentials.expiration === undefined
			? credentials
			: {
					...credentials,
					expiration: new Date(credentials.expiration.getTime() - headroomMs),
				};
	return async () => {
		if (usable(cached)) return advertise(cached);
		pending ??= source()
			.then((credentials) => {
				cached = credentials;
				return credentials;
			})
			.finally(() => {
				pending = undefined;
			});
		const credentials = await pending;
		if (!usable(credentials)) {
			throw new Error(
				`The role session expires too soon to sign URLs valid for ${headroomSeconds} s. Raise STORAGE_AWS_ROLE_SESSION_SECONDS and the role's max_session_duration.`,
			);
		}
		return advertise(credentials);
	};
};

type OidcCredentials = {
	readonly accessKeyId: string;
	readonly secretAccessKey: string;
	readonly sessionToken?: string;
	readonly expiration?: Date;
};

let _oidcProvider:
	| {
			readonly signature: string;
			readonly provider: () => Promise<OidcCredentials>;
	  }
	| undefined;

/**
 * One process-wide provider per settings. The Vercel package is imported
 * lazily, so the worker and MinIO paths never load it. STS is called in the
 * bucket region (not the function region Vercel puts in AWS_REGION).
 */
export const getVercelOidcCredentialProvider = (
	settings: VercelOidcSettings,
): (() => Promise<OidcCredentials>) => {
	const signature = describeVercelOidcSettings(settings);
	if (_oidcProvider?.signature === signature) return _oidcProvider.provider;
	const source = async (): Promise<OidcCredentials> => {
		try {
			const { awsCredentialsProvider } = await import(
				"@vercel/oidc-aws-credentials-provider"
			);
			return await awsCredentialsProvider({
				roleArn: settings.roleArn,
				roleSessionName: ROLE_SESSION_NAME,
				durationSeconds: settings.durationSeconds,
				clientConfig: { region: settings.region },
			})();
		} catch (error) {
			// Review N5: make a failed role session visible (the call still fails
			// closed). Error name and message only, never a token or credentials.
			console.error(
				"[storage] vercel-oidc: role session request failed:",
				error instanceof Error
					? `${error.name}: ${error.message}`
					: "unknown error",
			);
			throw error;
		}
	};
	const provider = createRefreshAheadProvider(source, settings.headroomSeconds);
	_oidcProvider = { signature, provider };
	return provider;
};

export const describeVercelOidcSettings = (settings: VercelOidcSettings) =>
	[
		"vercel-oidc",
		settings.roleArn,
		settings.region,
		settings.durationSeconds,
		settings.headroomSeconds,
	].join("|");

/** Test seam: forget the shared OIDC provider. */
export const resetStorageCredentialsForTests = (): void => {
	_oidcProvider = undefined;
};
