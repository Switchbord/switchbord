// BORD-1093 (MSG-06 / MSG-08 / MSG-24): a webhook job that fails half-way and
// is retried must run every inbound side effect exactly once; the inbox
// broadcast goes out right after the message insert; per-stage timings are
// logged without payload contents.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MESSAGE_RECEIVED } from "../../broadcast-events";
import { processStoredWebhookEventInSupabase } from "../webhook";
import { createFakeSupabase } from "./support/fake-supabase";

const broadcastEventMock = vi.hoisted(() => vi.fn());
vi.mock("../../broadcast", () => ({ broadcastEvent: broadcastEventMock }));
vi.mock("../../classifier", () => ({
	classifyAndTagMessage: vi.fn(async () => undefined),
}));

const MESSAGE_BODY = "STOP";

const envelope = (messageId = "wamid.in-1") => ({
	object: "whatsapp_business_account",
	entry: [
		{
			id: "waba-1",
			changes: [
				{
					field: "messages",
					value: {
						messaging_product: "whatsapp",
						metadata: {
							phone_number_id: "pn-1",
							display_phone_number: "15550000000",
						},
						contacts: [{ profile: { name: "Test" }, wa_id: "15550001111" }],
						messages: [
							{
								id: messageId,
								from: "15550001111",
								timestamp: "1763287200",
								type: "text",
								text: { body: MESSAGE_BODY },
							},
						],
					},
				},
			],
		},
	],
});

const webhookEvent = (id: string) => ({
	id,
	workspace_id: "ws-1",
	channel_id: "ch-1",
	direction: "inbound",
	source: "meta",
	topic: "messages",
	dedupe_key: `meta:${id}`,
	signature_valid: true,
	payload: envelope(),
	processing_status: "processed",
	attempt_count: 1,
	received_at: "2026-11-16T10:00:00.000Z",
});

const seed = () => ({
	workspaces: [
		{
			id: "ws-1",
			slug: "ws",
			name: "Workspace",
			locale: "en-US",
			timezone: "UTC",
			metadata: {},
			created_at: "2026-01-01T00:00:00.000Z",
		},
	],
	channels: [
		{
			id: "ch-1",
			workspace_id: "ws-1",
			provider: "meta_whatsapp_cloud",
			waba_id: "waba-1",
			phone_number_id: "pn-1",
			phone_number_e164: "+15550000000",
			display_name: "Main",
			is_active: true,
			auto_reply_mode: "auto",
			auto_reply_agent_id: "agent-1",
			created_at: "2026-01-01T00:00:00.000Z",
			updated_at: "2026-01-01T00:00:00.000Z",
		},
	],
	journeys: [
		{
			id: "journey-1",
			workspace_id: "ws-1",
			status: "active",
			trigger: "contact.created",
		},
	],
	gb_agent_workspace_settings: [
		{
			workspace_id: "ws-1",
			enabled: true,
			mode_draft_reply_enabled: true,
			mode_draft_with_me_enabled: false,
			mode_human_review_preview_enabled: false,
			access_mode: "all_members",
			proactive_draft_enabled: true,
			proactive_draft_delay_seconds: 0,
			proactive_draft_label_filters: [],
			proactive_draft_trigger_mode: "all_inbound",
			proactive_draft_trigger_keywords: [],
			proactive_draft_auto_send_first: false,
		},
	],
	webhook_events: [webhookEvent("wh-1"), webhookEvent("wh-2")],
});

/** Fails the STOP consent write once: after opt-in, before everything else. */
const failKeywordConsentOnce = (fake: ReturnType<typeof createFakeSupabase>) =>
	fake.failOnce(
		"consent_events",
		"insert",
		"connection reset by peer",
		(rows) => rows[0]?.event_type === "opted_out",
	);

const effectCounts = (fake: ReturnType<typeof createFakeSupabase>) => ({
	optIn: fake
		.rows("consent_events")
		.filter((row) => row.event_type === "opted_in").length,
	optOut: fake
		.rows("consent_events")
		.filter((row) => row.event_type === "opted_out").length,
	journeyTriggers: fake
		.rows("outbox_jobs")
		.filter((row) => row.job_type === "journey_trigger").length,
	agentRuns: fake
		.rows("outbox_jobs")
		.filter((row) => row.job_type === "agent.run").length,
	proactiveDrafts: fake
		.rows("outbox_jobs")
		.filter((row) => row.job_type === "connector.proactive_draft").length,
	unsubscribed: fake
		.rows("contacts")
		.filter((row) => row.subscriber_status === "unsubscribed").length,
});

const messageReceivedBroadcasts = () =>
	broadcastEventMock.mock.calls.filter((call) => call[1] === MESSAGE_RECEIVED)
		.length;

describe("processStoredWebhookEventInSupabase — retry after partial failure", () => {
	beforeEach(() => {
		broadcastEventMock.mockReset();
		broadcastEventMock.mockResolvedValue(undefined);
	});
	afterEach(() => {
		delete process.env.WEBHOOK_EFFECT_LEDGER;
		delete process.env.WEBHOOK_EARLY_BROADCAST;
		delete process.env.WEBHOOK_STAGE_TIMING_LOG;
		vi.restoreAllMocks();
	});

	it("flag off (legacy): the retry silently skips every post-insert effect (MSG-06)", async () => {
		const fake = createFakeSupabase(seed());
		failKeywordConsentOnce(fake);
		await expect(
			processStoredWebhookEventInSupabase(fake.admin, "wh-1"),
		).rejects.toThrow(/consent_event/);
		await processStoredWebhookEventInSupabase(fake.admin, "wh-1");
		expect(effectCounts(fake)).toMatchObject({
			optIn: 1,
			optOut: 0, // STOP never recorded
			journeyTriggers: 0,
			agentRuns: 0,
			proactiveDrafts: 0,
			unsubscribed: 0,
		});
		expect(messageReceivedBroadcasts()).toBe(0); // reply only on refresh
	});

	describe("WEBHOOK_EFFECT_LEDGER=true + WEBHOOK_EARLY_BROADCAST=true", () => {
		beforeEach(() => {
			process.env.WEBHOOK_EFFECT_LEDGER = "true";
			process.env.WEBHOOK_EARLY_BROADCAST = "true";
		});

		it("fail mid-way, retry: every effect runs exactly once", async () => {
			const fake = createFakeSupabase(seed());
			failKeywordConsentOnce(fake);

			await expect(
				processStoredWebhookEventInSupabase(fake.admin, "wh-1"),
			).rejects.toThrow(/consent_event/);
			// Broadcast went out right after the insert, before the failure.
			expect(messageReceivedBroadcasts()).toBe(1);
			// The completed opt-in was persisted by the failure path.
			expect(
				fake
					.rows("message_events")
					.filter((row) => row.event_type === "webhook.inbound_effect")
					.map((row) => row.provider_event_id),
			).toEqual([expect.stringMatching(/:consent_opt_in$/)]);

			const retry = await processStoredWebhookEventInSupabase(
				fake.admin,
				"wh-1",
			);
			expect(retry).toMatchObject({
				processedMessages: 1,
				duplicateMessages: 0,
			});
			expect(effectCounts(fake)).toEqual({
				optIn: 1,
				optOut: 1,
				journeyTriggers: 1,
				agentRuns: 1,
				proactiveDrafts: 1,
				unsubscribed: 1,
			});

			// A replay of the same event after success re-runs nothing.
			await processStoredWebhookEventInSupabase(fake.admin, "wh-1");
			expect(effectCounts(fake)).toEqual({
				optIn: 1,
				optOut: 1,
				journeyTriggers: 1,
				agentRuns: 1,
				proactiveDrafts: 1,
				unsubscribed: 1,
			});
			expect(fake.rows("messages")).toHaveLength(1);
		});

		it("a different webhook event carrying the same message stays a duplicate", async () => {
			const fake = createFakeSupabase(seed());
			await processStoredWebhookEventInSupabase(fake.admin, "wh-1");
			const before = effectCounts(fake);
			const broadcastsBefore = messageReceivedBroadcasts();
			const duplicate = await processStoredWebhookEventInSupabase(
				fake.admin,
				"wh-2",
			);
			expect(duplicate).toMatchObject({
				processedMessages: 0,
				duplicateMessages: 1,
			});
			expect(effectCounts(fake)).toEqual(before);
			expect(messageReceivedBroadcasts()).toBe(broadcastsBefore);
		});
	});

	it("logs per-stage timings with ids and counts only (MSG-24)", async () => {
		const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
		const fake = createFakeSupabase(seed());
		await processStoredWebhookEventInSupabase(fake.admin, "wh-1");
		const timingLines = logSpy.mock.calls
			.map((call) => String(call[0]))
			.filter((line) => line.includes('"webhook.process.timing"'));
		expect(timingLines).toHaveLength(1);
		const timing = JSON.parse(timingLines[0] ?? "{}");
		expect(timing).toMatchObject({
			webhook_event_id: "wh-1",
			workspace_id: "ws-1",
			outcome: "ok",
			message_count: 1,
			status_count: 0,
		});
		for (const stage of [
			"load_event",
			"resolve_context",
			"msg.contact",
			"msg.media",
			"msg.insert",
			"msg.consent",
			"msg.gb_draft",
			"statuses",
			"templates",
			"finalize",
		]) {
			expect(timing.stages).toHaveProperty(stage);
		}
		expect(typeof timing.total_ms).toBe("number");
		expect(timingLines[0]).not.toContain(MESSAGE_BODY);
		expect(timingLines[0]).not.toContain("15550001111");

		process.env.WEBHOOK_STAGE_TIMING_LOG = "off";
		logSpy.mockClear();
		await processStoredWebhookEventInSupabase(fake.admin, "wh-2");
		expect(
			logSpy.mock.calls.some((call) =>
				String(call[0]).includes('"webhook.process.timing"'),
			),
		).toBe(false);
	});
});
