import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Arcjet clients must be built once per process, not per guarded request:
 * each `arcjet()` call without a shared `client` opens its own HTTP/2
 * session to Arcjet and gets its own (empty) deny cache. These tests mock
 * `@arcjet/next` and count how many instances and remote clients are built.
 */

type FakeRule = { readonly type: string; readonly options: unknown };
type FakeArcjetOptions = {
	key: string;
	client?: unknown;
	characteristics?: string[];
	rules: FakeRule[][];
};
type FakeDecision = {
	id: string;
	isDenied: () => boolean;
	reason: {
		isBot: () => boolean;
		isRateLimit: () => boolean;
	};
	results: unknown[];
};

const fakes = vi.hoisted(() => {
	const state = {
		key: "ajkey_synthetic_test" as string | undefined,
		deny: undefined as "bot" | "rate_limit" | "other" | undefined,
	};

	const decide = (): FakeDecision => ({
		id: "ajd_synthetic",
		isDenied: () => state.deny !== undefined,
		reason: {
			isBot: () => state.deny === "bot",
			isRateLimit: () => state.deny === "rate_limit",
		},
		results: [],
	});

	const makeInstance = (rules: FakeRule[]) => {
		const instance = {
			rules,
			protect: vi.fn(async (_request: unknown, _props?: unknown) => decide()),
			withRule: vi.fn((rule: FakeRule[]): unknown =>
				makeInstance([...rules, ...rule]),
			),
		};
		return instance;
	};

	const rule =
		(type: string) =>
		(options: unknown): FakeRule[] => [{ type, options }];

	return {
		state,
		arcjet: vi.fn((options: FakeArcjetOptions) =>
			makeInstance(options.rules.flat(1)),
		),
		createRemoteClient: vi.fn(() => ({ fakeRemoteClient: true })),
		rule,
	};
});

vi.mock("@arcjet/next", () => ({
	default: fakes.arcjet,
	createRemoteClient: fakes.createRemoteClient,
	detectBot: fakes.rule("BOT"),
	fixedWindow: fakes.rule("FIXED_WINDOW"),
	request: vi.fn(async () => ({ headers: new Headers(), cookies: {} })),
	sensitiveInfo: fakes.rule("SENSITIVE_INFO"),
	shield: fakes.rule("SHIELD"),
	slidingWindow: fakes.rule("SLIDING_WINDOW"),
	tokenBucket: fakes.rule("TOKEN_BUCKET"),
	validateEmail: fakes.rule("EMAIL"),
}));

vi.mock("./keys", () => ({
	keys: () => ({ ARCJET_KEY: fakes.state.key }),
}));

vi.mock("@repo/observability/log", () => ({
	createLogger: () => ({
		debug: vi.fn(),
		error: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
	}),
}));

type FakeInstance = ReturnType<typeof fakes.arcjet>;

/** Fresh module state (memoized instances live at module scope). */
const loadSecurity = async () => {
	vi.resetModules();
	return import("./index");
};

const syntheticRequest = () =>
	new Request("https://api.example.test/api/v1/messages", {
		headers: { "x-forwarded-for": "203.0.113.10" },
	});

const instance = (index: number): FakeInstance => {
	const result = fakes.arcjet.mock.results[index];
	if (!result || result.type !== "return") {
		throw new Error(`arcjet() call ${index} did not return`);
	}
	return result.value;
};

const optionsOf = (index: number) => fakes.arcjet.mock.calls[index]?.[0];

describe("@repo/security Arcjet client reuse", () => {
	beforeEach(() => {
		fakes.state.key = "ajkey_synthetic_test";
		fakes.state.deny = undefined;
		fakes.arcjet.mockClear();
		fakes.createRemoteClient.mockClear();
	});

	it("securePublicApi builds one instance across many requests", async () => {
		const { securePublicApi } = await loadSecurity();

		for (let i = 0; i < 5; i++) {
			await securePublicApi(syntheticRequest());
		}

		expect(fakes.arcjet).toHaveBeenCalledTimes(1);
		expect(fakes.createRemoteClient).toHaveBeenCalledTimes(1);
		expect(instance(0).protect).toHaveBeenCalledTimes(5);
		expect(optionsOf(0)).toEqual({
			key: "ajkey_synthetic_test",
			client: { fakeRemoteClient: true },
			characteristics: ["ip.src"],
			rules: [
				[{ type: "SHIELD", options: { mode: "LIVE" } }],
				[
					{
						type: "BOT",
						options: { mode: "LIVE", allow: ["CATEGORY:MONITOR"] },
					},
				],
				[
					{
						type: "SLIDING_WINDOW",
						options: { mode: "LIVE", interval: "60s", max: 60 },
					},
				],
			],
		});
	});

	it("secureWebhook builds one instance per rate-limit profile", async () => {
		const { secureWebhook } = await loadSecurity();

		for (let i = 0; i < 3; i++) {
			await secureWebhook(syntheticRequest(), { body: "{}" });
			await secureWebhook(syntheticRequest(), {
				body: "{}",
				profile: "tenant_signed",
			});
		}

		expect(fakes.arcjet).toHaveBeenCalledTimes(2);
		expect(fakes.createRemoteClient).toHaveBeenCalledTimes(1);

		const maxByCall = [0, 1].map((index) => {
			const fixed = instance(index).rules.find(
				(rule) => rule.type === "FIXED_WINDOW",
			);
			return (fixed?.options as { max: number }).max;
		});
		expect(maxByCall).toEqual([100, 6_000]);
		expect(instance(0).protect).toHaveBeenCalledTimes(3);
		expect(instance(1).protect).toHaveBeenCalledTimes(3);
		expect(instance(0).protect).toHaveBeenLastCalledWith(expect.any(Request), {
			sensitiveInfoValue: "{}",
		});
		expect(optionsOf(0)).toEqual({
			key: "ajkey_synthetic_test",
			client: { fakeRemoteClient: true },
			characteristics: ["ip.src"],
			rules: [
				[{ type: "SHIELD", options: { mode: "LIVE" } }],
				[
					{
						type: "FIXED_WINDOW",
						options: { mode: "LIVE", window: "60s", max: 100 },
					},
				],
				[
					{
						type: "SENSITIVE_INFO",
						options: {
							mode: "DRY_RUN",
							deny: [
								"PHONE_NUMBER",
								"EMAIL",
								"CREDIT_CARD_NUMBER",
								"IP_ADDRESS",
							],
						},
					},
				],
			],
		});
	});

	it("secureApiWithWorkspaceLimit builds one instance per requests-per-minute value", async () => {
		const { secureApiWithWorkspaceLimit } = await loadSecurity();

		for (let i = 0; i < 3; i++) {
			await secureApiWithWorkspaceLimit(syntheticRequest(), "ws_synthetic_a", {
				requestsPerMinute: 120,
			});
			await secureApiWithWorkspaceLimit(syntheticRequest(), "ws_synthetic_b", {
				requestsPerMinute: 20,
			});
			await secureApiWithWorkspaceLimit(syntheticRequest(), "ws_synthetic_c");
		}

		expect(fakes.arcjet).toHaveBeenCalledTimes(3);
		expect(fakes.createRemoteClient).toHaveBeenCalledTimes(1);
		expect([0, 1, 2].map((index) => instance(index).rules)).toEqual([
			[
				{
					type: "TOKEN_BUCKET",
					options: {
						mode: "LIVE",
						refillRate: 120,
						interval: 60,
						capacity: 240,
					},
				},
			],
			[
				{
					type: "TOKEN_BUCKET",
					options: { mode: "LIVE", refillRate: 20, interval: 60, capacity: 40 },
				},
			],
			[
				{
					type: "TOKEN_BUCKET",
					options: {
						mode: "LIVE",
						refillRate: 60,
						interval: 60,
						capacity: 120,
					},
				},
			],
		]);
		expect(optionsOf(0)?.characteristics).toEqual(["userId"]);
		expect(instance(0).protect).toHaveBeenCalledTimes(3);
		expect(instance(0).protect).toHaveBeenLastCalledWith(expect.any(Request), {
			userId: "ws_synthetic_a",
			requested: 1,
		});
	});

	it("bounds the per-rpm instances and evicts the oldest first", async () => {
		const { secureApiWithWorkspaceLimit } = await loadSecurity();

		for (let rpm = 1; rpm <= 40; rpm++) {
			await secureApiWithWorkspaceLimit(syntheticRequest(), "ws_synthetic", {
				requestsPerMinute: rpm,
			});
		}
		expect(fakes.arcjet).toHaveBeenCalledTimes(40);

		// The most recent value is still cached ...
		await secureApiWithWorkspaceLimit(syntheticRequest(), "ws_synthetic", {
			requestsPerMinute: 40,
		});
		expect(fakes.arcjet).toHaveBeenCalledTimes(40);

		// ... the oldest was evicted and is rebuilt, still on the shared client.
		await secureApiWithWorkspaceLimit(syntheticRequest(), "ws_synthetic", {
			requestsPerMinute: 1,
		});
		expect(fakes.arcjet).toHaveBeenCalledTimes(41);
		expect(fakes.createRemoteClient).toHaveBeenCalledTimes(1);
	});

	it("secure() keeps one base instance and adds the bot rule per call", async () => {
		const { secure } = await loadSecurity();

		await secure(["CATEGORY:SEARCH_ENGINE"], syntheticRequest());
		await secure(["CATEGORY:SEARCH_ENGINE"], syntheticRequest());
		await secure(["CATEGORY:MONITOR"], syntheticRequest());

		expect(fakes.arcjet).toHaveBeenCalledTimes(1);
		expect(fakes.createRemoteClient).toHaveBeenCalledTimes(1);
		expect(instance(0).rules).toEqual([
			{ type: "SHIELD", options: { mode: "LIVE" } },
		]);
		expect(instance(0).withRule).toHaveBeenCalledTimes(3);
		expect(instance(0).withRule).toHaveBeenLastCalledWith([
			{ type: "BOT", options: { mode: "LIVE", allow: ["CATEGORY:MONITOR"] } },
		]);
	});

	it("validateEmailDryRun builds one instance across many calls", async () => {
		const { validateEmailDryRun } = await loadSecurity();

		for (let i = 0; i < 4; i++) {
			await validateEmailDryRun(syntheticRequest(), "person@example.test");
		}

		expect(fakes.arcjet).toHaveBeenCalledTimes(1);
		expect(instance(0).protect).toHaveBeenCalledTimes(4);
		expect(instance(0).rules).toEqual([
			{
				type: "EMAIL",
				options: {
					mode: "DRY_RUN",
					deny: ["DISPOSABLE", "INVALID", "NO_MX_RECORDS"],
				},
			},
		]);
	});

	it("shares one remote client across every guard", async () => {
		const security = await loadSecurity();

		await security.secure([], syntheticRequest());
		await security.secureWebhook(syntheticRequest(), { body: "{}" });
		await security.securePublicApi(syntheticRequest());
		await security.secureApiWithWorkspaceLimit(
			syntheticRequest(),
			"ws_synthetic",
		);
		await security.validateEmailDryRun(
			syntheticRequest(),
			"person@example.test",
		);

		expect(fakes.arcjet).toHaveBeenCalledTimes(5);
		expect(fakes.createRemoteClient).toHaveBeenCalledTimes(1);
		const client = fakes.createRemoteClient.mock.results[0]?.value;
		for (const [options] of fakes.arcjet.mock.calls) {
			expect(options.client).toBe(client);
		}
	});

	it("builds nothing when ARCJET_KEY is unset", async () => {
		fakes.state.key = undefined;
		const security = await loadSecurity();

		await security.secure([], syntheticRequest());
		await security.secureWebhook(syntheticRequest(), { body: "{}" });
		await security.securePublicApi(syntheticRequest());
		await security.secureApiWithWorkspaceLimit(
			syntheticRequest(),
			"ws_synthetic",
		);
		await security.validateEmailDryRun(
			syntheticRequest(),
			"person@example.test",
		);

		expect(fakes.arcjet).not.toHaveBeenCalled();
		expect(fakes.createRemoteClient).not.toHaveBeenCalled();
	});

	it("importing the module builds nothing until a guard runs", async () => {
		await loadSecurity();

		expect(fakes.arcjet).not.toHaveBeenCalled();
		expect(fakes.createRemoteClient).not.toHaveBeenCalled();
	});

	it("keeps the same deny errors on a reused instance", async () => {
		const security = await loadSecurity();

		fakes.state.deny = "rate_limit";
		await expect(security.securePublicApi(syntheticRequest())).rejects.toThrow(
			"API rate limit exceeded",
		);
		await expect(
			security.secureWebhook(syntheticRequest(), { body: "{}" }),
		).rejects.toThrow("Webhook rate limit exceeded");
		await expect(
			security.secureApiWithWorkspaceLimit(syntheticRequest(), "ws_synthetic"),
		).rejects.toThrow("Workspace API rate limit exceeded");

		fakes.state.deny = "bot";
		await expect(security.securePublicApi(syntheticRequest())).rejects.toThrow(
			"Bot access denied",
		);
		await expect(security.secure([], syntheticRequest())).rejects.toThrow(
			"No bots allowed",
		);

		fakes.state.deny = "other";
		await expect(security.securePublicApi(syntheticRequest())).rejects.toThrow(
			"API access denied",
		);
		await expect(
			security.secureWebhook(syntheticRequest(), { body: "{}" }),
		).rejects.toThrow("Webhook access denied");

		fakes.state.deny = undefined;
		await expect(
			security.securePublicApi(syntheticRequest()),
		).resolves.toBeUndefined();

		// One instance per guard, even across denials.
		expect(fakes.arcjet).toHaveBeenCalledTimes(4);
	});
});

describe("@repo/security Arcjet instance lifetime", () => {
	const TEN_MINUTES_MS = 10 * 60 * 1000;

	beforeEach(() => {
		fakes.state.key = "ajkey_synthetic_test";
		fakes.state.deny = undefined;
		fakes.arcjet.mockClear();
		fakes.createRemoteClient.mockClear();
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-11-28T00:00:00.000Z"));
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	/** Calls every guard once (secure, webhook, public API, rpm 120, email). */
	const callEveryGuard = async (
		security: Awaited<ReturnType<typeof loadSecurity>>,
	) => {
		await security.secure([], syntheticRequest());
		await security.secureWebhook(syntheticRequest(), { body: "{}" });
		await security.securePublicApi(syntheticRequest());
		await security.secureApiWithWorkspaceLimit(
			syntheticRequest(),
			"ws_synthetic",
			{ requestsPerMinute: 120 },
		);
		await security.validateEmailDryRun(
			syntheticRequest(),
			"person@example.test",
		);
	};

	it("rebuilds every instance after 10 minutes and keeps the remote client", async () => {
		const security = await loadSecurity();

		await callEveryGuard(security);
		expect(fakes.arcjet).toHaveBeenCalledTimes(5);
		const firstGeneration = fakes.arcjet.mock.results.map(
			(result) => result.value,
		);

		// Just under 10 minutes: every instance is reused.
		vi.advanceTimersByTime(TEN_MINUTES_MS - 1);
		await callEveryGuard(security);
		expect(fakes.arcjet).toHaveBeenCalledTimes(5);

		// At 10 minutes: every instance is built again, so the old deny caches
		// are dropped. The HTTP/2 session (remote client) is not rebuilt.
		vi.advanceTimersByTime(1);
		await callEveryGuard(security);
		expect(fakes.arcjet).toHaveBeenCalledTimes(10);
		expect(fakes.createRemoteClient).toHaveBeenCalledTimes(1);
		const secondGeneration = fakes.arcjet.mock.results
			.slice(5)
			.map((result) => result.value);
		for (const instance of secondGeneration) {
			expect(firstGeneration).not.toContain(instance);
		}
		const client = fakes.createRemoteClient.mock.results[0]?.value;
		for (const [options] of fakes.arcjet.mock.calls) {
			expect(options.client).toBe(client);
		}
		// The new instances keep the same rules.
		expect(fakes.arcjet.mock.calls.slice(5)).toEqual(
			fakes.arcjet.mock.calls.slice(0, 5),
		);

		// The new generation is then reused for another 10 minutes.
		vi.advanceTimersByTime(TEN_MINUTES_MS - 1);
		await callEveryGuard(security);
		expect(fakes.arcjet).toHaveBeenCalledTimes(10);
	});

	it("drops the per-rpm instances at the rebuild too", async () => {
		const security = await loadSecurity();

		for (const rpm of [20, 60, 120]) {
			await security.secureApiWithWorkspaceLimit(
				syntheticRequest(),
				"ws_synthetic",
				{ requestsPerMinute: rpm },
			);
		}
		expect(fakes.arcjet).toHaveBeenCalledTimes(3);

		vi.advanceTimersByTime(TEN_MINUTES_MS);
		await security.secureApiWithWorkspaceLimit(
			syntheticRequest(),
			"ws_synthetic",
			{ requestsPerMinute: 20 },
		);
		await security.secureApiWithWorkspaceLimit(
			syntheticRequest(),
			"ws_synthetic",
			{ requestsPerMinute: 20 },
		);
		// One rebuild for rpm 20; rpm 60 and 120 are built again only when used.
		expect(fakes.arcjet).toHaveBeenCalledTimes(4);
		expect(fakes.createRemoteClient).toHaveBeenCalledTimes(1);
	});
});
