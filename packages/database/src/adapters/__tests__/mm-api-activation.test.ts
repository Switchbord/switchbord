import { describe, expect, it } from "vitest";
import {
	linkWabaMmAdAccount,
	markWabaMmApiOnboarded,
} from "../mm-api-activation";

// A WABA id comes from a webhook payload or a Settings request; it must never
// flip another workspace's channels. Record every filter of the update chain.
const fakeAdmin = (result: { data?: unknown; error?: { message: string } }) => {
	const calls: Array<[string, ...unknown[]]> = [];
	const chain = {
		from: (table: string) => {
			calls.push(["from", table]);
			return chain;
		},
		update: (payload: unknown) => {
			calls.push(["update", payload]);
			return chain;
		},
		eq: (column: string, value: unknown) => {
			calls.push(["eq", column, value]);
			return chain;
		},
		select: (columns: string) => {
			calls.push(["select", columns]);
			return Promise.resolve(result);
		},
	};
	// biome-ignore lint/suspicious/noExplicitAny: minimal Supabase stand-in
	return { admin: chain as any, calls };
};

describe("markWabaMmApiOnboarded", () => {
	it("scopes the flip to workspace, provider and WABA, and counts updated channels", async () => {
		const { admin, calls } = fakeAdmin({ data: [{ id: "c1" }, { id: "c2" }] });

		const updated = await markWabaMmApiOnboarded(admin, {
			workspaceId: "ws-1",
			wabaId: "1000000000000101",
		});

		expect(updated).toBe(2);
		expect(calls).toContainEqual(["from", "channels"]);
		expect(calls).toContainEqual(["eq", "workspace_id", "ws-1"]);
		expect(calls).toContainEqual(["eq", "provider", "meta_whatsapp_cloud"]);
		expect(calls).toContainEqual(["eq", "waba_id", "1000000000000101"]);
		const update = calls.find(([kind]) => kind === "update")?.[1] as Record<
			string,
			unknown
		>;
		expect(update).toMatchObject({
			mm_api_enabled: true,
			mm_api_tos_signed: true,
		});
		expect(typeof update.mm_api_tos_signed_at).toBe("string");
	});

	it("throws on a failed write instead of silently leaving MM API off", async () => {
		const { admin } = fakeAdmin({ error: { message: "boom" } });
		await expect(
			markWabaMmApiOnboarded(admin, {
				workspaceId: "ws-1",
				wabaId: "1000000000000101",
			}),
		).rejects.toThrow(/mm_api_activation_failed/);
	});

	it("refuses a missing workspace or a non-numeric WABA without writing", async () => {
		const { admin, calls } = fakeAdmin({ data: [] });
		await expect(
			markWabaMmApiOnboarded(admin, { workspaceId: "", wabaId: "1" }),
		).rejects.toThrow(/invalid_input/);
		await expect(
			markWabaMmApiOnboarded(admin, { workspaceId: "ws-1", wabaId: "waba-1" }),
		).rejects.toThrow(/invalid_input/);
		expect(calls).toHaveLength(0);
	});
});

describe("linkWabaMmAdAccount", () => {
	it("uses the same workspace/provider/WABA scope", async () => {
		const { admin, calls } = fakeAdmin({ data: [{ id: "c1" }] });
		await linkWabaMmAdAccount(admin, {
			workspaceId: "ws-1",
			wabaId: "1000000000000101",
			adAccountId: "act_1000000000000301",
		});
		expect(calls).toContainEqual(["eq", "workspace_id", "ws-1"]);
		expect(calls).toContainEqual(["eq", "provider", "meta_whatsapp_cloud"]);
		expect(calls).toContainEqual([
			"update",
			{ mm_ad_account_id: "act_1000000000000301" },
		]);
	});
});
