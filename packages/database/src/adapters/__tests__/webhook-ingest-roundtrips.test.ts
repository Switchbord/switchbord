// v0.18.210: Meta webhook ingest stores every delivery with
// recordWebhookEventInSupabase. The routed channel is checked with an id-only
// channels read (no workspaces.metadata read, no full channel row), and
// webhook_events is read back without raw_body, request_headers or
// signature_header. Routing (BORD-1131) is unchanged: see
// webhook-record-pinned-workspace.test.ts. Synthetic ids only.
import { beforeEach, describe, expect, it } from "vitest";
import type { RecordWebhookEventInput } from "../../../types";
import { WORKSPACE_CHANNEL_NOT_FOUND_ERROR } from "../channels";
import {
	recordWebhookEventInSupabase,
	WEBHOOK_EVENT_RETURN_COLUMNS,
} from "../webhook";
import { resolveWorkspaceContext } from "../workspaces";
import { createFakeSupabase } from "./support/fake-supabase";

const WS = "ws-routed";
const OTHER = "ws-other";

const seed = () => ({
	workspaces: [WS, OTHER].map((id) => ({
		id,
		slug: id,
		name: id,
		locale: "en-US",
		timezone: "UTC",
		metadata: { activeChannelId: "ch-routed" },
		created_at: "2026-01-01T00:00:00.000Z",
	})),
	channels: [
		{
			id: "ch-routed",
			workspace_id: WS,
			provider: "meta_whatsapp_cloud",
			phone_number_id: "pn-routed",
			waba_id: "waba-routed",
			is_active: true,
			created_at: "2026-01-02T00:00:00.000Z",
		},
		{
			id: "ch-inactive",
			workspace_id: WS,
			provider: "meta_whatsapp_cloud",
			phone_number_id: "pn-inactive",
			waba_id: "waba-routed",
			is_active: false,
			created_at: "2026-01-03T00:00:00.000Z",
		},
		{
			id: "ch-other",
			workspace_id: OTHER,
			provider: "meta_whatsapp_cloud",
			phone_number_id: "pn-other",
			waba_id: "waba-other",
			is_active: true,
			created_at: "2026-01-04T00:00:00.000Z",
		},
	],
	phone_number_routing: [
		{
			phone_number_id: "pn-routed",
			workspace_id: WS,
			channel_id: "ch-routed",
			is_active: true,
		},
	],
	webhook_events: [],
});

let fake: ReturnType<typeof createFakeSupabase>;

// What apps/api/lib/meta-webhook.ts passes for a verified delivery.
const verifiedDelivery = (
	overrides: Partial<RecordWebhookEventInput> = {},
): RecordWebhookEventInput => ({
	source: "meta",
	topic: "messages",
	dedupeKey: "meta:body-hash-1",
	signatureHeader: "sha256=synthetic",
	signatureValid: true,
	requestHeaders: { "x-hub-signature-256": "sha256=synthetic" },
	rawBody: '{"object":"whatsapp_business_account","entry":[]}',
	payload: { object: "whatsapp_business_account", entry: [] },
	workspaceId: WS,
	phoneNumberId: "pn-routed",
	traceId: "trace-1",
	...overrides,
});

const NOT_READ_BACK = ["raw_body", "request_headers", "signature_header"];

beforeEach(() => {
	delete process.env.SELF_HOSTED;
	fake = createFakeSupabase(seed());
});

describe("recordWebhookEventInSupabase (Meta webhook ingest storage)", () => {
	it("stores a verified delivery in 4 PostgREST calls, none on workspaces", async () => {
		const event = await recordWebhookEventInSupabase(
			fake.admin,
			verifiedDelivery(),
		);

		// Before: webhook_events, phone_number_routing, workspaces (metadata),
		// channels (19 columns), webhook_events = 5 sequential calls.
		expect(fake.calls).toEqual([
			{ table: "webhook_events", op: "select" },
			{ table: "phone_number_routing", op: "select" },
			{ table: "channels", op: "select" },
			{ table: "webhook_events", op: "upsert" },
		]);
		expect(fake.calls.map((call) => call.table)).not.toContain("workspaces");
		expect(fake.selections[2]).toEqual({
			table: "channels",
			op: "select",
			columns: "id",
		});
		// Routing and the stored row are unchanged.
		expect(event).toMatchObject({
			source: "meta",
			topic: "messages",
			signatureValid: true,
			workspace_id: WS,
		});
		expect(fake.rows("webhook_events")).toEqual([
			expect.objectContaining({
				workspace_id: WS,
				channel_id: "ch-routed",
				raw_body: '{"object":"whatsapp_business_account","entry":[]}',
				request_headers: { "x-hub-signature-256": "sha256=synthetic" },
				signature_header: "sha256=synthetic",
			}),
		]);
	});

	it("reads webhook_events back without raw_body, request_headers or signature_header", async () => {
		await recordWebhookEventInSupabase(
			fake.admin,
			verifiedDelivery({ deliveryId: "delivery-1" }),
		);
		// A Meta retry of the same delivery returns the stored row.
		const retry = await recordWebhookEventInSupabase(
			fake.admin,
			verifiedDelivery({ deliveryId: "delivery-1" }),
		);
		expect(retry.workspace_id).toBe(WS);

		const webhookReads = fake.selections.filter(
			(entry) => entry.table === "webhook_events",
		);
		// by delivery id, by dedupe key, insert; then the retry's delivery-id hit.
		expect(webhookReads.map((entry) => entry.op)).toEqual([
			"select",
			"select",
			"upsert",
			"select",
		]);
		for (const entry of webhookReads) {
			expect(entry.columns).toBe(WEBHOOK_EVENT_RETURN_COLUMNS);
		}
		const returned = WEBHOOK_EVENT_RETURN_COLUMNS.split(",").map((column) =>
			column.trim(),
		);
		expect(returned).not.toContain("*");
		for (const column of NOT_READ_BACK) {
			expect(returned).not.toContain(column);
		}
	});

	it("dedupe-key race: the winning row is re-read with the same columns", async () => {
		const winner = {
			id: "webhook-winner",
			workspace_id: WS,
			channel_id: "ch-routed",
			source: "meta",
			dedupe_key: "meta:body-hash-1",
			signature_valid: true,
			payload: {},
			received_at: "2026-11-16T10:00:00.000Z",
		};
		// A concurrent retry commits after this call's lookup missed: the
		// routing read runs in between, so the winner lands there.
		fake.failOnce("phone_number_routing", "select", "unused", () => {
			fake.rows("webhook_events").push({ ...winner });
			return false;
		});
		const event = await recordWebhookEventInSupabase(
			fake.admin,
			verifiedDelivery(),
		);

		expect(event.id).toBe("webhook-winner");
		expect(fake.rows("webhook_events")).toHaveLength(1);
		const webhookReads = fake.selections.filter(
			(entry) => entry.table === "webhook_events",
		);
		expect(webhookReads.map((entry) => entry.op)).toEqual([
			"select",
			"upsert",
			"select",
		]);
		for (const entry of webhookReads) {
			expect(entry.columns).toBe(WEBHOOK_EVENT_RETURN_COLUMNS);
		}
	});
});

describe("resolveWorkspaceContext with an explicit channel", () => {
	it("checks the channel with one id-only read, no workspaces read", async () => {
		await expect(
			resolveWorkspaceContext(fake.admin, {
				workspaceId: WS,
				channelId: "ch-routed",
			}),
		).resolves.toEqual({ workspaceId: WS, channelId: "ch-routed" });
		expect(fake.selections).toEqual([
			{ table: "channels", op: "select", columns: "id" },
		]);
	});

	it.each([
		["another workspace's channel", "ch-other"],
		["an inactive channel", "ch-inactive"],
		["an unknown channel", "ch-unknown"],
	])("throws the not-found error for %s", async (_label, channelId) => {
		await expect(
			resolveWorkspaceContext(fake.admin, { workspaceId: WS, channelId }),
		).rejects.toThrow(WORKSPACE_CHANNEL_NOT_FOUND_ERROR);
	});

	it("throws on a failed channel read (never treated as not found)", async () => {
		fake.failOnce("channels", "select", "connection reset");
		await expect(
			resolveWorkspaceContext(fake.admin, {
				workspaceId: WS,
				channelId: "ch-routed",
			}),
		).rejects.toThrow("resolve explicit channel: connection reset");
	});

	it("without a channel id, still reads nothing", async () => {
		await expect(
			resolveWorkspaceContext(fake.admin, { workspaceId: WS }),
		).resolves.toEqual({ workspaceId: WS, channelId: "" });
		expect(fake.calls).toEqual([]);
	});
});
