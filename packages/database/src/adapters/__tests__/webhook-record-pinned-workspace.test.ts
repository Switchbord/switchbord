// BORD-1131: when Meta webhook ingest passes the workspace whose signing
// secret verified the delivery, storage routes only inside that workspace:
// it resolves the channel there and fails closed (throws → ingest 503 → Meta
// retries) when the payload's phone/WABA routes anywhere else, instead of
// re-resolving to a different workspace.
import { beforeEach, describe, expect, it } from "vitest";
import type { RecordWebhookEventInput } from "../../../types";
import { recordWebhookEventRowInSupabase } from "../webhook";
import { createFakeSupabase } from "./support/fake-supabase";

const V = "ws-victim";
const W = "ws-other";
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
	workspaces: [V, W, A].map((id) => ({
		id,
		slug: id,
		name: id,
		locale: "en-US",
		timezone: "UTC",
		metadata: {},
		created_at: "2026-01-01T00:00:00.000Z",
	})),
	channels: [
		channel("ch-v", V, "pn-v", "waba-shared", "2026-01-02T00:00:00.000Z"),
		channel("ch-w", W, "pn-w", "waba-shared", "2026-01-03T00:00:00.000Z"),
		channel("ch-v-solo", V, "pn-v-solo", "waba-v", "2026-01-04T00:00:00.000Z"),
		channel("ch-a", A, "pn-a", "waba-a", "2026-01-05T00:00:00.000Z"),
		channel("ch-v-dup", V, "pn-dup", "waba-v", "2026-01-06T00:00:00.000Z"),
		channel("ch-w-dup", W, "pn-dup", "waba-w", "2026-01-07T00:00:00.000Z"),
	],
	phone_number_routing: [
		{
			phone_number_id: "pn-v",
			workspace_id: V,
			channel_id: "ch-v",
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
		dedupeKey: `meta:pinned-${counter}`,
		signatureValid: true,
		payload: {},
		...input,
	});
};

describe("recordWebhookEventRowInSupabase with a verified (pinned) workspace", () => {
	beforeEach(() => {
		delete process.env.SELF_HOSTED;
		fake = createFakeSupabase(seed());
	});

	it("phone routed to the pinned workspace → stored there with the routed channel", async () => {
		const row = await record({ workspaceId: V, phoneNumberId: "pn-v" });
		expect(row.workspace_id).toBe(V);
		expect(row.channel_id).toBe("ch-v");
	});

	it("phone routed to another workspace → throws, nothing stored", async () => {
		await expect(
			record({ workspaceId: A, phoneNumberId: "pn-v" }),
		).rejects.toThrow(/different workspace/);
		expect(fake.rows("webhook_events")).toHaveLength(0);
	});

	it("phone whose only active channel is in another workspace → throws, nothing stored", async () => {
		await expect(
			record({ workspaceId: A, phoneNumberId: "pn-w" }),
		).rejects.toThrow(/different workspace/);
		expect(fake.rows("webhook_events")).toHaveLength(0);
	});

	it("phone with active channels in several workspaces → uses the pinned workspace's channel", async () => {
		const row = await record({ workspaceId: V, phoneNumberId: "pn-dup" });
		expect(row.workspace_id).toBe(V);
		expect(row.channel_id).toBe("ch-v-dup");
	});

	it("phone unknown everywhere (hosted) → throws like the unpinned path, nothing stored", async () => {
		await expect(
			record({ workspaceId: A, phoneNumberId: "pn-unknown" }),
		).rejects.toThrow(/could not be resolved/);
		expect(fake.rows("webhook_events")).toHaveLength(0);
	});

	it("phone routing lookup error → throws (never treated as not found)", async () => {
		fake.failOnce("phone_number_routing", "select", "connection reset");
		await expect(
			record({ workspaceId: V, phoneNumberId: "pn-v" }),
		).rejects.toThrow(/connection reset/);
		expect(fake.rows("webhook_events")).toHaveLength(0);
	});

	it("shared WABA (several workspaces) → throws even when the pinned workspace is one of them", async () => {
		await expect(
			record({
				workspaceId: A,
				wabaId: "waba-shared",
				topic: "message_template_status_update",
			}),
		).rejects.toThrow(/WABA webhook routing/);
		await expect(
			record({
				workspaceId: V,
				wabaId: "waba-shared",
				topic: "message_template_status_update",
			}),
		).rejects.toThrow(/WABA webhook routing/);
		expect(fake.rows("webhook_events")).toHaveLength(0);
	});

	it("WABA owned only by the pinned workspace → stored with that workspace's channel", async () => {
		const row = await record({
			workspaceId: V,
			wabaId: "waba-v",
			topic: "message_template_status_update",
		});
		expect(row.workspace_id).toBe(V);
		expect(row.channel_id).toBe("ch-v-dup");
	});

	it("WABA owned by another single workspace → throws, nothing stored", async () => {
		await expect(
			record({
				workspaceId: A,
				wabaId: "waba-v",
				topic: "message_template_status_update",
			}),
		).rejects.toThrow(/WABA webhook routing/);
		expect(fake.rows("webhook_events")).toHaveLength(0);
	});

	it("no phone/WABA → stored under the given workspace (unchanged)", async () => {
		const row = await record({ workspaceId: A, topic: "account_update" });
		expect(row.workspace_id).toBe(A);
	});
});

describe("recordWebhookEventRowInSupabase without a workspace (unchanged)", () => {
	beforeEach(() => {
		delete process.env.SELF_HOSTED;
		fake = createFakeSupabase(seed());
	});

	it("routes a phone through phone_number_routing", async () => {
		const row = await record({ phoneNumberId: "pn-v" });
		expect(row.workspace_id).toBe(V);
		expect(row.channel_id).toBe("ch-v");
	});

	it("still refuses a shared WABA", async () => {
		await expect(
			record({
				wabaId: "waba-shared",
				topic: "message_template_status_update",
			}),
		).rejects.toThrow(/WABA webhook routing/);
		expect(fake.rows("webhook_events")).toHaveLength(0);
	});
});
