// Re-review R1 (#1669): API ingest checks every phone of a verified delivery
// with the same rule pinned storage applies (readPinnedPhoneRouting). A phone
// that two workspaces' active channels carry, with no routing row (numbers
// the BORD-720 backfill left unrouted), belongs to each of them for its own
// deliveries; the tri-state lookup calls it ambiguous (not_found). Synthetic
// ids only.
import { describe, expect, it } from "vitest";
import {
	lookupPinnedPhoneRoutingInSupabase,
	lookupWorkspaceByPhoneNumberIdInSupabase,
	readPinnedPhoneRouting,
} from "../webhook-routing";
import { createFakeSupabase } from "./support/fake-supabase";

const ROUTED = "1000000000000101";
const SHARED_LEGACY = "1000000000000404";
const OTHERS_ONLY = "1000000000000505";
const NOWHERE = "1000000000000606";

const channel = (id: string, workspaceId: string, phoneNumberId: string) => ({
	id,
	workspace_id: workspaceId,
	provider: "meta_whatsapp_cloud",
	phone_number_id: phoneNumberId,
	is_active: true,
	created_at: "2026-11-01T00:00:00.000Z",
});

const fake = () =>
	createFakeSupabase({
		phone_number_routing: [
			{
				phone_number_id: ROUTED,
				workspace_id: "ws-a",
				channel_id: "ch-a1",
				is_active: true,
			},
		],
		channels: [
			channel("ch-a1", "ws-a", ROUTED),
			channel("ch-b1", "ws-b", ROUTED),
			channel("ch-a2", "ws-a", SHARED_LEGACY),
			channel("ch-b2", "ws-b", SHARED_LEGACY),
			channel("ch-b3", "ws-b", OTHERS_ONLY),
		],
	});

describe("readPinnedPhoneRouting (storage's rule, shared with ingest)", () => {
	it("the routing row decides when there is one", async () => {
		const { admin } = fake();
		await expect(
			readPinnedPhoneRouting(admin, {
				workspaceId: "ws-a",
				phoneNumberId: ROUTED,
			}),
		).resolves.toEqual({ kind: "owned", channelId: "ch-a1" });
		await expect(
			readPinnedPhoneRouting(admin, {
				workspaceId: "ws-b",
				phoneNumberId: ROUTED,
			}),
		).resolves.toEqual({ kind: "foreign" });
	});

	it("R1: without a route, the workspace's own active channel wins even if another has one", async () => {
		const { admin } = fake();
		await expect(
			lookupWorkspaceByPhoneNumberIdInSupabase(admin, SHARED_LEGACY),
		).resolves.toEqual({ kind: "not_found" });
		await expect(
			readPinnedPhoneRouting(admin, {
				workspaceId: "ws-a",
				phoneNumberId: SHARED_LEGACY,
			}),
		).resolves.toEqual({ kind: "owned", channelId: "ch-a2" });
	});

	it("another workspace's channel alone is foreign; no channel anywhere is unknown", async () => {
		const { admin } = fake();
		await expect(
			readPinnedPhoneRouting(admin, {
				workspaceId: "ws-a",
				phoneNumberId: OTHERS_ONLY,
			}),
		).resolves.toEqual({ kind: "foreign" });
		await expect(
			readPinnedPhoneRouting(admin, {
				workspaceId: "ws-a",
				phoneNumberId: NOWHERE,
			}),
		).resolves.toEqual({ kind: "unknown" });
	});

	it("a failed lookup is `error` for ingest, never a pass", async () => {
		const store = fake();
		store.failOnce("phone_number_routing", "select", "connection reset");
		await expect(
			lookupPinnedPhoneRoutingInSupabase(store.admin, {
				workspaceId: "ws-a",
				phoneNumberId: ROUTED,
			}),
		).resolves.toEqual({ kind: "error" });
	});
});
