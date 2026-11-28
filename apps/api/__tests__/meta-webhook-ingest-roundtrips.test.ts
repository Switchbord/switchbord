// v0.18.210: PostgREST round trips of one verified Meta delivery, end to end.
// The real routing, secret and storage adapters run against the in-memory
// PostgREST stand-in (packages/database fake-supabase); only the vault read
// and the outbox enqueue are stubbed. BORD-1131 routing is unchanged: the
// phone's routing row is still read by ingest and again by pinned storage.
// An untrusted `?w=` id is checked before any secret read (review of #1674).
// Synthetic ids only.
import { createHmac } from "node:crypto";
import { queueOutboxJob } from "@repo/database";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "../app/webhooks/meta/route";

const WS = "0b9c1d2e-3f40-4a5b-8c6d-7e8f90a1b2c3";
// A well-formed id that names no workspace (an attacker-chosen `?w=`).
const BOGUS_WS = "7f6e5d4c-3b2a-4190-8f7e-6d5c4b3a2910";
const PHONE = "1000000000000777";
const UNROUTED_PHONE = "1000000000000888";
const WABA = "2000000000000777";
const SIGNING = "synthetic-signing-value";

type Fake = {
	readonly admin: unknown;
	readonly calls: Array<{ table: string; op: string }>;
	readonly selections: Array<{
		table: string;
		op: string;
		columns: string | undefined;
	}>;
	readonly rows: (table: string) => Array<Record<string, unknown>>;
};

const state = vi.hoisted(() => ({
	fake: undefined as unknown as Fake,
	log: [] as string[],
}));

// The vault RPC: logged, so the test can see it overlap the workspace read.
vi.mock("@repo/database/src/vault-store", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	readWorkspaceSecret: vi.fn(
		async (input: { workspaceId: string; kind: string }) => {
			state.log.push(`vault:${input.kind}`);
			return input.kind === "webhook-signing-secret" && input.workspaceId === WS
				? SIGNING
				: undefined;
		},
	),
}));

vi.mock("@repo/database", async () => {
	type Admin = never;
	const routing = await vi.importActual<
		typeof import("@repo/database/src/adapters/webhook-routing")
	>("@repo/database/src/adapters/webhook-routing");
	const channels = await vi.importActual<
		typeof import("@repo/database/src/adapters/channels")
	>("@repo/database/src/adapters/channels");
	const webhook = await vi.importActual<
		typeof import("@repo/database/src/adapters/webhook")
	>("@repo/database/src/adapters/webhook");
	const { OUTBOX_PRIORITY } = await vi.importActual<
		typeof import("@repo/database/src/outbox-priorities")
	>("@repo/database/src/outbox-priorities");
	const admin = () => state.fake.admin as Admin;
	return {
		OUTBOX_PRIORITY,
		isSingleTenantSelfHosted: vi.fn(async () => false),
		resolveDeploymentMode: vi.fn(async () => "hosted"),
		resolveWorkspaceByVerifyToken: vi.fn(async () => undefined),
		lookupWorkspaceByPhoneNumberId: (id: string) =>
			routing.lookupWorkspaceByPhoneNumberIdInSupabase(admin(), id),
		lookupWorkspaceByWabaId: (id: string) =>
			routing.lookupWorkspaceByWabaIdInSupabase(admin(), id),
		lookupPinnedPhoneRouting: (input: {
			workspaceId: string;
			phoneNumberId: string;
		}) => routing.lookupPinnedPhoneRoutingInSupabase(admin(), input),
		listActiveWorkspacesOwningWabas: (ids: readonly string[]) =>
			routing.listActiveWorkspacesOwningWabasInSupabase(admin(), ids),
		resolveWorkspaceSecret: (
			kind: "webhook-signing-secret" | "meta-verify-token",
			workspaceId: string,
			options: { workspaceIdFromRow?: boolean } = {},
		) =>
			channels.resolveWorkspaceSecretInSupabase(admin(), {
				kind,
				workspaceId,
				workspaceIdFromRow: options.workspaceIdFromRow,
			}),
		recordWebhookEvent: (
			input: Parameters<typeof webhook.recordWebhookEventInSupabase>[1],
		) => webhook.recordWebhookEventInSupabase(admin(), input),
		queueOutboxJob: vi.fn(async () => ({ id: "outbox-job-1" })),
	};
});

const seed = () => ({
	workspaces: [
		{
			id: WS,
			slug: "synthetic",
			name: "Synthetic",
			locale: "en-US",
			timezone: "UTC",
			metadata: { activeChannelId: "ch-1" },
		},
	],
	channels: [
		{
			id: "ch-1",
			workspace_id: WS,
			provider: "meta_whatsapp_cloud",
			phone_number_id: PHONE,
			waba_id: WABA,
			is_active: true,
			created_at: "2026-01-01T00:00:00.000Z",
		},
	],
	phone_number_routing: [
		{
			phone_number_id: PHONE,
			workspace_id: WS,
			channel_id: "ch-1",
			is_active: true,
		},
	],
	webhook_events: [],
});

const delivery = (phoneNumberId: string) =>
	JSON.stringify({
		object: "whatsapp_business_account",
		entry: [
			{
				id: WABA,
				changes: [
					{
						field: "messages",
						value: {
							messaging_product: "whatsapp",
							metadata: {
								display_phone_number: "15550100777",
								phone_number_id: phoneNumberId,
							},
							messages: [
								{
									from: "15550100199",
									id: "wamid.synthetic-roundtrips",
									timestamp: "1763460000",
									type: "text",
									text: { body: "synthetic" },
								},
							],
						},
					},
				],
			},
		],
	});

const post = (body = delivery(PHONE), hint = WS, secret = SIGNING) =>
	POST(
		new Request(`http://localhost/webhooks/meta?w=${hint}`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
			},
			body,
		}),
	);

const vaultReads = () =>
	state.log.filter((entry) => entry.startsWith("vault:"));

beforeEach(async () => {
	delete process.env.SELF_HOSTED;
	const { createFakeSupabase } = await vi.importActual<
		typeof import("@repo/database/src/adapters/__tests__/support/fake-supabase")
	>("@repo/database/src/adapters/__tests__/support/fake-supabase");
	const fake = createFakeSupabase(seed());
	const from = fake.admin.from;
	fake.admin.from = (table: string) => {
		state.log.push(`from:${table}`);
		const query = from(table);
		const single = query.single.bind(query);
		query.single = async () => {
			const result = await single();
			state.log.push(`done:${table}`);
			return result;
		};
		return query;
	};
	state.fake = fake as unknown as Fake;
	state.log.length = 0;
	vi.mocked(queueOutboxJob).mockClear();
});

describe("POST /webhooks/meta, verified delivery for a routed phone", () => {
	it("is stored and queued with 6 PostgREST reads/writes, the workspace read id-only and beside the vault read", async () => {
		const response = await post();
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			accepted: true,
			signatureValid: true,
			outboxJobId: "outbox-job-1",
		});
		expect(queueOutboxJob).toHaveBeenCalledWith(
			expect.objectContaining({ workspaceId: WS }),
		);

		// Before: phone_number_routing, workspaces (6 columns), then the vault
		// read, webhook_events, phone_number_routing, workspaces (metadata),
		// channels (19 columns), webhook_events: 7 calls + the vault read, all
		// sequential (8 waves). Now 6 calls + the vault read in 6 waves.
		expect(state.fake.selections).toEqual([
			{
				table: "phone_number_routing",
				op: "select",
				columns: "workspace_id",
			},
			{ table: "workspaces", op: "select", columns: "id" },
			expect.objectContaining({ table: "webhook_events", op: "select" }),
			{
				table: "phone_number_routing",
				op: "select",
				columns: "workspace_id, channel_id",
			},
			{ table: "channels", op: "select", columns: "id" },
			expect.objectContaining({ table: "webhook_events", op: "upsert" }),
		]);
		// Storage no longer reads workspaces; the one read left is the secret
		// resolver's existence check, issued before the vault read returns.
		expect(
			state.fake.calls.filter((call) => call.table === "workspaces"),
		).toHaveLength(1);
		expect(state.log.slice(1, 4)).toEqual([
			"from:workspaces",
			"vault:webhook-signing-secret",
			"done:workspaces",
		]);
		expect(state.fake.rows("webhook_events")).toEqual([
			expect.objectContaining({ workspace_id: WS, channel_id: "ch-1" }),
		]);
	});
});

describe("an untrusted `?w=` id that names no workspace", () => {
	it("GET verify: the workspace check fails before any secret read", async () => {
		const request = new Request(
			`http://localhost/webhooks/meta?hub.mode=subscribe&hub.verify_token=guess&hub.challenge=123&w=${BOGUS_WS}`,
		);
		// Unchanged: a missing hinted workspace throws (as on main).
		await expect(GET(request)).rejects.toBeInstanceOf(TypeError);
		expect(state.log).toEqual(["from:workspaces", "done:workspaces"]);
		expect(vaultReads()).toEqual([]);
	});

	it("POST for an unrouted phone: the workspace check fails before any secret read", async () => {
		const response = await post(
			delivery(UNROUTED_PHONE),
			BOGUS_WS,
			"attacker-chosen-signing-value",
		);
		expect(response.status).toBe(503);
		expect(state.log.slice(0, 5)).toEqual([
			"from:phone_number_routing",
			"from:channels",
			"from:workspaces",
			"done:workspaces",
			"from:webhook_events",
		]);
		expect(vaultReads()).toEqual([]);
		expect(queueOutboxJob).not.toHaveBeenCalled();
	});
});
