// BORD-1131 (review of #1654): storage of a verified Meta delivery pinned to
// the workspace whose secret verified it. One batch can carry a phone (a
// messages/status change) and a WABA (a template-lifecycle change). Both must
// route inside the pinned workspace; otherwise storage throws (ingest answers
// a retriable 503) and stores nothing.
import { beforeEach, describe, expect, it } from "vitest";
import type { RecordWebhookEventInput } from "../../../types";
import { recordWebhookEventRowInSupabase } from "../webhook";
import { createFakeSupabase } from "./support/fake-supabase";

const V = "ws-victim";
const A = "ws-attacker";

const channel = (
	id: string,
	workspaceId: string,
	phoneNumberId: string,
	wabaId: string,
	createdAt: string,
) => ({
	id,
	workspace_id: workspaceId,
	provider: "meta_whatsapp_cloud",
	phone_number_id: phoneNumberId,
	waba_id: wabaId,
	is_active: true,
	created_at: createdAt,
});

const seed = () => ({
	workspaces: [V, A].map((id) => ({
		id,
		slug: id,
		name: id,
		locale: "en-US",
		timezone: "UTC",
		metadata: {},
		created_at: "2026-01-01T00:00:00.000Z",
	})),
	channels: [
		channel("ch-v", V, "pn-v", "waba-v", "2026-01-02T00:00:00.000Z"),
		channel("ch-a", A, "pn-a", "waba-a", "2026-01-03T00:00:00.000Z"),
		// A legacy phone of V with no phone_number_routing row.
		channel(
			"ch-v-legacy",
			V,
			"pn-v-legacy",
			"waba-v",
			"2026-01-04T00:00:00.000Z",
		),
	],
	phone_number_routing: [
		{
			phone_number_id: "pn-v",
			workspace_id: V,
			channel_id: "ch-v",
			is_active: true,
		},
		{
			phone_number_id: "pn-a",
			workspace_id: A,
			channel_id: "ch-a",
			is_active: true,
		},
	],
	webhook_events: [],
});

let fake: ReturnType<typeof createFakeSupabase>;
let counter = 0;

const record = (input: Partial<RecordWebhookEventInput>) => {
	counter += 1;
	return recordWebhookEventRowInSupabase(fake.admin, {
		source: "meta",
		topic: "messages",
		dedupeKey: `meta:mixed-${counter}`,
		signatureValid: true,
		payload: {},
		...input,
	});
};

describe("recordWebhookEventRowInSupabase: pinned mixed batch (phone + WABA)", () => {
	beforeEach(() => {
		delete process.env.SELF_HOSTED;
		fake = createFakeSupabase(seed());
	});

	it("A's phone + template entry for V's WABA, pinned to A → refused, nothing stored", async () => {
		await expect(
			record({ workspaceId: A, phoneNumberId: "pn-a", wabaId: "waba-v" }),
		).rejects.toThrow(/different workspace/);
		expect(fake.rows("webhook_events")).toHaveLength(0);
	});

	it("phone registered nowhere + V's WABA, pinned to A → refused, nothing stored", async () => {
		await expect(
			record({ workspaceId: A, phoneNumberId: "pn-unknown", wabaId: "waba-v" }),
		).rejects.toThrow(/different workspace/);
		expect(fake.rows("webhook_events")).toHaveLength(0);
	});

	it("V's phone (routing row) + A's WABA, pinned to A → refused, nothing stored", async () => {
		await expect(
			record({ workspaceId: A, phoneNumberId: "pn-v", wabaId: "waba-a" }),
		).rejects.toThrow(/phone_number_id routes to a different workspace/);
		expect(fake.rows("webhook_events")).toHaveLength(0);
	});

	it("V's phone (channel only, no routing row) + A's WABA, pinned to A → refused, nothing stored", async () => {
		await expect(
			record({
				workspaceId: A,
				phoneNumberId: "pn-v-legacy",
				wabaId: "waba-a",
			}),
		).rejects.toThrow(/phone_number_id routes to a different workspace/);
		expect(fake.rows("webhook_events")).toHaveLength(0);
	});

	it("hosted: phone registered nowhere + A's WABA, pinned to A → refused, as a pinned unknown phone alone", async () => {
		await expect(
			record({ workspaceId: A, phoneNumberId: "pn-unknown", wabaId: "waba-a" }),
		).rejects.toThrow(/could not be resolved/);
		expect(fake.rows("webhook_events")).toHaveLength(0);
	});

	it("self-hosted: phone registered nowhere + A's WABA, pinned to A → stored under A on the WABA's channel", async () => {
		process.env.SELF_HOSTED = "true";
		try {
			const row = await record({
				workspaceId: A,
				phoneNumberId: "pn-unknown",
				wabaId: "waba-a",
			});
			expect(row.workspace_id).toBe(A);
			expect(row.channel_id).toBe("ch-a");
		} finally {
			delete process.env.SELF_HOSTED;
		}
	});

	it("A's phone + A's WABA, pinned to A → stored under A on the WABA's channel (control)", async () => {
		const row = await record({
			workspaceId: A,
			phoneNumberId: "pn-a",
			wabaId: "waba-a",
		});
		expect(row.workspace_id).toBe(A);
		expect(row.channel_id).toBe("ch-a");
		expect(fake.rows("webhook_events")).toHaveLength(1);
	});
});
