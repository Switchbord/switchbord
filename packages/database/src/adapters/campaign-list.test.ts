import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import type { Database } from "../../types";
import { listCampaignsFromSupabase } from "./campaigns";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const campaignRow = (index: number) => ({
	id: `10000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
	workspace_id: workspaceId,
	name: `Campaign ${index}`,
	status: "draft",
	audience: "all",
	send_start_at: null,
	auto_archive_after_hours: 24,
	metadata: {},
	template_id: null,
	template: null,
	queued: [{ count: 0 }],
	delivered: [{ count: 0 }],
	read: [{ count: 0 }],
	sent: [{ count: 0 }],
	failed: [{ count: 0 }],
});

// Exercise the installed SDK's actual URL encoding and response handling.
const fixture = (respond: (params: URLSearchParams) => Response) => {
	const requests: URL[] = [];
	const admin = createClient<Database>("https://campaigns.test", "synthetic", {
		auth: { autoRefreshToken: false, persistSession: false },
		global: {
			fetch: async (input, init) => {
				const url = new URL(String(input));
				requests.push(url);
				const bytes = Buffer.byteLength(url.href);
				if (bytes > 2048) {
					return Response.json(
						{ message: `${url.pathname} URL too long (${bytes} bytes)` },
						{ status: 414 },
					);
				}
				if (
					init?.method !== "GET" ||
					url.pathname !== "/rest/v1/campaigns" ||
					requests.length > 2
				) {
					return Response.json(
						{ message: "Unexpected request" },
						{ status: 400 },
					);
				}
				return respond(url.searchParams);
			},
		},
	});
	return {
		requests,
		list: () => listCampaignsFromSupabase(admin, workspaceId),
	};
};

describe("listCampaignsFromSupabase", () => {
	it("loads 504 campaigns in a bounded request without fetching recipient rows", async () => {
		const rows = Array.from({ length: 504 }, (_, index) => campaignRow(index));
		const { list, requests } = fixture(() => Response.json(rows));
		const campaigns = await list();
		expect(campaigns.map(({ id }) => id)).toEqual(rows.map(({ id }) => id));
		expect(requests).toHaveLength(1);
		expect(campaigns[0]).toMatchObject({
			messageTemplate: "Unmapped template",
			queuedCount: 0,
			sentCount: 0,
			deliveredCount: 0,
			readCount: 0,
			failedCount: 0,
			autoArchiveAfterHours: 24,
		});
	});

	it("pages beyond 1,000 campaigns in stable order with bounded, scoped template names", async () => {
		const rows = Array.from({ length: 1003 }, (_, index) => ({
			...campaignRow(index),
			template_id: `20000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
			template: { workspace_id: workspaceId, name: `template_${index}` },
		}));
		const { list, requests } = fixture((params) => {
			const start = Number(params.get("offset"));
			const size = Math.min(Number(params.get("limit") ?? 1000), 1000);
			return Response.json(rows.slice(start, start + size));
		});
		const campaigns = await list();
		expect(
			campaigns.map(({ id, messageTemplate }) => [id, messageTemplate]),
		).toEqual(rows.map(({ id, template }) => [id, template.name]));
		expect(requests).toHaveLength(2);
		expect(
			requests.map(({ searchParams }) => searchParams.get("offset")),
		).toEqual(["0", "1000"]);
		for (const { searchParams } of requests) {
			expect(searchParams.get("limit")).toBe("1000");
			expect(searchParams.get("order")).toBe("updated_at.desc,id.asc");
			expect(searchParams.get("workspace_id")).toBe(`eq.${workspaceId}`);
			expect(searchParams.get("template.workspace_id")).toBe(
				`eq.${workspaceId}`,
			);
			expect(searchParams.get("select")).toContain(
				"template:templates!campaigns_template_id_fkey(workspace_id,name)",
			);
		}
	});

	it("counts reads toward delivered and sent, and accepted only toward sent, within the workspace", async () => {
		const filters = {
			queued: "eq.queued",
			sent: "in.(accepted,sent,delivered,read)",
			delivered: "in.(delivered,read)",
			read: "eq.read",
			failed: "eq.failed",
		};
		const statuses = [
			...Array<string>(1001).fill("read"),
			"accepted",
			"sent",
			"delivered",
			"queued",
			"queued",
			"failed",
			"draft",
		];
		const foreignWorkspaceId = "00000000-0000-4000-8000-000000000002";
		const recipients = [
			...statuses.map((status) => ({ status, workspace_id: workspaceId })),
			...Object.keys(filters).map((status) => ({
				status,
				workspace_id: foreignWorkspaceId,
			})),
		];
		const { list, requests } = fixture((params) => {
			const counts = Object.fromEntries(
				Object.keys(filters).map((alias) => {
					const filter = params.get(`${alias}.status`);
					const matches = filter?.startsWith("in.(")
						? filter.slice(4, -1).split(",")
						: [filter?.slice(3)];
					const scope = params.get(`${alias}.workspace_id`);
					const count = recipients.filter(
						({ status, workspace_id }) =>
							(!scope || scope === `eq.${workspace_id}`) &&
							matches.includes(status),
					).length;
					return [alias, [{ count }]];
				}),
			);
			const foreignTemplate = {
				workspace_id: foreignWorkspaceId,
				name: "other_tenant",
			};
			return Response.json([
				{
					...campaignRow(1),
					...counts,
					template_id: "20000000-0000-4000-8000-000000000001",
					template:
						params.get("template.workspace_id") === `eq.${workspaceId}`
							? null
							: foreignTemplate,
				},
			]);
		});
		await expect(list()).resolves.toMatchObject([
			{
				messageTemplate: "Unmapped template",
				queuedCount: 2,
				sentCount: 1004,
				deliveredCount: 1002,
				readCount: 1001,
				failedCount: 1,
			},
		]);
		const { searchParams } = requests[0];
		for (const [alias, filter] of Object.entries(filters)) {
			expect(searchParams.get("select")).toContain(
				`${alias}:campaign_recipients(count)`,
			);
			expect(searchParams.get(`${alias}.status`)).toBe(filter);
			expect(searchParams.get(`${alias}.workspace_id`)).toBe(
				`eq.${workspaceId}`,
			);
		}
	});

	it("returns an empty list after one request for an empty workspace", async () => {
		const { list, requests } = fixture(() => Response.json([]));
		await expect(list()).resolves.toEqual([]);
		expect(requests).toHaveLength(1);
	});

	it("rejects a failed later page rather than returning a partial list", async () => {
		const { list } = fixture((params) =>
			Number(params.get("offset")) === 0
				? Response.json(
						Array.from({ length: 1000 }, (_, index) => campaignRow(index)),
					)
				: Response.json({ message: "query failed" }, { status: 400 }),
		);
		await expect(list()).rejects.toThrow("list campaigns: query failed");
	});

	it.each([
		{ id: null },
		{ id: "" },
		{ queued: [] },
		{ queued: undefined },
		{ read: null },
		{ delivered: [{ count: 0 }, { count: 1 }] },
		{ sent: [{ count: "1" }] },
		{ failed: [{ count: -1 }] },
		{ queued: [{ count: 0.1 }] },
		{ queued: [{ count: Number.MAX_SAFE_INTEGER + 1 }] },
		{ workspace_id: "another-workspace" },
		{ template: { workspace_id: "another-workspace", name: "private" } },
	])("rejects a malformed or out-of-scope campaign response: %j", async (invalid) => {
		const { list } = fixture(() =>
			Response.json([{ ...campaignRow(0), ...invalid }]),
		);
		await expect(list()).rejects.toThrow(/list campaigns: invalid/);
	});
});
