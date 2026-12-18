import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import type { Database } from "../../types";
import { getCampaignWaveFromSupabase } from "./campaign-wave";

const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const workspaceId = id(9000);
const family = "private-family";
const run = (n: number, key: unknown = family) => ({
	id: id(n),
	workspace_id: workspaceId,
	family: key,
	name: `Run ${n}`,
	status: "draft",
	micro: `Arm-${n}`,
	total: [{ count: 0 }],
	queued: [{ count: 0 }],
	accepted: [{ count: 0 }],
	linked: [{ count: 0 }],
	provider: [{ count: 0 }],
});

// Exercise the real SDK's wire format. Only synthetic projections leave this fixture.
function fixture(rows: ReturnType<typeof run>[], counts = rows) {
	const requests: URL[] = [];
	const admin = createClient<Database>(
		"https://campaign-wave-synthetic-workspace.example.test",
		"synthetic",
		{
			auth: { autoRefreshToken: false, persistSession: false },
			global: {
				fetch: async (input, init) => {
					const url = new URL(String(input));
					requests.push(url);
					const q = url.searchParams;
					if (
						init?.method !== "GET" ||
						url.pathname !== "/rest/v1/campaigns" ||
						q.get("workspace_id") !== `eq.${workspaceId}` ||
						requests.length > 100 ||
						url.href.includes(family) ||
						Buffer.byteLength(url.href) > 2048
					) {
						return Response.json(
							{ message: "unexpected request" },
							{ status: 400 },
						);
					}
					const ids = q.get("id")?.slice(4, -1).split(",");
					if (ids)
						return Response.json(counts.filter((row) => ids.includes(row.id)));
					const offset = Number(q.get("offset"));
					const limit = Math.min(1000, Number(q.get("limit")));
					const page = rows
						.slice(offset, offset + limit)
						.map(({ id, workspace_id, family }) => ({
							id,
							workspace_id,
							family,
						}));
					return Response.json(page, {
						headers: {
							"content-range": `${offset}-${offset + page.length - 1}/${rows.length}`,
						},
					});
				},
			},
		},
	);
	return {
		requests,
		read: (selected = 1) =>
			getCampaignWaveFromSupabase(admin, workspaceId, id(selected)),
	};
}

describe("campaign wave reconciliation", () => {
	it("reads only exact family runs, separating local claims from scoped outbound links and provider IDs", async () => {
		const { read, requests } = fixture([
			{
				...run(1),
				total: [{ count: 417412 }],
				queued: [{ count: 2 }],
				accepted: [{ count: 3 }],
				linked: [{ count: 417406 }],
				provider: [{ count: 417400 }],
			},
			run(2, `${family}-later`),
			run(3, family.toUpperCase()),
			run(4, `${family} `),
			{ ...run(5), name: `copy ${family}`, micro: family },
		]);
		const wave = await read();
		expect(wave?.hasFamily).toBe(true);
		expect(wave?.runs.map((row) => row.id)).toEqual([id(1), id(5)]);
		expect(wave?.runs[0]).toMatchObject({
			name: "Run 1",
			microTag: "Arm-1",
			recipients: 417412,
			queuedUnsent: 2,
			acceptedUnlinked: 3,
			linked: 417406,
			withProviderId: 417400,
		});
		expect(JSON.stringify(wave)).not.toContain(family);
		expect(requests).toHaveLength(2);
		const q = requests[1].searchParams;
		expect(q.get("id")).toBe(`in.(${id(1)},${id(5)})`);
		for (const alias of ["total", "queued", "accepted", "linked", "provider"]) {
			expect(q.get(`${alias}.workspace_id`)).toBe(`eq.${workspaceId}`);
			expect(q.get("select")).toContain(`${alias}:campaign_recipients(count`);
		}
		for (const alias of ["queued", "accepted"]) {
			expect(q.get(`${alias}.status`)).toBe(`eq.${alias}`);
			expect(q.get(`${alias}.m`)).toBe("is.null");
			expect(q.has(`${alias}.message_id`)).toBe(false);
			expect(q.get("select")).toContain(
				`${alias}:campaign_recipients(count,m:messages!message_id())`,
			);
		}
		for (const alias of ["linked", "provider"]) {
			expect(q.get("select")).toContain(
				`${alias}:campaign_recipients(count,m:messages!message_id!inner())`,
			);
		}
		for (const alias of ["queued", "accepted", "linked", "provider"]) {
			expect(q.get(`${alias}.m.workspace_id`)).toBe(`eq.${workspaceId}`);
			expect(q.get(`${alias}.m.direction`)).toBe("eq.outbound");
		}
		expect(q.get("provider.m.provider_message_id")).toBe("match.\\S");
	});

	it("finds a selection beyond the server cap and bounds every query for 504 family members", async () => {
		const { read, requests } = fixture(
			Array.from({ length: 1004 }, (_, n) =>
				run(n + 1, n < 500 ? null : family),
			),
		);
		const result = await read(1004);
		expect(result?.runs).toHaveLength(504);
		expect(result?.runs[0].id).toBe(id(1004));
		expect(requests.length).toBeLessThan(40);
		for (const url of requests.slice(0, 2)) {
			expect(url.searchParams.get("select")).toBe(
				"id,workspace_id,family:metadata->batchKey",
			);
			expect(url.searchParams.get("order")).toBe("id.asc");
		}
	});

	it.each([
		null,
		" ",
		123,
	])("never groups absent or malformed family values (%s)", async (key) => {
		const wave = await fixture([run(1, key), run(2, key)]).read();
		expect(wave?.hasFamily).toBe(false);
		expect(wave?.runs.map((row) => row.id)).toEqual([id(1)]);
	});

	it("does not present a partial wave after a missing, moved or foreign run", async () => {
		const rows = [run(1), run(2)];
		for (const counts of [
			[run(1)],
			[run(1), run(2, "changed")],
			[run(1), { ...run(2), workspace_id: id(9001) }],
			[run(1), run(1)],
		]) {
			await expect(fixture(rows, counts).read()).rejects.toThrow(/wave/i);
		}
	});

	it("returns no data for a missing selection and rejects foreign or contradictory results", async () => {
		await expect(fixture([run(2)]).read()).resolves.toBeNull();
		for (const invalid of [
			{ workspace_id: id(9999) },
			{ linked: [] },
			{ queued: [{ count: -1 }] },
			{ provider: [{ count: 1 }] },
		]) {
			await expect(fixture([{ ...run(1), ...invalid }]).read()).rejects.toThrow(
				/wave/i,
			);
		}
	});
});
