import { RealtimeConfigError, type RealtimeServerEnv } from "./env";

/**
 * AWS credentials for the realtime publisher (BORD-1111), modelled on
 * packages/storage/src/credentials.ts:
 *
 * 1. `vercel-oidc`: on Vercel (VERCEL=1) with REALTIME_AWS_ROLE_ARN, the
 *    function's OIDC token is exchanged for a role session
 *    (sts:AssumeRoleWithWebIdentity) by `@vercel/oidc-aws-credentials-provider`,
 *    with STS in the realtime region (not the function region Vercel puts in
 *    AWS_REGION). No static keys.
 * 2. `default-chain`: everywhere else, the SDK default provider chain. On the
 *    ECS worker that is the task role.
 *
 * A role ARN outside Vercel is ignored, so a leaked REALTIME_AWS_ROLE_ARN can
 * never move the worker off its task role. Both packages are imported lazily
 * on the first signature: with REALTIME_BACKEND unset nothing here runs.
 */
export type AwsCredentials = {
	readonly accessKeyId: string;
	readonly secretAccessKey: string;
	readonly sessionToken?: string;
	readonly expiration?: Date;
};

export type AwsCredentialProvider = () => Promise<AwsCredentials>;

export type RealtimeCredentialSource = "vercel-oidc" | "default-chain";

export const REALTIME_ROLE_SESSION_NAME = "sb12-vercel-realtime";
/** STS DurationSeconds; the role's max_session_duration must allow it. */
export const REALTIME_ROLE_SESSION_SECONDS = 3600;
/** Fetch a new session this long before the current one expires. */
export const CREDENTIAL_REFRESH_AHEAD_MS = 5 * 60 * 1000;

const ROLE_ARN_PATTERN =
	/^arn:aws[a-z-]*:iam::\d{12}:role\/[\w+=,.@/-]{1,512}$/;

type CredentialConfig = Pick<
	RealtimeServerEnv,
	"onVercel" | "roleArn" | "region"
>;

export const resolveRealtimeCredentialSource = (
	config: Pick<RealtimeServerEnv, "onVercel" | "roleArn">,
): RealtimeCredentialSource =>
	config.onVercel && config.roleArn ? "vercel-oidc" : "default-chain";

/**
 * Process-wide memo around a credential source: reuses a session until
 * `refreshAheadMs` before its expiry, and concurrent callers share one fetch.
 * A failed fetch is not cached (the next call retries).
 */
export const createRefreshAheadMemo = (
	source: AwsCredentialProvider,
	options: { refreshAheadMs?: number; now?: () => number } = {},
): AwsCredentialProvider => {
	const refreshAheadMs = options.refreshAheadMs ?? CREDENTIAL_REFRESH_AHEAD_MS;
	const now = options.now ?? Date.now;
	let cached: AwsCredentials | undefined;
	let pending: Promise<AwsCredentials> | undefined;
	const usable = (credentials: AwsCredentials | undefined) =>
		credentials !== undefined &&
		(credentials.expiration === undefined ||
			credentials.expiration.getTime() - now() > refreshAheadMs);
	return async () => {
		if (cached && usable(cached)) return cached;
		pending ??= source()
			.then((credentials) => {
				cached = credentials;
				return credentials;
			})
			.finally(() => {
				pending = undefined;
			});
		return pending;
	};
};

const describeError = (error: unknown): string =>
	error instanceof Error ? `${error.name}: ${error.message}` : "unknown error";

const vercelOidcSource =
	(roleArn: string, region: string): AwsCredentialProvider =>
	async () => {
		try {
			const { awsCredentialsProvider } = await import(
				"@vercel/oidc-aws-credentials-provider"
			);
			return await awsCredentialsProvider({
				roleArn,
				roleSessionName: REALTIME_ROLE_SESSION_NAME,
				durationSeconds: REALTIME_ROLE_SESSION_SECONDS,
				clientConfig: { region },
			})();
		} catch (error) {
			// Visible but fail-closed; error name and message only, never a token.
			console.error(
				"[realtime] vercel-oidc: role session request failed:",
				describeError(error),
			);
			throw error;
		}
	};

const defaultChainSource = (): AwsCredentialProvider => {
	let chain: AwsCredentialProvider | undefined;
	return async () => {
		if (!chain) {
			const { defaultProvider } = await import(
				"@aws-sdk/credential-provider-node"
			);
			chain = defaultProvider();
		}
		return chain();
	};
};

let shared:
	| { readonly signature: string; readonly provider: AwsCredentialProvider }
	| undefined;

/**
 * One provider per settings for the whole process. Building it imports and
 * calls nothing; the first call resolves credentials.
 */
export const getRealtimeCredentialProvider = (
	config: CredentialConfig,
): AwsCredentialProvider => {
	const source = resolveRealtimeCredentialSource(config);
	const roleArn = source === "vercel-oidc" ? (config.roleArn ?? "") : "";
	if (source === "vercel-oidc" && !ROLE_ARN_PATTERN.test(roleArn)) {
		throw new RealtimeConfigError(
			"REALTIME_AWS_ROLE_ARN must be an IAM role ARN (arn:aws:iam::<account>:role/<name>).",
		);
	}
	const signature = [source, roleArn, config.region].join("|");
	if (shared?.signature === signature) return shared.provider;
	const provider = createRefreshAheadMemo(
		source === "vercel-oidc"
			? vercelOidcSource(roleArn, config.region)
			: defaultChainSource(),
	);
	shared = { signature, provider };
	return provider;
};

/** Test seam: forget the shared provider. */
export const resetRealtimeCredentialsForTests = (): void => {
	shared = undefined;
};
