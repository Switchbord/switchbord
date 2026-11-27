import { describe, expect, it } from "vitest";
import { listActiveWorkspacesOwningWabasInSupabase } from "../webhook-routing";

// Ingress refuses an account_update naming another workspace's WABA. Only
// ACTIVE Meta channels count (channels are soft-deleted), in one query.
const fakeAdmin = (result: { data?: unknown; error?: { message: string } }) => {
	const calls: Array<[string, ...unknown[]]> = [];
	const chain = {
		from: (table: string) => {
			calls.push(["from", table]);
			return chain;
		},
		select: (columns: string) => {
			calls.push(["select", columns]);
			return chain;
		},
		in: (column: string, values: unknown) => {
			calls.push(["in", column, values]);
			return chain;
		},
		eq: (column: string, value: unknown) => {
			calls.push(["eq", column, value]);
			return calls.filter(([kind]) => kind === "eq").length === 2
				? Promise.resolve(result)
				: chain;
		},
	};
	// biome-ignore lint/suspicious/noExplicitAny: minimal Supabase stand-in
	return { admin: chain as any, calls };
};

describe("listActiveWorkspacesOwningWabasInSupabase", () => {
	it("queries active Meta channels for all WABAs at once and de-duplicates workspaces", async () => {
		const { admin, calls } = fakeAdmin({
			data: [
				{ workspace_id: "ws-a" },
				{ workspace_id: "ws-a" },
				{ workspace_id: "ws-b" },
			],
		});

		const result = await listActiveWorkspacesOwningWabasInSupabase(admin, [
			"1000000000000101",
			"1000000000000102",
		]);

		expect(result).toEqual({ kind: "ok", workspaceIds: ["ws-a", "ws-b"] });
		expect(calls).toContainEqual([
			"in",
			"waba_id",
			["1000000000000101", "1000000000000102"],
		]);
		expect(calls).toContainEqual(["eq", "provider", "meta_whatsapp_cloud"]);
		expect(calls).toContainEqual(["eq", "is_active", true]);
		expect(calls.filter(([kind]) => kind === "from")).toHaveLength(1);
	});

	it("reports a query error as error, never as no owners", async () => {
		const { admin } = fakeAdmin({ error: { message: "boom" } });
		expect(
			await listActiveWorkspacesOwningWabasInSupabase(admin, [
				"1000000000000101",
			]),
		).toEqual({ kind: "error" });
	});

	it("makes no query for an empty list", async () => {
		const { admin, calls } = fakeAdmin({ data: [] });
		expect(await listActiveWorkspacesOwningWabasInSupabase(admin, [])).toEqual({
			kind: "ok",
			workspaceIds: [],
		});
		expect(calls).toHaveLength(0);
	});
});
