import { createAdminClient, getRuntimeStatus } from "@repo/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { GET } from "../app/health/route";

// /health is public and polled by uptime monitors and the docker-compose
// healthcheck (`curl -f`, which the worker waits on). Contract: 200 with this
// body while the database answers, 503 `no_workspace` when it is unreachable
// or empty. It runs one database read: the workspace lookup (limit 1).

type Read = { table: string; steps: string[] };

const recordingClient = (
	result: () => Promise<{ data: unknown; error: unknown }>,
) => {
	const reads: Read[] = [];
	const client = {
		from: (table: string) => {
			const read: Read = { table, steps: [] };
			reads.push(read);
			const query: Record<string, unknown> = {};
			for (const step of ["select", "order", "limit", "eq"]) {
				query[step] = (...args: unknown[]) => {
					read.steps.push(
						`${step}(${args.map((a) => JSON.stringify(a)).join(",")})`,
					);
					return query;
				};
			}
			query.maybeSingle = () => {
				read.steps.push("maybeSingle()");
				return result();
			};
			return query;
		},
	};
	return { client, reads };
};

const useClient = (client: unknown) =>
	vi
		.mocked(createAdminClient)
		.mockReturnValue(client as ReturnType<typeof createAdminClient>);

describe("GET /health", () => {
	beforeEach(() => {
		vi.mocked(getRuntimeStatus).mockClear();
	});

	test("Health Check", async () => {
		const response = await GET();
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			ok: true,
			service: "api",
			buildVersion: expect.any(String),
			environment: expect.any(String),
			timestamp: expect.any(String),
		});
	});

	test("answers with one limit(1) read and no count queries", async () => {
		const { client, reads } = recordingClient(async () => ({
			data: { id: "ws-test" },
			error: null,
		}));
		useClient(client);

		const response = await GET();

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			ok: true,
			service: "api",
			buildVersion: "test",
			environment: "development",
			timestamp: expect.any(String),
		});
		// Was: this read plus getRuntimeStatus' three count="exact" queries.
		expect(getRuntimeStatus).not.toHaveBeenCalled();
		expect(reads).toEqual([
			{
				table: "workspaces",
				steps: [
					'select("id")',
					'order("created_at",{"ascending":true})',
					"limit(1)",
					"maybeSingle()",
				],
			},
		]);
	});

	test("answers 503 no_workspace when the database has no workspace", async () => {
		useClient(
			recordingClient(async () => ({ data: null, error: null })).client,
		);
		const response = await GET();
		expect(response.status).toBe(503);
		expect(await response.json()).toEqual({
			ok: false,
			error: "no_workspace",
		});
	});

	test("answers 503 no_workspace when the database is unreachable", async () => {
		useClient(
			recordingClient(async () => ({
				data: null,
				error: { message: "TypeError: fetch failed" },
			})).client,
		);
		expect((await GET()).status).toBe(503);

		useClient(
			recordingClient(async () => {
				throw new TypeError("fetch failed");
			}).client,
		);
		const response = await GET();
		expect(response.status).toBe(503);
		expect(await response.json()).toEqual({
			ok: false,
			error: "no_workspace",
		});
	});
});
