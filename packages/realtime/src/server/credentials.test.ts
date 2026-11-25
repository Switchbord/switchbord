import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	createRefreshAheadMemo,
	getRealtimeCredentialProvider,
	REALTIME_ROLE_SESSION_NAME,
	resetRealtimeCredentialsForTests,
	resolveRealtimeCredentialSource,
} from "./credentials";
import { RealtimeConfigError, readRealtimeServerEnv } from "./env";
import { ROLE_ARN } from "./test-fakes";

// Both credential packages are mocked: no OIDC token, no STS, no IMDS/ECS
// endpoint. Dummy, non-functional values only.
const { awsCredentialsProvider, assumeRole, defaultProvider, taskRole } =
	vi.hoisted(() => ({
		awsCredentialsProvider: vi.fn(),
		assumeRole: vi.fn(),
		defaultProvider: vi.fn(),
		taskRole: vi.fn(),
	}));
vi.mock("@vercel/oidc-aws-credentials-provider", () => ({
	awsCredentialsProvider,
}));
vi.mock("@aws-sdk/credential-provider-node", () => ({ defaultProvider }));

const session = (accessKeyId: string, ttlMs = 3_600_000) => ({
	accessKeyId,
	secretAccessKey: "test-value-0001",
	sessionToken: "test-session-0001",
	expiration: new Date(Date.now() + ttlMs),
});

beforeEach(() => {
	resetRealtimeCredentialsForTests();
	assumeRole.mockImplementation(async () => session("test-oidc-id"));
	awsCredentialsProvider.mockImplementation(() => assumeRole);
	taskRole.mockImplementation(async () => session("test-task-role-id"));
	defaultProvider.mockImplementation(() => taskRole);
});

afterEach(() => {
	vi.clearAllMocks();
	vi.restoreAllMocks();
	resetRealtimeCredentialsForTests();
});

describe("credential source: Vercel OIDC role on Vercel, else the default chain", () => {
	it("VERCEL=1 + REALTIME_AWS_ROLE_ARN: OIDC role session with STS in eu-south-1", async () => {
		const env = readRealtimeServerEnv({
			VERCEL: "1",
			REALTIME_AWS_ROLE_ARN: ROLE_ARN,
		});
		expect(resolveRealtimeCredentialSource(env)).toBe("vercel-oidc");
		const provider = getRealtimeCredentialProvider(env);
		// Lazy: building the provider imports and calls nothing.
		expect(awsCredentialsProvider).not.toHaveBeenCalled();
		const credentials = await provider();
		expect(credentials.accessKeyId).toBe("test-oidc-id");
		expect(awsCredentialsProvider).toHaveBeenCalledTimes(1);
		expect(awsCredentialsProvider).toHaveBeenCalledWith({
			roleArn: ROLE_ARN,
			roleSessionName: "sb12-vercel-realtime",
			durationSeconds: 3600,
			clientConfig: { region: "eu-south-1" },
		});
		expect(REALTIME_ROLE_SESSION_NAME).toBe("sb12-vercel-realtime");
		expect(defaultProvider).not.toHaveBeenCalled();
	});

	it("off Vercel the role ARN is ignored: default chain (ECS task role)", async () => {
		for (const runtime of [{}, { VERCEL: "0" }, { VERCEL: "true" }]) {
			resetRealtimeCredentialsForTests();
			const env = readRealtimeServerEnv({
				...runtime,
				REALTIME_AWS_ROLE_ARN: ROLE_ARN,
			});
			expect(resolveRealtimeCredentialSource(env)).toBe("default-chain");
			expect((await getRealtimeCredentialProvider(env)()).accessKeyId).toBe(
				"test-task-role-id",
			);
		}
		expect(awsCredentialsProvider).not.toHaveBeenCalled();
		expect(defaultProvider).toHaveBeenCalledWith();
	});

	it("VERCEL=1 without a role ARN uses the default chain", async () => {
		const env = readRealtimeServerEnv({ VERCEL: "1" });
		expect(resolveRealtimeCredentialSource(env)).toBe("default-chain");
		await getRealtimeCredentialProvider(env)();
		expect(awsCredentialsProvider).not.toHaveBeenCalled();
		expect(taskRole).toHaveBeenCalledTimes(1);
	});

	it("a malformed role ARN on Vercel is a configuration error, before any import", () => {
		const env = readRealtimeServerEnv({
			VERCEL: "1",
			REALTIME_AWS_ROLE_ARN: "sb12-vercel-realtime",
		});
		expect(() => getRealtimeCredentialProvider(env)).toThrow(
			RealtimeConfigError,
		);
		expect(awsCredentialsProvider).not.toHaveBeenCalled();
		expect(defaultProvider).not.toHaveBeenCalled();
	});
});

describe("process-wide refresh-ahead memo", () => {
	it("one provider per settings; concurrent callers share one STS call", async () => {
		const env = readRealtimeServerEnv({
			VERCEL: "1",
			REALTIME_AWS_ROLE_ARN: ROLE_ARN,
		});
		const provider = getRealtimeCredentialProvider(env);
		expect(getRealtimeCredentialProvider(env)).toBe(provider);
		const results = await Promise.all([provider(), provider(), provider()]);
		expect(assumeRole).toHaveBeenCalledTimes(1);
		expect(new Set(results.map((c) => c.accessKeyId))).toEqual(
			new Set(["test-oidc-id"]),
		);
		await provider();
		expect(assumeRole).toHaveBeenCalledTimes(1);
	});

	it("refreshes 5 minutes before expiry", async () => {
		let now = 1_000_000;
		const source = vi.fn(async () => ({
			accessKeyId: `session-${source.mock.calls.length}`,
			secretAccessKey: "test-value-0001",
			expiration: new Date(now + 3_600_000),
		}));
		const provider = createRefreshAheadMemo(source, { now: () => now });
		expect((await provider()).accessKeyId).toBe("session-1");
		now += 3_600_000 - 300_001; // 300.001 s left: still reused
		expect((await provider()).accessKeyId).toBe("session-1");
		now += 2; // 299.999 s left: refresh
		expect((await provider()).accessKeyId).toBe("session-2");
		expect(source).toHaveBeenCalledTimes(2);
	});

	it("credentials without an expiry are reused as they are", async () => {
		const fixed = { accessKeyId: "a", secretAccessKey: "b" };
		const source = vi.fn(async () => fixed);
		const provider = createRefreshAheadMemo(source);
		expect(await provider()).toBe(fixed);
		expect(await provider()).toBe(fixed);
		expect(source).toHaveBeenCalledTimes(1);
	});

	it("an STS failure is logged as name + message only, fails closed and does not stick", async () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		assumeRole.mockRejectedValueOnce(
			Object.assign(new Error("Not authorized to perform sts:AssumeRole"), {
				name: "AccessDenied",
			}),
		);
		const provider = getRealtimeCredentialProvider(
			readRealtimeServerEnv({ VERCEL: "1", REALTIME_AWS_ROLE_ARN: ROLE_ARN }),
		);
		await expect(provider()).rejects.toThrow(/Not authorized/);
		expect(log).toHaveBeenCalledTimes(1);
		expect(log).toHaveBeenCalledWith(
			"[realtime] vercel-oidc: role session request failed:",
			"AccessDenied: Not authorized to perform sts:AssumeRole",
		);
		expect((await provider()).accessKeyId).toBe("test-oidc-id");
	});
});
