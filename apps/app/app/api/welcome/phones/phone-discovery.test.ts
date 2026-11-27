// @vitest-environment node

import { once } from "node:events";
import { createServer } from "node:http";
import { resolveProviderApiVersion } from "@repo/whatsapp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { discoverWelcomePhones } from "./phone-discovery";
import { signedGraphRead } from "./signed-graph-read";

vi.mock("./signed-graph-read", async (importOriginal) => ({
	...(await importOriginal<typeof import("./signed-graph-read")>()),
	signedGraphRead: vi.fn(),
}));

const apiVersion = resolveProviderApiVersion({});
const wabaId = "2000000000000001";
const fastWabaId = "2000000000000002";
const doneId = "1000000000000001";
const pendingId = "1000000000000002";
const rejectedId = "1000000000000003";
const input = { accessToken: "synthetic", apiVersion, wabaId };
const hostedGraph = "https://graph.facebook.com";
const phoneList = (ids: string[]) => ({ data: ids.map((id) => ({ id })) });
const connected = (id: string) => ({
	id,
	status: "CONNECTED",
	platform_type: "CLOUD_API",
	is_on_biz_app: false,
});
const phonePath = (id: string) => `/${apiVersion}/${id}`;
const listPath = (id: string) => `${phonePath(id)}/phone_numbers`;

const deferred = <T = void>() => {
	let resolve!: (value: T | PromiseLike<T>) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
};

// Resolves headers immediately, but its body stays pending independently of abort.
const stalledBody = () => {
	const read = deferred();
	const body = deferred<unknown>();
	const response = new Response(null);
	vi.spyOn(response, "json").mockImplementation(() => {
		read.resolve();
		return body.promise;
	});
	return { response, read: read.promise, body };
};

const observe = <T>(promise: Promise<T>) => {
	const observeResult: { value?: T; error?: unknown } = {};
	const settled = promise.then(
		(value) => {
			observeResult.value = value;
		},
		(error: unknown) => {
			observeResult.error = error;
		},
	);
	return { observeResult, settled };
};

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	vi.useRealTimers();
});

describe.each([
	"signed",
	"bearer-only",
] as const)("%s optional status", (transport) => {
	// Replace only the two upstream transports. Record paths, never signed URLs.
	const discover = (statusResponse: Response) => {
		const paths: string[] = [];
		const upstream = (via: typeof transport, url: URL) => {
			paths.push(`${via} ${url.pathname}`);
			if (url.pathname === listPath(wabaId)) {
				return Response.json({
					data: [{ id: doneId, verified_name: "Listed" }],
				});
			}
			if (url.pathname === phonePath(doneId)) return statusResponse;
			throw new Error("unexpected discovery path");
		};
		vi.stubGlobal("fetch", async (url: string) =>
			upstream("bearer-only", new URL(url)),
		);
		vi.mocked(signedGraphRead).mockImplementation(async (url) =>
			upstream("signed", url),
		);
		const result = discoverWelcomePhones({
			...input,
			appSecret: transport === "signed" ? "synthetic-signer" : undefined,
		});
		const expectSingleReads = () =>
			expect(paths).toEqual([
				`${transport} ${listPath(wabaId)}`,
				`${transport} ${phonePath(doneId)}`,
			]);
		return { result, expectSingleReads };
	};

	it.each([
		["complete", 200, {}, true],
		["partial HTTP response", 206, {}, false],
		["other successful status", 201, {}, false],
		["upstream failure", 500, {}, false],
		["partial JSON", 200, { partial: true }, false],
		["incomplete JSON", 200, { complete: false }, false],
		["error marker", 200, { error: null }, false],
		["wrong ID", 200, { id: pendingId }, false],
	] as const)("preserves membership for %s", async (_, status, extra, known) => {
		const body = {
			...connected(doneId),
			code_verification_status: "VERIFIED",
			name_status: "APPROVED",
			...extra,
		};
		const { result, expectSingleReads } = discover(
			Response.json(body, { status }),
		);
		await expect(result).resolves.toEqual({
			wabaId,
			phones: [
				{
					id: doneId,
					verifiedName: "Listed",
					displayPhoneNumber: "",
					qualityRating: "UNKNOWN",
					status: known ? "CONNECTED" : null,
					platformType: known ? "CLOUD_API" : null,
					isOnBizApp: known ? false : null,
					codeVerificationStatus: known ? "VERIFIED" : null,
					nameStatus: known ? "APPROVED" : null,
				},
			],
		});
		expectSingleReads();
	});

	it("cancels an unread 206 body even when disposal stalls past the optional deadline", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const disposal = deferred();
		const cancel = vi.fn(async () => {
			await disposal.promise;
			throw new Error("late synthetic cancellation failure");
		});
		const response = new Response(new ReadableStream({ cancel }), {
			status: 206,
		});
		const { result, expectSingleReads } = discover(response);
		const { observeResult } = observe(result);
		try {
			await vi.advanceTimersByTimeAsync(2_000);
			expect(cancel).toHaveBeenCalledOnce();
			expect(observeResult.value).toMatchObject({
				phones: [{ id: doneId, status: null }],
			});
			expect(vi.getTimerCount()).toBe(0);
		} finally {
			disposal.resolve();
		}
		expectSingleReads();
	});
});

describe("discovery with a noncooperative body reader", () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		// AbortSignal.timeout uses a native timer that Vitest does not advance.
		// Make the old transport-only deadline observable on the same fake clock.
		vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
			const controller = new AbortController();
			setTimeout(() => controller.abort(), ms);
			return controller.signal;
		});
	});

	it("settles the required phase at ten seconds and never uses a late business response", async () => {
		vi.stubEnv("DEFAULT_CHANNEL_WABA_ID", undefined);
		const stalled = stalledBody();
		const fetchMock = vi.fn(
			async (_url: string, _init: RequestInit) => stalled.response,
		);
		vi.stubGlobal("fetch", fetchMock);
		const { observeResult, settled } = observe(
			discoverWelcomePhones({ ...input, wabaId: undefined }),
		);
		await stalled.read;
		const [url, init] = fetchMock.mock.calls[0];
		expect(new URL(url).pathname).toBe(`/${apiVersion}/me/businesses`);
		await vi.advanceTimersByTimeAsync(9_999);
		expect(observeResult).toEqual({});
		expect(init.signal?.aborted).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		expect(init.signal?.aborted).toBe(true);
		try {
			expect(observeResult.error).toMatchObject({
				code: "meta_phone_retry",
				diagnostics: { httpStatus: 200 },
			});
		} finally {
			stalled.body.resolve({ data: [{ id: "3000000000000001" }] });
			await settled;
		}
		await vi.advanceTimersByTimeAsync(0);
		expect(fetchMock).toHaveBeenCalledOnce();
		expect(vi.getTimerCount()).toBe(0);
	});

	it("settles the optional phase at two seconds with only completed metadata", async () => {
		const required = stalledBody();
		const late = stalledBody();
		const rejected = stalledBody();
		const fetchMock = vi.fn(async (url: string, _init: RequestInit) => {
			switch (new URL(url).pathname) {
				case listPath(wabaId):
					return required.response;
				case phonePath(doneId):
					return Response.json(connected(doneId));
				case phonePath(pendingId):
					return late.response;
				case phonePath(rejectedId):
					return rejected.response;
				default:
					throw new Error("unexpected fetch");
			}
		});
		vi.stubGlobal("fetch", fetchMock);
		const { observeResult, settled } = observe(discoverWelcomePhones(input));
		await required.read;
		// The optional phase must get its own budget even when the required
		// phase used most of its time.
		await vi.advanceTimersByTimeAsync(9_000);
		required.body.resolve(phoneList([doneId, pendingId, rejectedId]));
		await Promise.all([late.read, rejected.read]);
		const [, listInit] = fetchMock.mock.calls[0];
		const statusSignals = fetchMock.mock.calls
			.slice(1)
			.map(([, init]) => init.signal);
		await vi.advanceTimersByTimeAsync(1_999);
		expect(observeResult).toEqual({});
		expect(statusSignals.map((s) => s?.aborted)).toEqual([false, false, false]);
		await vi.advanceTimersByTimeAsync(1);
		expect(statusSignals.map((s) => s?.aborted)).toEqual([true, true, true]);
		const expectedPhones = [
			{
				id: doneId,
				status: "CONNECTED",
				platformType: "CLOUD_API",
				isOnBizApp: false,
			},
			{ id: pendingId, status: null, platformType: null, isOnBizApp: null },
			{ id: rejectedId, status: null, platformType: null, isOnBizApp: null },
		];
		try {
			expect(observeResult.value).toMatchObject({
				wabaId,
				phones: expectedPhones,
			});
		} finally {
			late.body.resolve(connected(pendingId));
			rejected.body.reject(new Error("late synthetic body failure"));
			await settled;
		}
		await vi.advanceTimersByTimeAsync(10_000);
		expect(observeResult.value).toMatchObject({
			wabaId,
			phones: expectedPhones,
		});
		expect(listInit.signal?.aborted).toBe(false);
		expect(fetchMock).toHaveBeenCalledTimes(4);
		expect(vi.getTimerCount()).toBe(0);
	});

	it.each([
		200, 403,
	])("clears deadline timers after early completion (HTTP %i)", async (status) => {
		const fetchMock = vi.fn(async (url: string, _init: RequestInit) =>
			new URL(url).pathname === listPath(wabaId)
				? Response.json(
						status === 200 ? phoneList([doneId]) : { error: { code: 200 } },
						{ status },
					)
				: Response.json(connected(doneId)),
		);
		vi.stubGlobal("fetch", fetchMock);
		const result = discoverWelcomePhones(input);
		if (status === 200)
			await expect(result).resolves.toMatchObject({
				phones: [{ status: "CONNECTED" }],
			});
		else
			await expect(result).rejects.toMatchObject({
				code: "meta_phone_access_denied",
			});
		expect(vi.getTimerCount()).toBe(0);
		await vi.advanceTimersByTimeAsync(10_000);
		for (const [, init] of fetchMock.mock.calls)
			expect(init.signal?.aborted).toBe(false);
	});
});

it("bounds both phases with native Fetch headers followed by a stalled loopback body", async () => {
	const requiredHeaders = deferred();
	const optionalHeaders = deferred();
	const signals = new Map<string, AbortSignal | null | undefined>();
	const requiredPath = listPath(wabaId);
	const optionalPath = phonePath(pendingId);
	const server = createServer((request, response) => {
		const path = request.url?.split("?")[0];
		if (path === requiredPath || path === optionalPath) {
			response.writeHead(200, { "Content-Type": "application/json" });
			response.write("{"); // Do not end the body; this socket stays open.
		} else if (path === listPath(fastWabaId) || path === phonePath(doneId)) {
			response.writeHead(200, { "Content-Type": "application/json" });
			response.end(
				JSON.stringify(
					path === phonePath(doneId)
						? connected(doneId)
						: phoneList([doneId, pendingId]),
				),
			);
		} else {
			response.writeHead(404).end();
		}
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	let watchdog: ReturnType<typeof setTimeout> | undefined;
	try {
		const addr = server.address();
		if (!addr || typeof addr === "string")
			throw new Error("expected loopback port");
		const nativeFetch = globalThis.fetch;
		vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
			const target = new URL(url);
			expect(target.origin).toBe(hostedGraph);
			signals.set(target.pathname, init.signal);
			const response = await nativeFetch(
				`http://127.0.0.1:${addr.port}${target.pathname}${target.search}`,
				{ signal: init.signal },
			);
			if (target.pathname === requiredPath) requiredHeaders.resolve();
			if (target.pathname === optionalPath) optionalHeaders.resolve();
			return response;
		});
		const started = performance.now();
		const required = expect(discoverWelcomePhones(input))
			.rejects.toMatchObject({
				code: "meta_phone_retry",
				diagnostics: { httpStatus: 200 },
			})
			.then(() => {
				expect(performance.now() - started).toBeLessThan(13_000);
				expect(signals.get(requiredPath)?.aborted).toBe(true);
			});
		const optional = expect(
			discoverWelcomePhones({ ...input, wabaId: fastWabaId }),
		)
			.resolves.toMatchObject({
				wabaId: fastWabaId,
				phones: [
					{ id: doneId, status: "CONNECTED" },
					{ id: pendingId, status: null },
				],
			})
			.then(() => {
				expect(performance.now() - started).toBeLessThan(5_000);
				expect(signals.get(optionalPath)?.aborted).toBe(true);
			});
		await Promise.race([
			Promise.all([
				requiredHeaders.promise,
				optionalHeaders.promise,
				required,
				optional,
			]),
			new Promise((_, reject) => {
				watchdog = setTimeout(
					() => reject(new Error("stalled loopback phases did not settle")),
					13_000,
				);
			}),
		]);
	} finally {
		clearTimeout(watchdog);
		server.closeAllConnections();
		await new Promise<void>((resolve, reject) =>
			server.close((error) => (error ? reject(error) : resolve())),
		);
	}
}, 16_000);
