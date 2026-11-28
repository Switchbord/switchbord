import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "../../types";

const { listWorkspaceSecretBindings } = vi.hoisted(() => ({
	listWorkspaceSecretBindings: vi.fn(),
}));
vi.mock("../vault-store", () => ({
	listWorkspaceSecretBindings,
	readWorkspaceSecret: vi.fn(),
	storeWorkspaceSecret: vi.fn(),
	updateWorkspaceSecretValidation: vi.fn(),
}));

import { readMetaAdsCredentialStateInSupabase } from "./meta-ads-credentials";

// Synthetic identifiers only.
const WORKSPACE = "workspace-ads-state";

const fakeAdmin = (row: unknown, error: unknown = null) => {
	const calls: Array<[string, ...unknown[]]> = [];
	const query = {
		select: (...args: unknown[]) => {
			calls.push(["select", ...args]);
			return query;
		},
		eq: (...args: unknown[]) => {
			calls.push(["eq", ...args]);
			return query;
		},
		not: (...args: unknown[]) => {
			calls.push(["not", ...args]);
			return query;
		},
		order: () => query,
		limit: () => query,
		maybeSingle: async () => ({ data: row, error }),
	};
	const admin = {
		from: (table: string) => {
			calls.push(["from", table]);
			return query;
		},
	} as unknown as SupabaseClient<Database>;
	return { admin, calls };
};

beforeEach(() => {
	listWorkspaceSecretBindings.mockReset();
});

describe("readMetaAdsCredentialStateInSupabase", () => {
	it("returns the saved ad account and the dedicated token's hint and validation", async () => {
		listWorkspaceSecretBindings.mockResolvedValue([
			{
				kind: "meta-ads-token",
				maskedHint: "••••ads1",
				validationStatus: "valid",
			},
			{
				kind: "meta-access-token",
				maskedHint: "••••wa01",
				validationStatus: "valid",
			},
		]);
		const { admin, calls } = fakeAdmin({
			id: "channel-1",
			meta_ad_account_id: "act_1000000000000001",
		});

		const state = await readMetaAdsCredentialStateInSupabase(admin, WORKSPACE);

		expect(state).toEqual({
			adAccountId: "act_1000000000000001",
			maskedHint: "••••ads1",
			tokenSource: "meta-ads-token",
			validationStatus: "valid",
		});
		expect(calls).toContainEqual(["eq", "workspace_id", WORKSPACE]);
		expect(calls).toContainEqual(["not", "meta_ad_account_id", "is", null]);
		expect(listWorkspaceSecretBindings).toHaveBeenCalledWith(WORKSPACE);
	});

	it("reports reuse of the WhatsApp token when only that token is stored", async () => {
		listWorkspaceSecretBindings.mockResolvedValue([
			{
				kind: "meta-access-token",
				maskedHint: "••••wa01",
				validationStatus: "unknown",
			},
		]);
		const { admin } = fakeAdmin({
			id: "channel-1",
			meta_ad_account_id: "act_1000000000000002",
		});

		expect(
			await readMetaAdsCredentialStateInSupabase(admin, WORKSPACE),
		).toEqual({
			adAccountId: "act_1000000000000002",
			maskedHint: "••••wa01",
			tokenSource: "meta-access-token",
			validationStatus: null,
		});
	});

	it("returns an empty state when nothing is saved and ignores malformed ids", async () => {
		listWorkspaceSecretBindings.mockResolvedValue([]);
		expect(
			await readMetaAdsCredentialStateInSupabase(
				fakeAdmin(null).admin,
				WORKSPACE,
			),
		).toEqual({
			adAccountId: null,
			maskedHint: null,
			tokenSource: "none",
			validationStatus: null,
		});
		expect(
			(
				await readMetaAdsCredentialStateInSupabase(
					fakeAdmin({ id: "c", meta_ad_account_id: "not-an-ad-account" }).admin,
					WORKSPACE,
				)
			).adAccountId,
		).toBeNull();
	});

	it("surfaces a lookup error instead of reporting an empty state", async () => {
		await expect(
			readMetaAdsCredentialStateInSupabase(
				fakeAdmin(null, { message: "synthetic failure" }).admin,
				WORKSPACE,
			),
		).rejects.toThrow("read ad account: synthetic failure");
	});
});
