// BORD-1093 (MSG-16/17/18): outbound send deadline, double-send guard and
// Meta error classes, exercised against a fake Meta Graph endpoint.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	DISPATCH_OUTCOME_UNKNOWN,
	dispatchMessageViaMetaInSupabase,
} from "../messages";
import { createFakeSupabase } from "./support/fake-supabase";

vi.mock("../../broadcast", () => ({ broadcastEvent: vi.fn() }));
vi.mock("../provider-accounts", async (importOriginal) => ({
	...(await importOriginal<typeof import("../provider-accounts")>()),
	resolveChannelAccessToken: vi.fn(async () => "test-token"),
}));

type Behaviour =
	| { readonly kind: "accept" }
	| { readonly kind: "accept_then_hang" }
	| { readonly kind: "accept_then_timeout_now" }
	| { readonly kind: "error"; readonly status: number; readonly code: number }
	/** Meta kept the message, but its edge answered a bare 5xx (no Graph body). */
	| { readonly kind: "accept_then_bare_5xx"; readonly status: number }
	| { readonly kind: "refused" };

/** Fake Meta: records every POST that reached it and how many it accepted. */
const createFakeMeta = (behaviours: Behaviour[]) => {
	const state = { posts: 0, accepted: 0 };
	const fetchImpl = vi.fn(
		async (_url: string, init: { signal?: AbortSignal }) => {
			const behaviour = behaviours.shift() ?? { kind: "accept" };
			if (behaviour.kind === "refused") {
				throw Object.assign(new TypeError("fetch failed"), {
					cause: Object.assign(new Error("connect ECONNREFUSED"), {
						code: "ECONNREFUSED",
					}),
				});
			}
			state.posts += 1;
			if (behaviour.kind === "error") {
				return new Response(
					JSON.stringify({
						error: { code: behaviour.code, message: `(#${behaviour.code})` },
					}),
					{ status: behaviour.status },
				);
			}
			state.accepted += 1;
			if (behaviour.kind === "accept_then_bare_5xx") {
				return new Response("<html><body>Bad Gateway</body></html>", {
					status: behaviour.status,
					headers: { "content-type": "text/html" },
				});
			}
			if (behaviour.kind === "accept_then_timeout_now") {
				// Meta kept the message; our deadline fired before the response.
				throw new DOMException("The operation timed out.", "TimeoutError");
			}
			if (behaviour.kind === "accept_then_hang") {
				return new Promise<Response>((_resolve, reject) => {
					init.signal?.addEventListener("abort", () =>
						reject(init.signal?.reason),
					);
				});
			}
			return new Response(
				JSON.stringify({
					messaging_product: "whatsapp",
					contacts: [{ input: "15550001111", wa_id: "15550001111" }],
					messages: [{ id: `wamid.sent-${state.accepted}` }],
				}),
				{ status: 200 },
			);
		},
	);
	return { state, fetchImpl };
};

const seedTables = (messageOverrides: Record<string, unknown> = {}) => ({
	workspaces: [
		{
			id: "ws-1",
			slug: "ws",
			name: "Workspace",
			locale: "en-US",
			timezone: "UTC",
			metadata: {},
		},
	],
	messages: [
		{
			id: "msg-1",
			workspace_id: "ws-1",
			conversation_id: "conv-1",
			channel_id: "ch-1",
			contact_id: "contact-1",
			provider_message_id: null,
			direction: "outbound",
			status: "queued",
			send_mode: "freeform",
			body: "hello",
			template_name: null,
			error_code: null,
			payload: {},
			created_at: "2026-11-16T09:00:00.000Z",
			updated_at: "2026-11-16T09:00:00.000Z",
			...messageOverrides,
		},
	],
	conversations: [
		{ id: "conv-1", workspace_id: "ws-1", service_window_state: "open" },
	],
	contacts: [
		{
			id: "contact-1",
			workspace_id: "ws-1",
			wa_id: "15550001111",
			phone_e164: "+15550001111",
			subscriber_status: "subscribed",
		},
	],
	channels: [
		{
			id: "ch-1",
			workspace_id: "ws-1",
			provider: "meta_whatsapp_cloud",
			is_active: true,
			phone_number_id: "pn-1",
			waba_id: "waba-1",
		},
	],
});

/** A MARKETING template on an MM-API-enabled channel (routes to /marketing_messages). */
const seedMarketingTables = () => {
	const tables = seedTables({
		send_mode: "template",
		template_name: "promo",
		body: null,
		payload: { templateLocale: "en" },
	});
	return {
		...tables,
		channels: tables.channels.map((channel) => ({
			...channel,
			mm_api_enabled: true,
			marketing_send_mode: "mm_api",
		})),
		templates: [
			{
				id: "tpl-1",
				workspace_id: "ws-1",
				channel_id: "ch-1",
				name: "promo",
				locale: "en",
				category: "marketing",
				status: "approved",
				body: "Promo",
				updated_at: "2026-11-16T08:00:00.000Z",
			},
		],
	};
};

/** Structured `console.warn` JSON lines emitted for one event name. */
const warnLines = (
	spy: { readonly mock: { readonly calls: readonly unknown[][] } },
	event: string,
) =>
	spy.mock.calls
		.map(([line]): Record<string, unknown> | null => {
			try {
				return JSON.parse(String(line)) as Record<string, unknown>;
			} catch {
				return null;
			}
		})
		.filter((line) => line?.event === event);

const job = (attempt = 1) =>
	({
		id: "job-1",
		workspace_id: "ws-1",
		job_type: "message.dispatch",
		status: "running",
		payload: { messageId: "msg-1" },
		attempt_count: attempt,
		max_attempts: 10,
	}) as never;

/** One worker attempt: returns "ok" | "completed_without_send" | the error. */
const attempt = async (
	fake: ReturnType<typeof createFakeSupabase>,
	attemptNumber: number,
) => {
	try {
		const result = await dispatchMessageViaMetaInSupabase(
			fake.admin,
			job(attemptNumber),
		);
		return result ? "ok" : "completed_without_send";
	} catch (error) {
		return error as Error & {
			metaRateLimitCode?: number;
			metaErrorClass?: string;
		};
	}
};

const message = (fake: ReturnType<typeof createFakeSupabase>) =>
	fake.rows("messages")[0] as Record<string, unknown>;

/**
 * Fake timers do not drive `AbortSignal.timeout`. Route it through a faked
 * `setTimeout`, so a send deadline fires when the test advances the clock and
 * aborts with the same `TimeoutError` reason as the real signal.
 */
const fakeAbortSignalTimeout = () =>
	vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
		const controller = new AbortController();
		setTimeout(
			() =>
				controller.abort(
					new DOMException("The operation timed out.", "TimeoutError"),
				),
			ms,
		);
		return controller.signal;
	});

/** Tracks whether a promise has settled, for checks on the fake clock. */
const track = <T>(promise: Promise<T>) => {
	const state = { settled: false };
	void promise.then(
		() => {
			state.settled = true;
		},
		() => {
			state.settled = true;
		},
	);
	return state;
};

describe("dispatchMessageViaMetaInSupabase — send hardening", () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		delete process.env.META_SEND_GUARD;
		delete process.env.META_SEND_TIMEOUT_MS;
	});

	it("never POSTs a message that already has a provider id (always on)", async () => {
		const meta = createFakeMeta([]);
		vi.stubGlobal("fetch", meta.fetchImpl);
		const fake = createFakeSupabase(
			seedTables({ provider_message_id: "wamid.earlier", status: "accepted" }),
		);
		await expect(attempt(fake, 2)).resolves.toBe("ok");
		expect(meta.fetchImpl).not.toHaveBeenCalled();
		expect(message(fake)).toMatchObject({
			provider_message_id: "wamid.earlier",
			status: "accepted",
		});
	});

	it("flag off: a response timeout after Meta accepted is re-POSTed on retry (MSG-17)", async () => {
		const meta = createFakeMeta([
			{ kind: "accept_then_timeout_now" },
			{ kind: "accept" },
		]);
		vi.stubGlobal("fetch", meta.fetchImpl);
		const fake = createFakeSupabase(seedTables());
		expect(await attempt(fake, 1)).toBeInstanceOf(Error);
		expect(await attempt(fake, 2)).toBe("ok");
		expect(meta.state.accepted).toBe(2); // the customer got it twice
	});

	it("flag off: the Graph POST keeps the previous no-deadline behaviour", async () => {
		// A deadline without the guard would turn this slow-but-accepted send
		// into a generic retry, i.e. a second POST.
		vi.useFakeTimers();
		const deadline = fakeAbortSignalTimeout();
		process.env.META_SEND_TIMEOUT_MS = "1000";
		const seenSignals: Array<AbortSignal | undefined> = [];
		const fetchImpl = vi.fn(
			async (_url: string, init: { signal?: AbortSignal }) => {
				seenSignals.push(init.signal);
				// Answers 150 ms after META_SEND_TIMEOUT_MS would have expired.
				await new Promise((resolve) => setTimeout(resolve, 1_150));
				return new Response(
					JSON.stringify({
						messaging_product: "whatsapp",
						contacts: [{ input: "15550001111", wa_id: "15550001111" }],
						messages: [{ id: "wamid.slow-1" }],
					}),
					{ status: 200 },
				);
			},
		);
		vi.stubGlobal("fetch", fetchImpl);
		const fake = createFakeSupabase(seedTables());
		const result = attempt(fake, 1);
		await vi.advanceTimersByTimeAsync(1_150);
		expect(await result).toBe("ok");
		expect(seenSignals).toEqual([undefined]);
		expect(deadline).not.toHaveBeenCalled();
		expect(fetchImpl).toHaveBeenCalledTimes(1);
		expect(message(fake)).toMatchObject({
			status: "accepted",
			provider_message_id: "wamid.slow-1",
		});
	});

	it("flag off: a bare 502 after Meta accepted is re-POSTed on retry (legacy double send)", async () => {
		const meta = createFakeMeta([
			{ kind: "accept_then_bare_5xx", status: 502 },
			{ kind: "accept" },
		]);
		vi.stubGlobal("fetch", meta.fetchImpl);
		const fake = createFakeSupabase(seedTables());
		expect(await attempt(fake, 1)).toMatchObject({
			metaErrorClass: "transient",
		});
		expect(await attempt(fake, 2)).toBe("ok");
		expect(meta.state.accepted).toBe(2); // the customer got it twice
	});

	describe("META_SEND_GUARD=true", () => {
		beforeEach(() => {
			process.env.META_SEND_GUARD = "true";
		});

		it.each([
			500, 502, 503, 504,
		])("a bare %i after Meta accepted is never re-POSTed (outcome unknown)", async (status) => {
			const meta = createFakeMeta([{ kind: "accept_then_bare_5xx", status }]);
			vi.stubGlobal("fetch", meta.fetchImpl);
			const fake = createFakeSupabase(seedTables());
			expect(await attempt(fake, 1)).toBe("completed_without_send");
			// Even if the job runs again (lease expiry, manual retry): no POST.
			expect(await attempt(fake, 2)).toBe("completed_without_send");
			expect(meta.state.posts).toBe(1);
			expect(meta.state.accepted).toBe(1);
			expect(message(fake)).toMatchObject({
				status: "failed",
				error_code: DISPATCH_OUTCOME_UNKNOWN,
				payload: {
					dispatch: { state: "unknown", reason: "http_5xx_no_error_code" },
				},
			});
		});

		it("a coded 5xx (131000) is a real Graph rejection and is retried", async () => {
			const meta = createFakeMeta([
				{ kind: "error", status: 500, code: 131000 },
				{ kind: "accept" },
			]);
			vi.stubGlobal("fetch", meta.fetchImpl);
			const fake = createFakeSupabase(seedTables());
			expect(await attempt(fake, 1)).toMatchObject({
				metaErrorClass: "transient",
			});
			expect(await attempt(fake, 2)).toBe("ok");
			expect(meta.state.posts).toBe(2);
			expect(meta.state.accepted).toBe(1);
		});

		it("MM API: a bare 503 after Meta accepted is never re-POSTed", async () => {
			const meta = createFakeMeta([
				{ kind: "accept_then_bare_5xx", status: 503 },
			]);
			vi.stubGlobal("fetch", meta.fetchImpl);
			const fake = createFakeSupabase(seedMarketingTables());
			expect(await attempt(fake, 1)).toBe("completed_without_send");
			expect(await attempt(fake, 2)).toBe("completed_without_send");
			expect(String(meta.fetchImpl.mock.calls[0]?.[0])).toContain(
				"/marketing_messages",
			);
			expect(meta.state.posts).toBe(1);
			expect(message(fake)).toMatchObject({
				status: "failed",
				error_code: DISPATCH_OUTCOME_UNKNOWN,
				payload: {
					dispatch: { state: "unknown", reason: "http_5xx_no_error_code" },
				},
			});
		});

		it("MM API: an accepted send is stored once and not re-POSTed", async () => {
			const meta = createFakeMeta([{ kind: "accept" }]);
			vi.stubGlobal("fetch", meta.fetchImpl);
			const fake = createFakeSupabase(seedMarketingTables());
			expect(await attempt(fake, 1)).toBe("ok");
			expect(await attempt(fake, 2)).toBe("ok");
			expect(meta.state.posts).toBe(1);
			expect(message(fake)).toMatchObject({
				provider_message_id: "wamid.sent-1",
				payload: { dispatch: { state: "accepted" } },
			});
		});

		// The send path is deterministic (no randomness, no clock reads that
		// change the outcome), so repeating one scenario adds nothing. Vary the
		// number of worker retries instead.
		it.each([
			1, 2, 5,
		])("a POST that succeeds but times out is never sent twice (%i retries)", async (retries) => {
			const meta = createFakeMeta([{ kind: "accept_then_timeout_now" }]);
			vi.stubGlobal("fetch", meta.fetchImpl);
			const fake = createFakeSupabase(seedTables());
			// Attempt 1 times out; the worker then retries the job.
			for (
				let attemptNumber = 1;
				attemptNumber <= retries + 1;
				attemptNumber++
			) {
				expect(await attempt(fake, attemptNumber)).toBe(
					"completed_without_send",
				);
			}
			expect(meta.fetchImpl).toHaveBeenCalledTimes(1);
			expect(meta.state.posts).toBe(1);
			expect(meta.state.accepted).toBe(1);
			expect(message(fake)).toMatchObject({
				status: "failed",
				error_code: DISPATCH_OUTCOME_UNKNOWN,
				payload: { dispatch: { state: "unknown", reason: "timeout" } },
			});
		});

		it("the deadline fires at META_SEND_TIMEOUT_MS", async () => {
			vi.useFakeTimers();
			const deadline = fakeAbortSignalTimeout();
			process.env.META_SEND_TIMEOUT_MS = "1000";
			const meta = createFakeMeta([{ kind: "accept_then_hang" }]);
			vi.stubGlobal("fetch", meta.fetchImpl);
			const fake = createFakeSupabase(seedTables());
			const result = attempt(fake, 1);
			const progress = track(result);
			await vi.advanceTimersByTimeAsync(999);
			expect(meta.fetchImpl).toHaveBeenCalledTimes(1);
			expect(progress.settled).toBe(false);
			await vi.advanceTimersByTimeAsync(1);
			expect(progress.settled).toBe(true);
			expect(await result).toBe("completed_without_send");
			expect(deadline).toHaveBeenCalledExactlyOnceWith(1_000);
			expect(meta.state.posts).toBe(1);
			expect(message(fake)).toMatchObject({
				error_code: DISPATCH_OUTCOME_UNKNOWN,
				payload: { dispatch: { state: "unknown", reason: "timeout" } },
			});
		});

		it("a DB failure after Meta accepted never re-POSTs", async () => {
			const meta = createFakeMeta([{ kind: "accept" }]);
			vi.stubGlobal("fetch", meta.fetchImpl);
			const fake = createFakeSupabase(seedTables());
			fake.failOnce(
				"messages",
				"update",
				"connection reset",
				(_rows, patch) => Boolean(patch?.provider_message_id),
				3,
			);
			// The accepted-send write is tried at once, then 250 ms and another
			// 1,000 ms later: the third failure lands at 1,250 ms.
			vi.useFakeTimers();
			const pending = attempt(fake, 1);
			const progress = track(pending);
			await vi.advanceTimersByTimeAsync(1_249);
			expect(progress.settled).toBe(false);
			await vi.advanceTimersByTimeAsync(1);
			expect(progress.settled).toBe(true);
			const first = await pending;
			expect(first).toBeInstanceOf(Error);
			expect((first as Error).message).toContain("wamid.sent-1");
			// Immediate retry: the first attempt's claim is still fresh → back off.
			const second = await attempt(fake, 2);
			expect((second as Error).message).toContain("in flight");
			// Later retry: the claim is stale → unknown, still no second POST.
			const row = message(fake);
			const payload = row.payload as { dispatch: Record<string, unknown> };
			payload.dispatch.startedAt = "2026-11-16T00:00:00.000Z";
			expect(await attempt(fake, 3)).toBe("completed_without_send");
			expect(meta.state.posts).toBe(1);
			expect(message(fake)).toMatchObject({
				error_code: DISPATCH_OUTCOME_UNKNOWN,
			});
		});

		it("retries only provably-unsent attempts: refused connection, then accept", async () => {
			const meta = createFakeMeta([{ kind: "refused" }, { kind: "accept" }]);
			vi.stubGlobal("fetch", meta.fetchImpl);
			const fake = createFakeSupabase(seedTables());
			expect(await attempt(fake, 1)).toBeInstanceOf(Error);
			expect(await attempt(fake, 2)).toBe("ok");
			expect(meta.state.accepted).toBe(1);
			expect(message(fake)).toMatchObject({
				status: "accepted",
				provider_message_id: "wamid.sent-1",
				payload: { dispatch: { state: "accepted" } },
			});
		});

		it("re-POSTs after a rate-limit rejection (Meta did not accept)", async () => {
			const meta = createFakeMeta([
				{ kind: "error", status: 400, code: 130429 },
				{ kind: "accept" },
			]);
			vi.stubGlobal("fetch", meta.fetchImpl);
			const fake = createFakeSupabase(seedTables());
			const first = await attempt(fake, 1);
			expect(first).toMatchObject({ metaRateLimitCode: 130429 });
			expect(await attempt(fake, 2)).toBe("ok");
			expect(meta.state.accepted).toBe(1);
		});
	});

	describe("Meta error classes (always on)", () => {
		const runError = async (code: number, status = 400) => {
			const meta = createFakeMeta([{ kind: "error", status, code }]);
			vi.stubGlobal("fetch", meta.fetchImpl);
			const fake = createFakeSupabase(seedTables());
			return { result: await attempt(fake, 1), fake, meta };
		};

		it("131042 (payment eligibility) fails permanently on its first attempt", async () => {
			const { result, fake } = await runError(131042);
			expect(result).toBe("completed_without_send");
			expect(message(fake)).toMatchObject({
				status: "failed",
				error_code: "meta_131042",
			});
		});

		it("131049 (per-user marketing limit) is not retried", async () => {
			const { result, fake } = await runError(131049);
			expect(result).toBe("completed_without_send");
			expect(message(fake)).toMatchObject({ error_code: "meta_131049" });
		});

		it("dropped 131042 / 131049 sends stay visible: failed row + structured warn", async () => {
			const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
			try {
				const cloud = await runError(131042);
				expect(message(cloud.fake)).toMatchObject({
					status: "failed",
					error_code: "meta_131042",
				});
				// MM API (marketing) path: 131049 is the per-user marketing limit.
				const meta = createFakeMeta([
					{ kind: "error", status: 400, code: 131049 },
				]);
				vi.stubGlobal("fetch", meta.fetchImpl);
				const mmFake = createFakeSupabase(seedMarketingTables());
				expect(await attempt(mmFake, 1)).toBe("completed_without_send");
				expect(message(mmFake)).toMatchObject({
					status: "failed",
					error_code: "meta_mm_131049",
				});
				const lines = warnLines(warn, "message.dispatch.permanent_failure");
				expect(lines).toEqual([
					expect.objectContaining({
						level: "warn",
						jobType: "message.dispatch",
						workspaceId: "ws-1",
						code: 131042,
						api: "cloud",
						messageId: "msg-1",
					}),
					expect.objectContaining({
						level: "warn",
						jobType: "message.dispatch",
						workspaceId: "ws-1",
						code: 131049,
						api: "mm",
						messageId: "msg-1",
					}),
				]);
				// Ids, codes and labels only: never the recipient or the body.
				expect(JSON.stringify(lines)).not.toContain("15550001111");
				expect(JSON.stringify(lines)).not.toContain("hello");
			} finally {
				warn.mockRestore();
			}
		});

		it.each([
			130429, 131056, 80007,
		])("%i requeues with delay and does not mark the message failed", async (code) => {
			const { result, fake } = await runError(code);
			expect(result).toMatchObject({
				metaRateLimitCode: code,
				metaErrorClass: "rate_limited",
			});
			expect(message(fake)).toMatchObject({ status: "queued" });
		});

		it("131048 (spam rate limit) backs off through the bounded retry path", async () => {
			const { result, fake } = await runError(131048);
			expect(result).toBeInstanceOf(Error);
			expect(result).toMatchObject({ metaErrorClass: "backoff" });
			expect((result as { metaRateLimitCode?: number }).metaRateLimitCode).toBe(
				undefined,
			);
			expect(message(fake)).toMatchObject({ error_code: "meta_131048" });
		});

		it("131000 (server error) stays retryable", async () => {
			const { result } = await runError(131000, 500);
			expect(result).toMatchObject({ metaErrorClass: "transient" });
		});
	});
});
