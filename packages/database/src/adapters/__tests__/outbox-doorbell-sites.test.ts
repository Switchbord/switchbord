// BORD-1091 (ADR Q §3.2, §8 Q1): every outbox enqueue site rings exactly one
// post-commit doorbell with the C3 body when OUTBOX_DOORBELL=sqs, and rings
// nothing for dedupe no-ops, failed writes or non-accepted RPC results.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	ACCEPTED_JOB_ID,
	FIXED_NOW,
	runSite,
	SITES,
	WS,
} from "./support/outbox-doorbell-harness";

const sqs = vi.hoisted(() => ({
	loaded: false,
	sends: [] as Array<{
		url: string;
		body: Record<string, unknown>;
		delaySeconds: number | undefined;
	}>,
}));

vi.mock("@repo/queue/sqs", () => {
	sqs.loaded = true;
	return {
		createSqsTransport: ({ region }: { region: string }) => ({
			region,
			send: async (
				url: string,
				body: string,
				options: { delaySeconds?: number } = {},
			) => {
				sqs.sends.push({
					url,
					body: JSON.parse(body),
					delaySeconds: options.delaySeconds,
				});
				return { messageId: `m-${sqs.sends.length}` };
			},
			receive: async () => [],
			deleteBatch: async () => ({ failed: [] }),
		}),
		resolveQueueCredentials: () => undefined,
	};
});
vi.mock("../../broadcast", () => ({
	broadcastEvent: vi.fn(async () => undefined),
}));
vi.mock("../../classifier", () => ({
	classifyAndTagMessage: vi.fn(async () => undefined),
}));

const TEMPLATE =
	"https://sqs.eu-south-1.amazonaws.com/123456789012/sb12-doorbell-{lane}";

const bySite = (id: string) => {
	const site = SITES.find((candidate) => candidate.id === id);
	if (!site) throw new Error(`unknown site ${id}`);
	return site;
};

describe("outbox doorbell at every enqueue site (OUTBOX_DOORBELL=sqs)", () => {
	beforeEach(() => {
		sqs.sends.length = 0;
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date(FIXED_NOW));
		vi.stubEnv("OUTBOX_DOORBELL", "sqs");
		vi.stubEnv("OUTBOX_DOORBELL_QUEUE_URL_TEMPLATE", TEMPLATE);
		vi.spyOn(console, "warn").mockImplementation(() => undefined);
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
	});

	it.each(
		SITES,
	)("$id rings one doorbell for the committed job", async (site) => {
		const { fake } = await runSite(site);

		expect(sqs.sends).toHaveLength(1);
		const [send] = sqs.sends;
		const jobId = site.jobId(fake);
		expect(jobId).toBeTruthy();
		expect(send?.url).toBe(TEMPLATE.replace("{lane}", site.lane));
		expect(send?.body).toEqual({
			jobId,
			kind: site.kind,
			lane: site.lane,
			workspaceId: WS,
			enqueuedAt: expect.any(String),
		});
		expect(send?.delaySeconds).toBe(site.delaySeconds ?? 0);
		const row = fake.rows("outbox_jobs").find((job) => job.id === jobId);
		// Table writes carry the row's created_at; the accept RPC returns no row (now).
		expect(send?.body.enqueuedAt).toBe(
			jobId === ACCEPTED_JOB_ID ? FIXED_NOW : row?.created_at,
		);
	});

	it.each([
		"1-messages-queueOutboxJob-upsert",
		"2-campaigns-idempotent-upsert",
		"3-gb-agent-queueProactiveDraft",
		"5-ctwa-attribution-enrichment",
		"6-meta-capi-reservation-events",
		"7-meta-capi-utils",
		"8-webhook-agent-run",
	])("%s: a dedupe no-op (second enqueue) rings nothing", async (id) => {
		const site = bySite(id);
		const { admin } = await runSite(site);
		expect(sqs.sends).toHaveLength(1);
		await site.run(admin).catch(() => undefined); // queueOutboxJob throws on duplicates
		expect(sqs.sends).toHaveLength(1);
	});

	it("a failed write rings nothing (insert and ignore-duplicates upsert)", async () => {
		const insertSite = bySite("1-messages-queueOutboxJob-insert");
		const upsertSite = bySite("5-ctwa-attribution-enrichment");
		const { createFakeSupabase } = await import("./support/fake-supabase");
		const { createRecordingAdmin } = await import(
			"./support/outbox-doorbell-harness"
		);
		for (const [site, op] of [
			[insertSite, "insert"],
			[upsertSite, "upsert"],
		] as const) {
			const fake = createFakeSupabase(site.seed());
			fake.failOnce("outbox_jobs", op, "connection reset by peer");
			const { admin } = createRecordingAdmin(fake);
			await site.run(admin).catch(() => undefined);
		}
		expect(sqs.sends).toHaveLength(0);
	});

	it.each([
		"10a-gb-agent-accept-rpc",
		"10b-campaign-responder-accept-rpc",
	])("%s: already_accepted / send_blocked ring nothing", async (id) => {
		const site = bySite(id);
		const { createFakeSupabase } = await import("./support/fake-supabase");
		const { createRecordingAdmin } = await import(
			"./support/outbox-doorbell-harness"
		);
		for (const data of [
			{
				action: "already_accepted",
				draft_id: "draft-1",
				message_id: "message-1",
				outbox_job_id: ACCEPTED_JOB_ID,
			},
			{ action: "send_blocked", draft_id: "draft-1", reason: "window_closed" },
		]) {
			const fake = createFakeSupabase(site.seed());
			const { admin } = createRecordingAdmin(fake, () => ({
				data,
				error: null,
			}));
			await site.run(admin);
		}
		expect(sqs.sends).toHaveLength(0);
	});
});
