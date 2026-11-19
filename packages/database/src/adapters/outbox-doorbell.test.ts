// BORD-1091 (ADR Q §3.2, §8 Q1): unit tests for the post-commit doorbell
// publisher with a mocked `@repo/queue/sqs` transport.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { doorbellLaneFor, doorbellMessageSchema } from "@repo/queue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeSupabase } from "./__tests__/support/fake-supabase";
import {
	isOutboxDoorbellEnabled,
	OUTBOX_DOORBELL_JOB_COLUMNS,
	outboxDoorbellJobsFromRows,
	resetOutboxDoorbellForTests,
	ringAcceptedDraftDispatchDoorbell,
	ringOutboxDoorbell,
	ringOutboxDoorbellByDedupeKey,
	ringOutboxDoorbells,
	ringOutboxDoorbellsForRows,
} from "./outbox-doorbell";

type SendCall = {
	url: string;
	body: string;
	delaySeconds: number | undefined;
	signal: AbortSignal | undefined;
};

const sqs = vi.hoisted(() => ({
	loaded: false,
	sends: [] as SendCall[],
	/** Per-test send behaviour; default resolves at once. */
	onSend: null as null | ((call: SendCall) => Promise<unknown>),
	createSqsTransport: null as unknown as ReturnType<typeof vi.fn>,
	resolveQueueCredentials: null as unknown as ReturnType<typeof vi.fn>,
}));

vi.mock("@repo/queue/sqs", () => {
	sqs.loaded = true;
	sqs.createSqsTransport = vi.fn(({ region }: { region: string }) => ({
		region,
		send: (
			url: string,
			body: string,
			options: { delaySeconds?: number; signal?: AbortSignal } = {},
		) => {
			const call = {
				url,
				body,
				delaySeconds: options.delaySeconds,
				signal: options.signal,
			};
			sqs.sends.push(call);
			return sqs.onSend
				? sqs.onSend(call)
				: Promise.resolve({ messageId: "m" });
		},
	}));
	sqs.resolveQueueCredentials = vi.fn(
		(env: { OUTBOX_DOORBELL_AWS_ROLE_ARN?: string; VERCEL?: string }) =>
			env.VERCEL === "1" && env.OUTBOX_DOORBELL_AWS_ROLE_ARN
				? async () => ({ accessKeyId: "test", secretAccessKey: "test" })
				: undefined,
	);
	return {
		createSqsTransport: sqs.createSqsTransport,
		resolveQueueCredentials: sqs.resolveQueueCredentials,
	};
});

const TEMPLATE =
	"https://sqs.eu-south-1.amazonaws.com/123456789012/sb12-doorbell-{lane}";
const NOW = "2026-11-18T09:00:00.000Z";
const JOB_ID = "6f9c2a52-4d1e-4c55-9a3e-0b7d2f1e8c41";
const WORKSPACE_ID = "0b7d2f1e-4d1e-4c55-9a3e-6f9c2a528c41";

const deferred = () => {
	let resolve: (value?: unknown) => void = () => undefined;
	let reject: (error: unknown) => void = () => undefined;
	const promise = new Promise((settle, fail) => {
		resolve = settle;
		reject = fail;
	});
	return { promise, resolve, reject };
};

const flush = async () => {
	for (let hop = 0; hop < 20; hop += 1) await Promise.resolve();
};

const doorbellLogs = () =>
	vi
		.mocked(console.log)
		.mock.calls.map((call) => String(call[0]))
		.filter((line) => line.includes('"outbox.doorbell.failed"'))
		.map((line) => JSON.parse(line) as Record<string, unknown>);

const job = (overrides: Record<string, unknown> = {}) => ({
	id: JOB_ID,
	jobType: "message.dispatch",
	workspaceId: WORKSPACE_ID,
	payload: { sendMode: "freeform", conversationId: "c", messageId: "m" },
	createdAt: "2026-11-18T08:59:59.123456+00:00",
	...overrides,
});

beforeEach(() => {
	resetOutboxDoorbellForTests();
	sqs.sends.length = 0;
	sqs.onSend = null;
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(new Date(NOW));
	vi.stubEnv("OUTBOX_DOORBELL", "sqs");
	vi.stubEnv("OUTBOX_DOORBELL_QUEUE_URL_TEMPLATE", TEMPLATE);
	vi.stubEnv("OUTBOX_DOORBELL_TIMEOUT_MS", undefined);
	vi.stubEnv("OUTBOX_DOORBELL_AWS_ROLE_ARN", undefined);
	vi.stubEnv("VERCEL", undefined);
	vi.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	sqs.createSqsTransport?.mockClear();
	sqs.resolveQueueCredentials?.mockClear();
});

describe("isOutboxDoorbellEnabled", () => {
	it("is on only for OUTBOX_DOORBELL=sqs, read per call", () => {
		for (const value of [undefined, "", "off", "true", "1", "poll"]) {
			vi.stubEnv("OUTBOX_DOORBELL", value);
			expect(isOutboxDoorbellEnabled()).toBe(false);
		}
		vi.stubEnv("OUTBOX_DOORBELL", " SQS ");
		expect(isOutboxDoorbellEnabled()).toBe(true);
	});
});

describe("ringOutboxDoorbell", () => {
	it("sends one C3 doorbell to the lane queue", async () => {
		await ringOutboxDoorbell(job());

		expect(sqs.sends).toHaveLength(1);
		const [send] = sqs.sends;
		expect(send?.url).toBe(
			"https://sqs.eu-south-1.amazonaws.com/123456789012/sb12-doorbell-realtime",
		);
		const body = JSON.parse(send?.body ?? "");
		expect(doorbellMessageSchema.parse(body)).toEqual(body);
		expect(body).toEqual({
			jobId: JOB_ID,
			kind: "message.dispatch",
			lane: "realtime",
			workspaceId: WORKSPACE_ID,
			enqueuedAt: "2026-11-18T08:59:59.123456+00:00",
		});
		expect(Object.keys(body).sort()).toEqual(
			["enqueuedAt", "jobId", "kind", "lane", "workspaceId"].sort(),
		);
		expect(send?.delaySeconds).toBe(0);
		expect(send?.signal).toBeInstanceOf(AbortSignal);
		expect(doorbellLogs()).toEqual([]);
	});

	it("enqueuedAt falls back to now when created_at is unknown", async () => {
		await ringOutboxDoorbell(job({ createdAt: undefined }));
		const body = JSON.parse(sqs.sends[0]?.body ?? "");
		expect(body.enqueuedAt).toBe(NOW);
		expect(doorbellMessageSchema.safeParse(body).success).toBe(true);
	});

	it.each([
		["message.dispatch", { sendMode: "freeform" }, "realtime"],
		[
			"message.dispatch",
			{ sendMode: "template", campaignId: "campaign-1" },
			"bulk",
		],
		["message.reaction.dispatch", {}, "realtime"],
		["process_webhook_event", { topic: "messages" }, "realtime"],
		["process_webhook_event", { topic: "statuses" }, "status"],
		["webhook.replay", {}, "status"],
		["agent.run", {}, "ai"],
		["connector.proactive_draft", {}, "ai"],
		["campaign.responder.draft", {}, "ai"],
		["campaign.dispatch", {}, "bulk"],
		["journey_trigger", {}, "bulk"],
		["meta.capi.dispatch", {}, "bulk"],
		["ctwa.attribution.enrich", {}, "bulk"],
		["some.future.type", {}, "bulk"],
	])("%s %j → lane %s", async (jobType, payload, lane) => {
		await ringOutboxDoorbell(job({ jobType, payload }));
		expect(sqs.sends).toHaveLength(1);
		expect(sqs.sends[0]?.url.endsWith(`sb12-doorbell-${lane}`)).toBe(true);
		expect(JSON.parse(sqs.sends[0]?.body ?? "").lane).toBe(lane);
	});

	it("an explicit lane overrides the classifier", async () => {
		await ringOutboxDoorbell(job({ jobType: "agent.run", lane: "realtime" }));
		expect(JSON.parse(sqs.sends[0]?.body ?? "").lane).toBe("realtime");
	});

	it.each([
		["in the past", "2026-11-18T08:59:00.000Z", 0],
		["now", NOW, 0],
		["in 5 s", "2026-11-18T09:00:05.000Z", 5],
		["in 4.2 s (rounded up)", "2026-11-18T09:00:04.200Z", 5],
		["in 20 min (clamped)", "2026-11-18T09:20:00.000Z", 900],
		["unparseable", "not-a-date", 0],
	])("DelaySeconds for a job scheduled %s = %i", async (_, scheduledAt, delay) => {
		await ringOutboxDoorbell(job({ scheduledAt }));
		expect(sqs.sends[0]?.delaySeconds).toBe(delay);
	});

	it("a send over OUTBOX_DOORBELL_TIMEOUT_MS is aborted, logged once and never throws", async () => {
		vi.useRealTimers();
		vi.stubEnv("OUTBOX_DOORBELL_TIMEOUT_MS", "60");
		let signal: AbortSignal | undefined;
		sqs.onSend = (call) => {
			signal = call.signal;
			return new Promise(() => undefined); // a transport that never answers
		};
		const started = Date.now();
		await expect(ringOutboxDoorbell(job())).resolves.toBeUndefined();
		expect(Date.now() - started).toBeLessThan(1000);
		expect(signal?.aborted).toBe(true);
		const logs = doorbellLogs();
		expect(logs).toHaveLength(1);
		expect(logs[0]).toMatchObject({
			event: "outbox.doorbell.failed",
			reason: "timeout",
			lane: "realtime",
			jobType: "message.dispatch",
			jobId: JOB_ID,
			errorName: "TimeoutError",
		});
		expect(JSON.stringify(logs[0])).not.toContain("freeform"); // no payload
	});

	it("a transport error is logged as name + message and never throws", async () => {
		sqs.onSend = async () => {
			const error = new Error("Access to the resource is denied.");
			error.name = "AccessDenied";
			throw error;
		};
		await expect(ringOutboxDoorbell(job())).resolves.toBeUndefined();
		const logs = doorbellLogs();
		expect(logs).toHaveLength(1);
		expect(logs[0]).toMatchObject({
			event: "outbox.doorbell.failed",
			reason: "send",
			lane: "realtime",
			jobType: "message.dispatch",
			errorName: "AccessDenied",
			errorMessage: "Access to the resource is denied.",
		});
		expect(Object.keys(logs[0] ?? {})).not.toContain("payload");
	});

	it("a synchronous transport throw never escapes", async () => {
		sqs.onSend = () => {
			throw new TypeError("boom");
		};
		await expect(ringOutboxDoorbell(job())).resolves.toBeUndefined();
		expect(doorbellLogs()[0]).toMatchObject({ errorName: "TypeError" });
	});
});

describe("single flight per lane", () => {
	it("3 concurrent rings on one lane → 2 sends (the 2nd and 3rd merge into one trailing send)", async () => {
		const first = deferred();
		const second = deferred();
		const gates = [first, second];
		sqs.onSend = () => gates.shift()?.promise ?? Promise.resolve();
		const settled: string[] = [];

		const ring1 = ringOutboxDoorbell(job({ id: "job-1" })).then(() =>
			settled.push("ring1"),
		);
		const ring2 = ringOutboxDoorbell(job({ id: "job-2" })).then(() =>
			settled.push("ring2"),
		);
		const ring3 = ringOutboxDoorbell(job({ id: "job-3" })).then(() =>
			settled.push("ring3"),
		);
		await flush();
		expect(sqs.sends).toHaveLength(1); // ring 2 and 3 wait for ring 1's send

		first.resolve();
		await ring1;
		await flush();
		expect(settled).toEqual(["ring1"]); // 2 and 3 resolve with the send covering them
		expect(sqs.sends).toHaveLength(2);
		expect(JSON.parse(sqs.sends[1]?.body ?? "").jobId).toBe("job-2");

		second.resolve();
		await Promise.all([ring2, ring3]);
		expect(settled).toEqual(["ring1", "ring2", "ring3"]);
		expect(sqs.sends).toHaveLength(2);
	});

	it("the trailing send uses the earliest-due merged job and its delay", async () => {
		const first = deferred();
		sqs.onSend = () =>
			sqs.sends.length === 1 ? first.promise : Promise.resolve();
		const ring1 = ringOutboxDoorbell(job({ id: "job-1" }));
		const later = ringOutboxDoorbell(
			job({ id: "job-later", scheduledAt: "2026-11-18T09:01:00.000Z" }),
		);
		const sooner = ringOutboxDoorbell(
			job({ id: "job-sooner", scheduledAt: "2026-11-18T09:00:10.000Z" }),
		);
		await flush();
		first.resolve();
		await Promise.all([ring1, later, sooner]);
		expect(sqs.sends).toHaveLength(2);
		expect(JSON.parse(sqs.sends[1]?.body ?? "").jobId).toBe("job-sooner");
		expect(sqs.sends[1]?.delaySeconds).toBe(10);
	});

	it("concurrent first rings on two lanes create one transport", async () => {
		await Promise.all([
			ringOutboxDoorbell(job()),
			ringOutboxDoorbell(job({ jobType: "campaign.dispatch" })),
		]);
		expect(sqs.sends).toHaveLength(2);
		expect(sqs.createSqsTransport).toHaveBeenCalledTimes(1);
	});

	it("different lanes send in parallel", async () => {
		const realtime = deferred();
		const bulk = deferred();
		sqs.onSend = (call) =>
			call.url.endsWith("-realtime") ? realtime.promise : bulk.promise;
		const ringRealtime = ringOutboxDoorbell(job());
		const ringBulk = ringOutboxDoorbell(job({ jobType: "campaign.dispatch" }));
		await flush();
		expect(sqs.sends.map((call) => call.url.split("-").pop())).toEqual([
			"realtime",
			"bulk",
		]);
		bulk.resolve();
		realtime.resolve();
		await Promise.all([ringRealtime, ringBulk]);
		expect(sqs.sends).toHaveLength(2);
	});

	it("a failed send still releases the lane for the trailing send", async () => {
		const first = deferred();
		sqs.onSend = () =>
			sqs.sends.length === 1 ? first.promise : Promise.resolve();
		const ring1 = ringOutboxDoorbell(job({ id: "job-1" }));
		const ring2 = ringOutboxDoorbell(job({ id: "job-2" }));
		await flush();
		first.reject(new Error("throttled"));
		await Promise.all([ring1, ring2]);
		expect(sqs.sends).toHaveLength(2);
		expect(doorbellLogs()).toHaveLength(1);
	});

	it("one call with several jobs of one lane sends once", async () => {
		await ringOutboxDoorbells([
			job({ id: "job-1" }),
			job({ id: "job-2" }),
			job({ id: "job-3", jobType: "agent.run" }),
		]);
		expect(sqs.sends.map((call) => JSON.parse(call.body).jobId)).toEqual([
			"job-1",
			"job-3",
		]);
	});
});

describe("config", () => {
	it("a missing template is logged once per process and never sends or throws", async () => {
		vi.stubEnv("OUTBOX_DOORBELL_QUEUE_URL_TEMPLATE", undefined);
		await ringOutboxDoorbell(job());
		await ringOutboxDoorbell(job({ jobType: "agent.run" }));
		expect(sqs.sends).toHaveLength(0);
		expect(sqs.createSqsTransport).not.toHaveBeenCalled();
		const logs = doorbellLogs();
		expect(logs).toHaveLength(1);
		expect(logs[0]).toMatchObject({
			event: "outbox.doorbell.failed",
			reason: "config",
			errorName: "DoorbellConfigError",
		});
	});

	it("an invalid template is logged once without echoing it", async () => {
		vi.stubEnv(
			"OUTBOX_DOORBELL_QUEUE_URL_TEMPLATE",
			"https://example.invalid/queue-without-placeholder",
		);
		await ringOutboxDoorbell(job());
		await ringOutboxDoorbell(job());
		const logs = doorbellLogs();
		expect(logs).toHaveLength(1);
		expect(logs[0]).toMatchObject({
			reason: "config",
			errorName: "QueueConfigError",
		});
		expect(JSON.stringify(logs)).not.toContain("example.invalid");
	});

	it("an invalid role ARN on Vercel is a config error", async () => {
		vi.stubEnv("VERCEL", "1");
		vi.stubEnv("OUTBOX_DOORBELL_AWS_ROLE_ARN", "not-an-arn");
		const original = sqs.resolveQueueCredentials.getMockImplementation();
		sqs.resolveQueueCredentials.mockImplementation(() => {
			const error = new Error(
				"OUTBOX_DOORBELL_AWS_ROLE_ARN must be an IAM role ARN",
			);
			error.name = "QueueConfigError";
			throw error;
		});
		try {
			await ringOutboxDoorbell(job());
			await ringOutboxDoorbell(job());
		} finally {
			if (original) sqs.resolveQueueCredentials.mockImplementation(original);
		}
		expect(sqs.sends).toHaveLength(0);
		expect(doorbellLogs()).toHaveLength(1);
		expect(doorbellLogs()[0]).toMatchObject({ reason: "config" });
	});

	it.each([
		["unset", undefined],
		["blank", "  "],
	])("on Vercel a %s role ARN is a config error: never the SDK default chain", async (_, roleArn) => {
		vi.stubEnv("VERCEL", "1");
		vi.stubEnv("NODE_ENV", "production");
		vi.stubEnv("OUTBOX_DOORBELL_AWS_ROLE_ARN", roleArn);
		const transportsBefore = sqs.createSqsTransport?.mock.calls.length ?? 0;
		const lookupsBefore = sqs.resolveQueueCredentials?.mock.calls.length ?? 0;
		await ringOutboxDoorbell(job());
		await ringOutboxDoorbell(job({ jobType: "agent.run" }));
		expect(sqs.sends).toHaveLength(0);
		expect(
			(sqs.createSqsTransport?.mock.calls.length ?? 0) - transportsBefore,
		).toBe(0);
		expect(
			(sqs.resolveQueueCredentials?.mock.calls.length ?? 0) - lookupsBefore,
		).toBe(0);
		const logs = doorbellLogs();
		expect(logs).toHaveLength(1);
		expect(logs[0]).toMatchObject({
			event: "outbox.doorbell.failed",
			reason: "config",
			errorName: "DoorbellConfigError",
			errorMessage:
				"OUTBOX_DOORBELL_AWS_ROLE_ARN is required on Vercel (VERCEL=1) when OUTBOX_DOORBELL=sqs.",
		});
	});

	it("caches one transport per region and credentials source; region from the queue URL", async () => {
		await ringOutboxDoorbell(job());
		await ringOutboxDoorbell(job({ jobType: "agent.run" }));
		expect(sqs.createSqsTransport).toHaveBeenCalledTimes(1);
		// One SQS attempt: the ring's deadline is the bound (no SDK retries behind it).
		expect(sqs.createSqsTransport).toHaveBeenCalledWith({
			region: "eu-south-1",
			credentials: undefined,
			requestTimeoutMs: 1000,
			maxAttempts: 1,
		});
		expect(sqs.resolveQueueCredentials).toHaveBeenCalledWith(
			{ OUTBOX_DOORBELL_AWS_ROLE_ARN: "", VERCEL: undefined },
			"eu-south-1",
			{ requestTimeoutMs: 1000, maxAttempts: 2 },
		);

		vi.stubEnv("VERCEL", "1");
		vi.stubEnv(
			"OUTBOX_DOORBELL_AWS_ROLE_ARN",
			"arn:aws:iam::123456789012:role/sb12-vercel-outbox",
		);
		await ringOutboxDoorbell(job());
		await ringOutboxDoorbell(job());
		expect(sqs.createSqsTransport).toHaveBeenCalledTimes(2);
		expect(sqs.resolveQueueCredentials).toHaveBeenLastCalledWith(
			{
				OUTBOX_DOORBELL_AWS_ROLE_ARN:
					"arn:aws:iam::123456789012:role/sb12-vercel-outbox",
				VERCEL: "1",
			},
			"eu-south-1",
			// The Vercel OIDC STS exchange: ≤ 2 attempts of ≤ the ring timeout each.
			{ requestTimeoutMs: 1000, maxAttempts: 2 },
		);
		expect(sqs.createSqsTransport.mock.calls[1]?.[0]).toEqual({
			region: "eu-south-1",
			credentials: expect.any(Function),
			requestTimeoutMs: 1000,
			maxAttempts: 1,
		});
	});

	it("OUTBOX_DOORBELL_TIMEOUT_MS bounds the SQS attempt and each STS attempt; invalid values use 1000", async () => {
		vi.stubEnv("OUTBOX_DOORBELL_TIMEOUT_MS", "2500");
		await ringOutboxDoorbell(job());
		expect(sqs.createSqsTransport).toHaveBeenLastCalledWith(
			expect.objectContaining({ requestTimeoutMs: 2500, maxAttempts: 1 }),
		);
		expect(sqs.resolveQueueCredentials).toHaveBeenLastCalledWith(
			expect.anything(),
			"eu-south-1",
			{ requestTimeoutMs: 2500, maxAttempts: 2 },
		);
		resetOutboxDoorbellForTests();
		vi.stubEnv("OUTBOX_DOORBELL_TIMEOUT_MS", "6000"); // above the 5000 ms cap
		await ringOutboxDoorbell(job());
		expect(sqs.createSqsTransport).toHaveBeenLastCalledWith(
			expect.objectContaining({ requestTimeoutMs: 1000, maxAttempts: 1 }),
		);
		resetOutboxDoorbellForTests();
		vi.stubEnv("OUTBOX_DOORBELL_TIMEOUT_MS", "-5");
		await ringOutboxDoorbell(job());
		expect(sqs.createSqsTransport).toHaveBeenLastCalledWith(
			expect.objectContaining({ requestTimeoutMs: 1000, maxAttempts: 1 }),
		);
		// Below the SDK's 100 ms floor the SDK bound is 100 ms; the ring keeps its own 60 ms.
		resetOutboxDoorbellForTests();
		vi.stubEnv("OUTBOX_DOORBELL_TIMEOUT_MS", "60");
		await ringOutboxDoorbell(job());
		expect(sqs.createSqsTransport).toHaveBeenLastCalledWith(
			expect.objectContaining({ requestTimeoutMs: 100, maxAttempts: 1 }),
		);
		expect(sqs.resolveQueueCredentials).toHaveBeenLastCalledWith(
			expect.anything(),
			"eu-south-1",
			{ requestTimeoutMs: 100, maxAttempts: 2 },
		);
	});
});

describe("row and RPC helpers", () => {
	it("maps outbox rows; an ignored duplicate (no rows) rings nothing", async () => {
		expect(
			outboxDoorbellJobsFromRows({
				id: JOB_ID,
				job_type: "agent.run",
				workspace_id: WORKSPACE_ID,
				payload: {},
				scheduled_at: NOW,
				created_at: NOW,
			}),
		).toEqual([
			{
				id: JOB_ID,
				jobType: "agent.run",
				workspaceId: WORKSPACE_ID,
				payload: {},
				scheduledAt: NOW,
				createdAt: NOW,
			},
		]);
		await ringOutboxDoorbellsForRows([]);
		await ringOutboxDoorbellsForRows(null);
		await ringOutboxDoorbellsForRows([{ id: "", job_type: "x" }]);
		expect(sqs.sends).toHaveLength(0);
		await ringOutboxDoorbellsForRows([
			{ id: JOB_ID, job_type: "agent.run", workspace_id: WORKSPACE_ID },
		]);
		expect(sqs.sends).toHaveLength(1);
	});

	it("OUTBOX_DOORBELL_JOB_COLUMNS selects what the doorbell needs", () => {
		expect(OUTBOX_DOORBELL_JOB_COLUMNS.split(", ")).toEqual([
			"id",
			"job_type",
			"workspace_id",
			"payload",
			"scheduled_at",
			"created_at",
		]);
	});

	it("accept RPC: rings realtime message.dispatch only for `accepted` with a job", async () => {
		await ringAcceptedDraftDispatchDoorbell(
			{ action: "already_accepted", outbox_job_id: JOB_ID },
			WORKSPACE_ID,
		);
		await ringAcceptedDraftDispatchDoorbell(
			{ action: "accepted", outbox_job_id: null },
			WORKSPACE_ID,
		);
		await ringAcceptedDraftDispatchDoorbell(null, WORKSPACE_ID);
		expect(sqs.sends).toHaveLength(0);
		await ringAcceptedDraftDispatchDoorbell(
			{ action: "accepted", outbox_job_id: JOB_ID },
			WORKSPACE_ID,
		);
		expect(JSON.parse(sqs.sends[0]?.body ?? "")).toEqual({
			jobId: JOB_ID,
			kind: "message.dispatch",
			lane: "realtime",
			workspaceId: WORKSPACE_ID,
			enqueuedAt: NOW,
		});
	});

	it("accept RPC: the SQL's message.dispatch payload classifies as realtime (pins the hard-coded lane)", () => {
		const migrations = path.resolve(
			path.dirname(fileURLToPath(import.meta.url)),
			"../../../../supabase/migrations",
		);
		const latest = readdirSync(migrations)
			.filter((name) => name.endsWith(".sql"))
			.sort()
			.filter((name) =>
				/function\s+public\.accept_message_draft_for_dispatch\s*\(/i.test(
					readFileSync(path.join(migrations, name), "utf8"),
				),
			)
			.at(-1);
		expect(latest).toBeTruthy();
		const sql = readFileSync(path.join(migrations, latest ?? ""), "utf8");
		const inserts = sql
			.split(/insert\s+into\s+public\.outbox_jobs\b/i)
			.slice(1);
		expect(inserts.length).toBeGreaterThan(0);
		for (const insert of inserts) {
			const statement = insert.slice(0, insert.search(/returning\s/i));
			expect(statement).toContain("'message.dispatch'");
			expect(statement).toMatch(/'sendMode',\s*'freeform'/);
		}
		expect(
			doorbellLaneFor({
				jobType: "message.dispatch",
				payload: {
					body: "x",
					conversationId: "c",
					messageId: "m",
					sendMode: "freeform",
					sourceDraftId: "d",
				},
			}),
		).toBe("realtime");
	});

	it("by dedupe key: loads the job after a successful write; a failed write queries nothing", async () => {
		const fake = createFakeSupabase({
			outbox_jobs: [
				{
					id: JOB_ID,
					workspace_id: WORKSPACE_ID,
					job_type: "message.dispatch",
					dedupe_key: "conv-1:msg-1",
					payload: { sendMode: "freeform" },
					scheduled_at: NOW,
					created_at: NOW,
				},
			],
		});
		const from = vi.spyOn(fake.admin, "from");
		await ringOutboxDoorbellByDedupeKey(fake.admin, {
			workspaceId: WORKSPACE_ID,
			dedupeKey: "conv-1:msg-1",
			writeError: { message: "duplicate key value" },
		});
		expect(from).not.toHaveBeenCalled();
		await ringOutboxDoorbellByDedupeKey(fake.admin, {
			workspaceId: WORKSPACE_ID,
			dedupeKey: "conv-1:msg-1",
			writeError: null,
		});
		expect(from).toHaveBeenCalledWith("outbox_jobs");
		expect(JSON.parse(sqs.sends[0]?.body ?? "")).toMatchObject({
			jobId: JOB_ID,
			lane: "realtime",
		});

		vi.stubEnv("OUTBOX_DOORBELL", "off");
		from.mockClear();
		await ringOutboxDoorbellByDedupeKey(fake.admin, {
			workspaceId: WORKSPACE_ID,
			dedupeKey: "conv-1:msg-1",
		});
		expect(from).not.toHaveBeenCalled();
		expect(sqs.sends).toHaveLength(1);
	});

	it("by dedupe key: a lookup error is logged, never thrown", async () => {
		const fake = createFakeSupabase();
		fake.failOnce("outbox_jobs", "select", "connection reset by peer");
		await expect(
			ringOutboxDoorbellByDedupeKey(fake.admin, {
				workspaceId: WORKSPACE_ID,
				dedupeKey: "conv-1:msg-1",
			}),
		).resolves.toBeUndefined();
		expect(sqs.sends).toHaveLength(0);
		expect(doorbellLogs()[0]).toMatchObject({
			reason: "send",
			errorMessage: "connection reset by peer",
		});
	});
});
