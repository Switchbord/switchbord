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

describe("dispatchMessageViaMetaInSupabase — send hardening", () => {
	afterEach(() => {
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
		process.env.META_SEND_TIMEOUT_MS = "1000";
		const seenSignals: Array<AbortSignal | undefined> = [];
		const fetchImpl = vi.fn(
			async (_url: string, init: { signal?: AbortSignal }) => {
				seenSignals.push(init.signal);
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
		expect(await attempt(fake, 1)).toBe("ok");
		expect(seenSignals).toEqual([undefined]);
		expect(fetchImpl).toHaveBeenCalledTimes(1);
		expect(message(fake)).toMatchObject({
			status: "accepted",
			provider_message_id: "wamid.slow-1",
		});
	});

	describe("META_SEND_GUARD=true", () => {
		beforeEach(() => {
			process.env.META_SEND_GUARD = "true";
		});

		it("a POST that succeeds but times out is never sent twice (1,000 runs)", async () => {
			let duplicates = 0;
			for (let run = 0; run < 1_000; run += 1) {
				const meta = createFakeMeta([{ kind: "accept_then_timeout_now" }]);
				vi.stubGlobal("fetch", meta.fetchImpl);
				const fake = createFakeSupabase(seedTables());
				// Attempt 1 times out; the worker would then retry the job.
				expect(await attempt(fake, 1)).toBe("completed_without_send");
				expect(await attempt(fake, 2)).toBe("completed_without_send");
				expect(await attempt(fake, 3)).toBe("completed_without_send");
				if (meta.state.accepted > 1) duplicates += 1;
				expect(meta.state.posts).toBe(1);
				expect(message(fake)).toMatchObject({
					status: "failed",
					error_code: DISPATCH_OUTCOME_UNKNOWN,
					payload: { dispatch: { state: "unknown", reason: "timeout" } },
				});
			}
			expect(duplicates).toBe(0);
		});

		it("the deadline fires at META_SEND_TIMEOUT_MS", async () => {
			process.env.META_SEND_TIMEOUT_MS = "1000";
			const meta = createFakeMeta([{ kind: "accept_then_hang" }]);
			vi.stubGlobal("fetch", meta.fetchImpl);
			const fake = createFakeSupabase(seedTables());
			const startedAt = Date.now();
			expect(await attempt(fake, 1)).toBe("completed_without_send");
			const elapsedMs = Date.now() - startedAt;
			expect(elapsedMs).toBeGreaterThanOrEqual(950);
			expect(elapsedMs).toBeLessThan(3_000);
			expect(message(fake)).toMatchObject({
				error_code: DISPATCH_OUTCOME_UNKNOWN,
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
			const first = await attempt(fake, 1);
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
