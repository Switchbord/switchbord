import {
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	type Mock,
	vi,
} from "vitest";
import {
	getRealtimeRelayStats,
	publishRealtimeSignal,
	realtimeRelayIdle,
	resetRealtimeRelayForTests,
	runRealtimeRelaySweep,
	scheduleRealtimeFlush,
} from "./index";
import {
	createFakeRelayDb,
	HTTP_DOMAIN,
	installRequestContext,
	makeChange,
	ROLE_ARN,
	removeRequestContext,
	WS_A,
} from "./test-fakes";

// BORD-1111 / ADR §4.3: with REALTIME_BACKEND unset (production today) the
// server path must do no AWS work at all. Each AWS package is mocked with a
// factory that counts module loads, so "imported" is observable, not assumed.
const loads = vi.hoisted(() => ({ oidc: 0, chain: 0, signer: 0, sha256: 0 }));
const providers = vi.hoisted(() => ({
	awsCredentialsProvider: vi.fn(),
	defaultProvider: vi.fn(),
}));
vi.mock("@vercel/oidc-aws-credentials-provider", () => {
	loads.oidc += 1;
	return { awsCredentialsProvider: providers.awsCredentialsProvider };
});
vi.mock("@aws-sdk/credential-provider-node", () => {
	loads.chain += 1;
	return { defaultProvider: providers.defaultProvider };
});
vi.mock("@smithy/signature-v4", async (importOriginal) => {
	loads.signer += 1;
	return importOriginal();
});
vi.mock("@aws-crypto/sha256-js", async (importOriginal) => {
	loads.sha256 += 1;
	return importOriginal();
});

const NONE = { oidc: 0, chain: 0, signer: 0, sha256: 0 };
let fetchSpy: Mock<(url: string, init: RequestInit) => Promise<Response>>;
let waitUntil: Mock<(promise: Promise<unknown>) => void>;

beforeEach(() => {
	resetRealtimeRelayForTests();
	fetchSpy = vi.fn(
		async (_url: string, _init: RequestInit): Promise<Response> => {
			throw new Error("fetch must not be called");
		},
	);
	vi.stubGlobal("fetch", fetchSpy);
	waitUntil = vi.fn<(promise: Promise<unknown>) => void>();
	installRequestContext(waitUntil);
	vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
	resetRealtimeRelayForTests();
	removeRequestContext();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

describe("flag off (REALTIME_BACKEND unset/supabase): zero AWS work, zero DB calls", () => {
	const fullConfig = {
		REALTIME_APPSYNC_HTTP_DOMAIN: HTTP_DOMAIN,
		REALTIME_AWS_ROLE_ARN: ROLE_ARN,
		VERCEL: "1",
	};
	const offValues = [
		undefined,
		"",
		"supabase",
		" SUPABASE ",
		"off",
		"true",
		"appsync-v2",
	];

	for (const value of offValues) {
		it(`REALTIME_BACKEND=${JSON.stringify(value)}: no import, no client, no credentials, no getDb()`, async () => {
			const env =
				value === undefined
					? { ...fullConfig }
					: { ...fullConfig, REALTIME_BACKEND: value };
			const getDb = vi.fn(() => {
				throw new Error("getDb must not be called");
			});
			const rpc = vi.fn();
			expect(scheduleRealtimeFlush(WS_A, getDb, env)).toBeUndefined();
			expect(
				publishRealtimeSignal(
					WS_A,
					"connector_draft_run_started",
					{},
					getDb,
					env,
				),
			).toBeUndefined();
			await expect(
				runRealtimeRelaySweep({ db: { rpc }, env }),
			).resolves.toMatchObject({
				ok: true,
				pending: 0,
			});
			await realtimeRelayIdle();
			expect(getDb).not.toHaveBeenCalled();
			expect(rpc).not.toHaveBeenCalled();
			expect(fetchSpy).not.toHaveBeenCalled();
			expect(waitUntil).not.toHaveBeenCalled();
			expect(providers.awsCredentialsProvider).not.toHaveBeenCalled();
			expect(providers.defaultProvider).not.toHaveBeenCalled();
			expect(loads).toEqual(NONE);
			expect(getRealtimeRelayStats()).toMatchObject({
				scheduled: 0,
				flushes: 0,
				signals: 0,
				errors: 0,
			});
		});
	}

	it("the default env is process.env (production: REALTIME_BACKEND unset)", async () => {
		vi.stubEnv("REALTIME_BACKEND", undefined);
		vi.stubEnv("REALTIME_APPSYNC_HTTP_DOMAIN", HTTP_DOMAIN);
		const getDb = vi.fn();
		scheduleRealtimeFlush(WS_A, getDb);
		publishRealtimeSignal(WS_A, "connector_draft_run_completed", {}, getDb);
		await realtimeRelayIdle();
		expect(getDb).not.toHaveBeenCalled();
		expect(loads).toEqual(NONE);
	});
});

describe("control: REALTIME_BACKEND=appsync takes the lazy path (the spies above can see loads)", () => {
	it("off Vercel: default chain + SigV4 load on the first flush; one signed POST; role ARN ignored", async () => {
		providers.defaultProvider.mockReturnValue(async () => ({
			accessKeyId: "test-id-0001",
			secretAccessKey: "test-value-0001",
			sessionToken: "test-session-0001",
			expiration: new Date(Date.now() + 3_600_000),
		}));
		fetchSpy.mockImplementation(
			async () =>
				new Response(
					JSON.stringify({
						successful: [{ identifier: "x", index: 0 }],
						failed: [],
					}),
					{ status: 200 },
				),
		);
		const fake = createFakeRelayDb({ [WS_A]: { changes: [makeChange(1)] } });
		scheduleRealtimeFlush(WS_A, () => fake.db, {
			REALTIME_BACKEND: "appsync",
			REALTIME_APPSYNC_HTTP_DOMAIN: HTTP_DOMAIN,
			REALTIME_AWS_ROLE_ARN: ROLE_ARN,
		});
		expect(waitUntil).toHaveBeenCalledTimes(1);
		await realtimeRelayIdle();
		expect(loads).toEqual({ oidc: 0, chain: 1, signer: 1, sha256: 1 });
		expect(providers.awsCredentialsProvider).not.toHaveBeenCalled();
		expect(fetchSpy).toHaveBeenCalledTimes(1);
		const [url, init] = fetchSpy.mock.calls[0];
		expect(url).toBe(`https://${HTTP_DOMAIN}/event`);
		expect((init.headers as Record<string, string>).authorization).toMatch(
			/^AWS4-HMAC-SHA256 Credential=test-id-0001\/\d{8}\/eu-south-1\/appsync\/aws4_request, SignedHeaders=/,
		);
		expect(fake.state(WS_A).publishedSeq).toBe(1);
	});
});
