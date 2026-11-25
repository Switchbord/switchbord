// BORD-1131: the Meta webhook routing lookups must tell a failed lookup apart
// from "no workspace owns this phone/WABA"; ingest falls back to the untrusted
// `?w=` hint only on not-found, never on error.
import { describe, expect, it } from "vitest";
import {
	lookupWorkspaceByPhoneNumberIdInSupabase,
	lookupWorkspaceByWabaIdInSupabase,
} from "../webhook-routing";
import { createFakeSupabase } from "./support/fake-supabase";

const channel = (
	id: string,
	workspaceId: string,
	phoneNumberId: string,
	wabaId: string,
	overrides: Record<string, unknown> = {},
) => ({
	id,
	workspace_id: workspaceId,
	provider: "meta_whatsapp_cloud",
	phone_number_id: phoneNumberId,
	waba_id: wabaId,
	is_active: true,
	created_at: `2026-01-0${id.length % 9}T00:00:00.000Z`,
	...overrides,
});

const seed = () => ({
	phone_number_routing: [
		{
			phone_number_id: "pn-routed",
			workspace_id: "ws-routed",
			channel_id: "ch-routed",
			is_active: true,
		},
		{
			phone_number_id: "pn-retired",
			workspace_id: "ws-retired",
			channel_id: "ch-retired",
			is_active: false,
		},
	],
	channels: [
		channel("ch-1", "ws-1", "pn-1", "waba-1"),
		channel("ch-2", "ws-1", "pn-2", "waba-1"),
		channel("ch-dup-a", "ws-a", "pn-dup", "waba-a"),
		channel("ch-dup-b", "ws-b", "pn-dup", "waba-b"),
		channel("ch-shared-x", "ws-x", "pn-x", "waba-shared"),
		channel("ch-shared-y", "ws-y", "pn-y", "waba-shared"),
		channel("ch-off", "ws-off", "pn-off", "waba-off", { is_active: false }),
	],
});

const throwingAdmin = {
	from: () => {
		throw new Error("fetch failed");
	},
	// biome-ignore lint/suspicious/noExplicitAny: structural stand-in for SupabaseClient<Database>.
} as any;

describe("lookupWorkspaceByPhoneNumberIdInSupabase", () => {
	it("returns the routed workspace", async () => {
		const { admin } = createFakeSupabase(seed());
		await expect(
			lookupWorkspaceByPhoneNumberIdInSupabase(admin, "pn-routed"),
		).resolves.toEqual({ kind: "found", workspaceId: "ws-routed" });
	});

	it("falls back to the single active Meta channel", async () => {
		const { admin } = createFakeSupabase(seed());
		await expect(
			lookupWorkspaceByPhoneNumberIdInSupabase(admin, "pn-1"),
		).resolves.toEqual({ kind: "found", workspaceId: "ws-1" });
	});

	it("reports a routing query error as error, not not_found", async () => {
		const fake = createFakeSupabase(seed());
		fake.failOnce("phone_number_routing", "select", "connection reset");
		await expect(
			lookupWorkspaceByPhoneNumberIdInSupabase(fake.admin, "pn-1"),
		).resolves.toEqual({ kind: "error" });
	});

	it("reports a channels query error as error, not not_found", async () => {
		const fake = createFakeSupabase(seed());
		fake.failOnce("channels", "select", "connection reset");
		await expect(
			lookupWorkspaceByPhoneNumberIdInSupabase(fake.admin, "pn-1"),
		).resolves.toEqual({ kind: "error" });
	});

	it("reports a thrown client error as error", async () => {
		await expect(
			lookupWorkspaceByPhoneNumberIdInSupabase(throwingAdmin, "pn-1"),
		).resolves.toEqual({ kind: "error" });
	});

	it("is not_found when active channels span several workspaces", async () => {
		const { admin } = createFakeSupabase(seed());
		await expect(
			lookupWorkspaceByPhoneNumberIdInSupabase(admin, "pn-dup"),
		).resolves.toEqual({ kind: "not_found" });
	});

	it("is not_found for unknown or inactive phone numbers", async () => {
		const { admin } = createFakeSupabase(seed());
		await expect(
			lookupWorkspaceByPhoneNumberIdInSupabase(admin, "pn-unknown"),
		).resolves.toEqual({ kind: "not_found" });
		await expect(
			lookupWorkspaceByPhoneNumberIdInSupabase(admin, "pn-off"),
		).resolves.toEqual({ kind: "not_found" });
		await expect(
			lookupWorkspaceByPhoneNumberIdInSupabase(admin, "pn-retired"),
		).resolves.toEqual({ kind: "not_found" });
	});
});

describe("lookupWorkspaceByWabaIdInSupabase", () => {
	it("returns the workspace when every active channel of the WABA is in it", async () => {
		const { admin } = createFakeSupabase(seed());
		await expect(
			lookupWorkspaceByWabaIdInSupabase(admin, "waba-1"),
		).resolves.toEqual({ kind: "found", workspaceId: "ws-1" });
	});

	it("is not_found for a WABA shared by several workspaces", async () => {
		const { admin } = createFakeSupabase(seed());
		await expect(
			lookupWorkspaceByWabaIdInSupabase(admin, "waba-shared"),
		).resolves.toEqual({ kind: "not_found" });
	});

	it("is not_found for unknown or inactive WABAs", async () => {
		const { admin } = createFakeSupabase(seed());
		await expect(
			lookupWorkspaceByWabaIdInSupabase(admin, "waba-unknown"),
		).resolves.toEqual({ kind: "not_found" });
		await expect(
			lookupWorkspaceByWabaIdInSupabase(admin, "waba-off"),
		).resolves.toEqual({ kind: "not_found" });
	});

	it("reports a query error or a thrown client error as error", async () => {
		const fake = createFakeSupabase(seed());
		fake.failOnce("channels", "select", "connection reset");
		await expect(
			lookupWorkspaceByWabaIdInSupabase(fake.admin, "waba-1"),
		).resolves.toEqual({ kind: "error" });
		await expect(
			lookupWorkspaceByWabaIdInSupabase(throwingAdmin, "waba-1"),
		).resolves.toEqual({ kind: "error" });
	});
});
