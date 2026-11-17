import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	buildPresignUploadClientConfig,
	buildS3ClientConfig,
	createPresignedGetUrl,
	createPresignedUpload,
	resetStorageClientForTests,
} from "./client";
import {
	createRefreshAheadProvider,
	DEFAULT_ROLE_SESSION_SECONDS,
	resolveSigningHeadroomSeconds,
	resolveStorageCredentialSource,
	resolveVercelOidcSettings,
} from "./credentials";

// BORD-1109: Vercel OIDC role session for aws_s3 on Vercel. The Vercel
// package is mocked: no token, no STS call. Dummy, non-functional values.
const { awsCredentialsProvider, assumeRole } = vi.hoisted(() => ({
	awsCredentialsProvider: vi.fn(),
	assumeRole: vi.fn(),
}));
vi.mock("@vercel/oidc-aws-credentials-provider", () => ({
	awsCredentialsProvider,
}));

const ROLE_ARN = "arn:aws:iam::123456789012:role/sb12-vercel-media";
const BUCKET = "sb12-media-test-eu-south-1";
const WS = "3f1c2b8e-1d2a-4c5b-9e7f-0a1b2c3d4e5f";
const AWS_S3 = { STORAGE_DRIVER: "aws_s3", STORAGE_REGION: "eu-south-1" };
const KEYS = {
	STORAGE_ACCESS_KEY: "test-access-key-id",
	STORAGE_SECRET_KEY: "test-secret-value",
};
const ON_VERCEL = { VERCEL: "1" };
const OFF_VERCEL = {};

const sessionCredentials = (
	expiresInSeconds = DEFAULT_ROLE_SESSION_SECONDS,
) => ({
	accessKeyId: "test-oidc-access-key",
	secretAccessKey: "test-oidc-secret-value",
	sessionToken: "test-oidc-session-token",
	expiration: new Date(Date.now() + expiresInSeconds * 1000),
});

const stubVercelAwsS3 = () => {
	vi.stubEnv("VERCEL", "1");
	vi.stubEnv("STORAGE_DRIVER", "aws_s3");
	vi.stubEnv("STORAGE_REGION", "eu-south-1");
	vi.stubEnv("STORAGE_BUCKET", BUCKET);
	vi.stubEnv("STORAGE_AWS_ROLE_ARN", ROLE_ARN);
	vi.stubEnv("STORAGE_AWS_ROLE_SESSION_SECONDS", "");
	vi.stubEnv("STORAGE_ACCESS_KEY", "");
	vi.stubEnv("STORAGE_SECRET_KEY", "");
	vi.stubEnv("STORAGE_ENDPOINT", "");
	vi.stubEnv("STORAGE_PUBLIC_URL", "");
	vi.stubEnv("STORAGE_FORCE_PATH_STYLE", "");
	vi.stubEnv("STORAGE_MEDIA_URL_TTL_SECONDS", "");
	vi.stubEnv("STORAGE_PROVIDER_URL_TTL_SECONDS", "");
};

beforeEach(() => {
	resetStorageClientForTests();
	assumeRole.mockImplementation(async () => sessionCredentials());
	awsCredentialsProvider.mockImplementation(() => assumeRole);
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.clearAllMocks();
	resetStorageClientForTests();
});

describe("credential precedence: role ARN (OIDC) > static keys > default chain", () => {
	it("picks the OIDC role on Vercel for aws_s3, even when static keys are set", () => {
		const env = { ...AWS_S3, ...KEYS, STORAGE_AWS_ROLE_ARN: ROLE_ARN } as never;
		expect(resolveStorageCredentialSource(env, ON_VERCEL)).toBe("vercel-oidc");
	});

	it("ignores the role ARN outside Vercel and for other drivers", () => {
		const role = { STORAGE_AWS_ROLE_ARN: ROLE_ARN };
		expect(
			resolveStorageCredentialSource(
				{ ...AWS_S3, ...role } as never,
				OFF_VERCEL,
			),
		).toBe("default-chain");
		expect(
			resolveStorageCredentialSource(
				{ ...AWS_S3, ...KEYS, ...role } as never,
				OFF_VERCEL,
			),
		).toBe("static-keys");
		expect(
			resolveStorageCredentialSource(
				{ STORAGE_DRIVER: "s3_compatible", ...KEYS, ...role } as never,
				ON_VERCEL,
			),
		).toBe("static-keys");
		expect(
			resolveStorageCredentialSource(
				{ ...AWS_S3, VERCEL: "0", ...role } as never,
				{
					VERCEL: "0",
				},
			),
		).toBe("default-chain");
	});

	it("worker path (no role ARN) is unchanged: no credentials, default chain, no Vercel import", () => {
		for (const runtime of [OFF_VERCEL, ON_VERCEL]) {
			const config = buildS3ClientConfig(AWS_S3 as never, runtime);
			expect(config.credentials).toBeUndefined();
			expect(config.endpoint).toBeUndefined();
			expect(config.forcePathStyle).toBe(false);
			expect(config.region).toBe("eu-south-1");
		}
		// A leaked role ARN on the worker (not Vercel) still uses the task role.
		expect(
			buildS3ClientConfig(
				{ ...AWS_S3, STORAGE_AWS_ROLE_ARN: ROLE_ARN } as never,
				OFF_VERCEL,
			).credentials,
		).toBeUndefined();
		expect(awsCredentialsProvider).not.toHaveBeenCalled();
	});

	it("both clients (default and presign-upload) share one OIDC provider", () => {
		const env = { ...AWS_S3, ...KEYS, STORAGE_AWS_ROLE_ARN: ROLE_ARN } as never;
		const main = buildS3ClientConfig(env, ON_VERCEL);
		const presign = buildPresignUploadClientConfig(env, ON_VERCEL);
		expect(typeof main.credentials).toBe("function");
		expect(presign.credentials).toBe(main.credentials);
		expect(presign.requestChecksumCalculation).toBe("WHEN_REQUIRED");
	});
});

describe("OIDC settings", () => {
	it("defaults to a 7200 s session for the 3600 s provider TTL", () => {
		const settings = resolveVercelOidcSettings(
			{ ...AWS_S3, STORAGE_AWS_ROLE_ARN: ROLE_ARN } as never,
			"eu-south-1",
		);
		expect(settings).toEqual({
			roleArn: ROLE_ARN,
			region: "eu-south-1",
			durationSeconds: 7200,
			headroomSeconds: 3900,
		});
	});

	it("headroom follows the longest presign TTL", () => {
		expect(
			resolveSigningHeadroomSeconds({
				STORAGE_PROVIDER_URL_TTL_SECONDS: "900",
				STORAGE_MEDIA_URL_TTL_SECONDS: "1200",
			}),
		).toBe(1500);
	});

	it("rejects a malformed role ARN, a bad session length and a session shorter than TTL + 900 s", () => {
		const base = { ...AWS_S3, STORAGE_AWS_ROLE_ARN: ROLE_ARN };
		expect(() =>
			resolveVercelOidcSettings(
				{ ...base, STORAGE_AWS_ROLE_ARN: "sb12-vercel-media" } as never,
				"eu-south-1",
			),
		).toThrow(/STORAGE_AWS_ROLE_ARN must be an IAM role ARN/);
		expect(() =>
			resolveVercelOidcSettings(
				{ ...base, STORAGE_AWS_ROLE_SESSION_SECONDS: "2h" } as never,
				"eu-south-1",
			),
		).toThrow(/whole number of seconds/);
		expect(() =>
			resolveVercelOidcSettings(
				{ ...base, STORAGE_AWS_ROLE_SESSION_SECONDS: "3600" } as never,
				"eu-south-1",
			),
		).toThrow(
			/must be at least 4500: the longest presign TTL \(3600 s\) plus 900 s/,
		);
		expect(
			resolveVercelOidcSettings(
				{ ...base, STORAGE_AWS_ROLE_SESSION_SECONDS: "4500" } as never,
				"eu-south-1",
			).durationSeconds,
		).toBe(4500);
	});
});

describe("refresh-ahead provider", () => {
	it("advertises expiry minus headroom and refreshes while the session still covers a full TTL", async () => {
		let now = 1_000_000;
		const source = vi.fn(async () => ({
			accessKeyId: `session-${source.mock.calls.length}`,
			secretAccessKey: "test-secret-value",
			expiration: new Date(now + 7200 * 1000),
		}));
		const provider = createRefreshAheadProvider(source, 3900, () => now);

		const first = await provider();
		expect(first.accessKeyId).toBe("session-1");
		// The SDK sees an expiry 3900 s early, so it swaps 5 min before that.
		expect(first.expiration?.getTime()).toBe(now + (7200 - 3900) * 1000);

		now += 2999 * 1000; // real remaining 4201 s > 3900 + 300: reuse
		expect((await provider()).accessKeyId).toBe("session-1");
		expect(source).toHaveBeenCalledTimes(1);

		now += 2 * 1000; // real remaining 4199 s: refresh before the TTL is at risk
		expect((await provider()).accessKeyId).toBe("session-2");
		expect(source).toHaveBeenCalledTimes(2);
	});

	it("shares one STS call between concurrent callers", async () => {
		const source = vi.fn(async () => sessionCredentials());
		const provider = createRefreshAheadProvider(source, 3900);
		const results = await Promise.all([provider(), provider(), provider()]);
		expect(source).toHaveBeenCalledTimes(1);
		expect(new Set(results.map((c) => c.accessKeyId))).toEqual(
			new Set(["test-oidc-access-key"]),
		);
	});

	it("refuses a session too short to cover the TTL instead of signing short-lived URLs", async () => {
		const provider = createRefreshAheadProvider(
			async () => sessionCredentials(3600),
			3900,
		);
		await expect(provider()).rejects.toThrow(
			/expires too soon to sign URLs valid for 3900 s/,
		);
	});

	it("passes credentials without an expiry through unchanged", async () => {
		const static_ = { accessKeyId: "a", secretAccessKey: "b" };
		const provider = createRefreshAheadProvider(async () => static_, 3900);
		expect(await provider()).toBe(static_);
	});
});

describe("presigning with the Vercel OIDC session", () => {
	it("signs GET (default client) and PUT (presign client) with one role session", async () => {
		stubVercelAwsS3();
		const get = new URL(
			await createPresignedGetUrl("message-media", `${WS}/2026-11-17/a.jpg`, {
				expiresInSeconds: 3600,
			}),
		);
		const put = new URL(
			(
				await createPresignedUpload({
					bucket: "workspace-attachments",
					key: `attachments/${WS}/c/x.pdf`,
					contentType: "application/pdf",
					contentLength: 5000,
					maxBytes: 10_000,
				})
			).url,
		);
		for (const url of [get, put]) {
			expect(url.host).toBe(`${BUCKET}.s3.eu-south-1.amazonaws.com`);
			expect(url.searchParams.get("X-Amz-Credential")).toMatch(
				/^test-oidc-access-key\/\d{8}\/eu-south-1\/s3\/aws4_request$/,
			);
			expect(url.searchParams.get("X-Amz-Security-Token")).toBe(
				"test-oidc-session-token",
			);
		}
		expect(get.searchParams.get("X-Amz-Expires")).toBe("3600");
		expect(awsCredentialsProvider).toHaveBeenCalledTimes(1);
		expect(awsCredentialsProvider).toHaveBeenCalledWith({
			roleArn: ROLE_ARN,
			roleSessionName: "sb12-vercel-storage",
			durationSeconds: 7200,
			clientConfig: { region: "eu-south-1" },
		});
		expect(assumeRole).toHaveBeenCalledTimes(1);
	});

	it("a bad session setting fails the storage call loudly", async () => {
		stubVercelAwsS3();
		vi.stubEnv("STORAGE_AWS_ROLE_SESSION_SECONDS", "3600");
		await expect(
			createPresignedGetUrl("message-media", `${WS}/2026-11-17/a.jpg`, {
				expiresInSeconds: 600,
			}),
		).rejects.toThrow(
			/STORAGE_AWS_ROLE_SESSION_SECONDS \(3600\) must be at least 4500/,
		);
		expect(assumeRole).not.toHaveBeenCalled();
	});
});
