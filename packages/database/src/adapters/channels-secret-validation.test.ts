import { resolveProviderApiVersion } from "@repo/whatsapp";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Database } from "../../types";
import { validateWorkspaceSecretsInSupabase } from "./channels";

const { readWorkspaceSecret, updateWorkspaceSecretValidation, getOverview } =
	vi.hoisted(() => ({
		readWorkspaceSecret: vi.fn(({ kind }) =>
			Promise.resolve(
				kind === "meta-access-token" ? "synthetic-token" : undefined,
			),
		),
		updateWorkspaceSecretValidation: vi.fn(),
		getOverview: vi.fn(() => ({ channel: null })),
	}));
vi.mock("../vault-store", () => ({
	readWorkspaceSecret,
	updateWorkspaceSecretValidation,
}));
vi.mock("./workspaces", () => ({
	getSettingsOverviewFromSupabase: getOverview,
}));

const workspaceId = "workspace-test";
const phoneId = "1000000000000001";
const fakeAdmin = (phoneNumberId: string | null) => {
	const auditInsert = vi.fn().mockResolvedValue({ error: null });
	const from = (table: string) => {
		if (table === "audit_logs") return { insert: auditInsert };
		const result = (data: unknown) => ({ data, error: null });
		const query = {
			select: () => query,
			eq: () => query,
			order: () => query,
			limit: () => query,
			maybeSingle: () =>
				result(phoneNumberId === null ? null : { id: "channel-1" }),
			single: () => {
				if (table === "workspaces")
					return result({ id: workspaceId, metadata: {} });
				if (table === "channels")
					return result({ phone_number_id: phoneNumberId });
				throw new Error(`unexpected table: ${table}`);
			},
		};
		return query;
	};
	return {
		admin: { from } as unknown as SupabaseClient<Database>,
		auditInsert,
	};
};

afterEach(() => {
	vi.unstubAllGlobals();
	vi.clearAllMocks();
});

describe("Settings Meta token validation", () => {
	it.each([
		null,
		"",
		"   ",
		"placeholder",
	])("does not request a phone node or write a token verdict for %j", async (id) => {
		const { admin, auditInsert } = fakeAdmin(id);
		const fetchMock = vi.fn(async () =>
			Response.json({ error: { code: 100 } }, { status: 400 }),
		);
		vi.stubGlobal("fetch", fetchMock);

		expect(
			await validateWorkspaceSecretsInSupabase(admin, workspaceId),
		).toEqual({ channel: null });
		expect(fetchMock).not.toHaveBeenCalled();
		expect(
			updateWorkspaceSecretValidation.mock.calls.map(([input]) => input.kind),
		).toEqual(["webhook-signing-secret", "meta-verify-token"]);
		expect(auditInsert).toHaveBeenCalledOnce();
	});

	it.each([
		[200, "valid"],
		[400, "invalid"],
	] as const)("records the provider verdict for a configured phone (HTTP %i)", async (status, validationStatus) => {
		const { admin } = fakeAdmin(phoneId);
		const fetchMock = vi.fn(async () =>
			Response.json(status === 200 ? {} : { error: { code: 190 } }, { status }),
		);
		vi.stubGlobal("fetch", fetchMock);

		await validateWorkspaceSecretsInSupabase(admin, workspaceId);
		expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
			`https://graph.facebook.com/${resolveProviderApiVersion()}/${phoneId}?fields=verified_name,display_phone_number`,
			{
				headers: { Authorization: "Bearer synthetic-token" },
				cache: "no-store",
			},
		);
		expect(updateWorkspaceSecretValidation).toHaveBeenCalledWith(
			expect.objectContaining({
				kind: "meta-access-token",
				workspaceId,
				validationStatus,
			}),
		);
	});
});
