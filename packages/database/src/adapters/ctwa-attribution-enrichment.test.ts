import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Vault and keys are dynamically required inside the adapter; mock them.
vi.mock("../vault-store", () => ({
	readWorkspaceSecret: vi.fn(async () => "test-meta-token"),
}));
vi.mock("../../keys", () => ({
	keys: () => ({ WHATSAPP_META_ACCESS_TOKEN: undefined }) as never,
}));
vi.mock("@repo/whatsapp", () => ({ META_API_VERSION_DEFAULT: "v25.0" }));

import {
	enrichCtwaAttributionInSupabase,
	queueCtwaAttributionEnrichmentJob,
} from "./ctwa-attribution-enrichment";

type Row = Record<string, unknown>;

const buildFakeAdmin = (initial: {
	attributions?: Row[];
	outboxJobs?: Row[];
}) => {
	const store = {
		conversation_attributions: [...(initial.attributions ?? [])],
		outbox_jobs: [...(initial.outboxJobs ?? [])],
	};

	class Query {
		filters: Array<(row: Row) => boolean> = [];
		// biome-ignore lint/suspicious/noExplicitAny: fake supabase
		patch: any = null;
		mode: "select" | "update" | "upsert" = "select";

		// biome-ignore lint/suspicious/noExplicitAny: fake table
		constructor(public table: keyof typeof store) {}
		select(_clause = "*") {
			return this;
		}
		eq(column: string, value: unknown) {
			this.filters.push((row) => row[column] === value);
			return this;
		}
		order(_column: string) {
			return this;
		}
		limit(_count: number) {
			return this;
		}
		// biome-ignore lint/suspicious/noExplicitAny: fake supabase
		update(patch: any) {
			this.mode = "update";
			this.patch = patch;
			return this;
		}
		// biome-ignore lint/suspicious/noExplicitAny: fake supabase
		upsert(
			rowOrRows: any,
			_options?: { onConflict?: string; ignoreDuplicates?: boolean },
		) {
			this.mode = "upsert";
			const rows = Array.isArray(rowOrRows) ? rowOrRows : [rowOrRows];
			const existing = store[this.table];
			for (const row of rows) {
				const idx = existing.findIndex((e) =>
					this.filters.length === 0
						? e.dedupe_key === row.dedupe_key
						: this.filters.every((f) => f(e)),
				);
				if (idx >= 0) Object.assign(existing[idx], row);
				else
					existing.push({
						id: row.id ?? `${this.table}-${existing.length + 1}`,
						...row,
					});
			}
			return this;
		}
		maybeSingle() {
			return Promise.resolve({ data: this.rows()[0] ?? null, error: null });
		}
		single() {
			return Promise.resolve({ data: this.rows()[0] ?? null, error: null });
		}
		// biome-ignore lint/suspicious/noThenProperty: fake supabase awaitable
		then(resolve: (value: { data: Row[]; error: null }) => unknown) {
			if (this.mode === "update") {
				const matched = store[this.table].filter((row) =>
					this.filters.every((filter) => filter(row)),
				);
				for (const row of matched) Object.assign(row, this.patch);
				return Promise.resolve({ data: matched, error: null }).then(resolve);
			}
			return Promise.resolve({ data: this.rows(), error: null }).then(resolve);
		}
		private rows() {
			return store[this.table].filter((row) =>
				this.filters.every((filter) => filter(row)),
			);
		}
	}

	const admin = {
		from(table: keyof typeof store) {
			return new Query(table);
		},
	};
	return { admin, store };
};

const fetchMock = vi.fn();

beforeEach(() => {
	fetchMock.mockReset();
	vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("enrichCtwaAttributionInSupabase", () => {
	const baseAttrib: Row = {
		id: "attrib-1",
		workspace_id: "ws-1",
		conversation_id: "conv-1",
		source_type: "ad",
		source_id: "120244827755120050",
		enrichment_status: "pending",
	};

	it("writes enriched fields back when Graph returns ad/adset/campaign", async () => {
		const { admin, store } = buildFakeAdmin({
			attributions: [{ ...baseAttrib }],
		});
		fetchMock
			.mockResolvedValueOnce({
				ok: true,
				status: 200,
				text: async () =>
					JSON.stringify({
						id: "ad-1",
						name: "ad name",
						adset_id: "adset-1",
						campaign_id: "camp-1",
						creative: { id: "cr-1", name: "creative name" },
					}),
			})
			.mockResolvedValueOnce({
				ok: true,
				status: 200,
				text: async () =>
					JSON.stringify({
						id: "adset-1",
						name: "adset name",
						campaign_id: "camp-1",
					}),
			})
			.mockResolvedValueOnce({
				ok: true,
				status: 200,
				text: async () =>
					JSON.stringify({
						id: "camp-1",
						name: "campaign name",
						objective: "OUTCOME_ENGAGEMENT",
					}),
			});

		const result = await enrichCtwaAttributionInSupabase(admin as never, {
			attributionId: "attrib-1",
			workspaceId: "ws-1",
		});
		expect(result.enrichmentStatus).toBe("enriched");
		expect(store.conversation_attributions[0]).toMatchObject({
			enrichment_status: "enriched",
			meta_ad_id: "ad-1",
			meta_ad_name: "ad name",
			meta_adset_id: "adset-1",
			meta_adset_name: "adset name",
			meta_campaign_id: "camp-1",
			meta_campaign_name: "campaign name",
			creative_id: "cr-1",
			creative_name: "creative name",
			enrichment_error: null,
		});
	});

	it("marks attribution failed on Graph 500 so the worker can retry", async () => {
		const { admin, store } = buildFakeAdmin({
			attributions: [{ ...baseAttrib }],
		});
		fetchMock.mockResolvedValueOnce({
			ok: false,
			status: 500,
			text: async () => '{"error":{"message":"oops"}}',
		});

		const result = await enrichCtwaAttributionInSupabase(admin as never, {
			attributionId: "attrib-1",
			workspaceId: "ws-1",
		});
		expect(result.enrichmentStatus).toBe("failed");
		expect(store.conversation_attributions[0].enrichment_status).toBe("failed");
		expect(store.conversation_attributions[0].enrichment_error).toContain(
			"graph_500",
		);
	});

	it("marks attribution unavailable on Graph 100 (deleted ad) to stop retries", async () => {
		const { admin, store } = buildFakeAdmin({
			attributions: [{ ...baseAttrib }],
		});
		fetchMock.mockResolvedValueOnce({
			ok: false,
			status: 400,
			text: async () =>
				JSON.stringify({
					error: { code: 100, message: "Unsupported get request" },
				}),
		});

		const result = await enrichCtwaAttributionInSupabase(admin as never, {
			attributionId: "attrib-1",
			workspaceId: "ws-1",
		});
		expect(result.enrichmentStatus).toBe("unavailable");
		expect(store.conversation_attributions[0].enrichment_status).toBe(
			"unavailable",
		);
	});

	it("skips when source_type is not 'ad'", async () => {
		const { admin } = buildFakeAdmin({
			attributions: [{ ...baseAttrib, source_type: "post" }],
		});

		const result = await enrichCtwaAttributionInSupabase(admin as never, {
			attributionId: "attrib-1",
			workspaceId: "ws-1",
		});
		expect(result.enrichmentStatus).toBe("skipped");
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("sends the meta access token via Authorization: Bearer header, never in the URL", async () => {
		const { admin } = buildFakeAdmin({ attributions: [{ ...baseAttrib }] });
		fetchMock.mockResolvedValueOnce({
			ok: true,
			status: 200,
			text: async () => JSON.stringify({ id: "ad-1", name: "n" }),
		});

		await enrichCtwaAttributionInSupabase(admin as never, {
			attributionId: "attrib-1",
			workspaceId: "ws-1",
		});

		const [calledUrl, calledOptions] = fetchMock.mock.calls[0];
		expect(String(calledUrl)).not.toContain("access_token");
		expect(String(calledUrl)).toMatch(/^https:\/\/graph\.facebook\.com\//);
		expect(calledOptions?.headers).toMatchObject({
			Authorization: "Bearer test-meta-token",
		});
	});

	it("treats Meta error code 803 (alias not found) as unavailable, not failed", async () => {
		const { admin, store } = buildFakeAdmin({
			attributions: [{ ...baseAttrib }],
		});
		fetchMock.mockResolvedValueOnce({
			ok: false,
			status: 400,
			text: async () =>
				JSON.stringify({
					error: { code: 803, message: "Some of the aliases…" },
				}),
		});

		const result = await enrichCtwaAttributionInSupabase(admin as never, {
			attributionId: "attrib-1",
			workspaceId: "ws-1",
		});
		expect(result.enrichmentStatus).toBe("unavailable");
		expect(store.conversation_attributions[0].enrichment_status).toBe(
			"unavailable",
		);
	});

	it("ignores stray '\"code\":100' substrings inside unrelated JSON fields", async () => {
		const { admin, store } = buildFakeAdmin({
			attributions: [{ ...baseAttrib }],
		});
		// A failure body that contains a literal `\"code\":100` substring inside
		// a different field (a fake error_subcode trace id, for instance) but
		// where error.code is actually 500. The numeric parser should NOT
		// treat this as ad_not_resolvable.
		fetchMock.mockResolvedValueOnce({
			ok: false,
			status: 500,
			text: async () =>
				JSON.stringify({
					error: {
						code: 1,
						trace_id: 'foo "code":100 bar',
						message: "transient",
					},
				}),
		});

		const result = await enrichCtwaAttributionInSupabase(admin as never, {
			attributionId: "attrib-1",
			workspaceId: "ws-1",
		});
		expect(result.enrichmentStatus).toBe("failed");
		expect(store.conversation_attributions[0].enrichment_status).toBe("failed");
	});

	it("treats HTTP 404 from Graph as unavailable", async () => {
		const { admin, store } = buildFakeAdmin({
			attributions: [{ ...baseAttrib }],
		});
		fetchMock.mockResolvedValueOnce({
			ok: false,
			status: 404,
			text: async () => "Not Found",
		});

		const result = await enrichCtwaAttributionInSupabase(admin as never, {
			attributionId: "attrib-1",
			workspaceId: "ws-1",
		});
		expect(result.enrichmentStatus).toBe("unavailable");
		expect(store.conversation_attributions[0].enrichment_status).toBe(
			"unavailable",
		);
	});

	it("returns 'skipped' when the attribution row belongs to another workspace", async () => {
		// The row exists in the DB but our caller asks with the wrong workspaceId
		// — the workspace_id eq filter inside the adapter must drop it before
		// any Graph call happens, so we never leak data across tenants.
		const { admin } = buildFakeAdmin({
			attributions: [{ ...baseAttrib, workspace_id: "ws-2" }],
		});

		const result = await enrichCtwaAttributionInSupabase(admin as never, {
			attributionId: "attrib-1",
			workspaceId: "ws-1",
		});
		expect(result.enrichmentStatus).toBe("skipped");
		expect(result.summary).toContain("not found");
		expect(fetchMock).not.toHaveBeenCalled();
	});
});

describe("queueCtwaAttributionEnrichmentJob", () => {
	it("inserts a pending outbox job with the expected dedupe key", async () => {
		const { admin, store } = buildFakeAdmin({});

		await queueCtwaAttributionEnrichmentJob(admin as never, {
			workspaceId: "ws-1",
			attributionId: "attrib-1",
			conversationId: "conv-1",
			sourceId: "src-1",
		});

		expect(store.outbox_jobs).toHaveLength(1);
		expect(store.outbox_jobs[0]).toMatchObject({
			workspace_id: "ws-1",
			job_type: "ctwa.attribution.enrich",
			status: "pending",
			dedupe_key: "ctwa.attribution.enrich:attrib-1",
		});
	});

	it("is idempotent when called twice for the same attribution", async () => {
		const { admin, store } = buildFakeAdmin({});

		await queueCtwaAttributionEnrichmentJob(admin as never, {
			workspaceId: "ws-1",
			attributionId: "attrib-1",
			conversationId: "conv-1",
			sourceId: "src-1",
		});
		await queueCtwaAttributionEnrichmentJob(admin as never, {
			workspaceId: "ws-1",
			attributionId: "attrib-1",
			conversationId: "conv-1",
			sourceId: "src-1",
		});

		expect(store.outbox_jobs).toHaveLength(1);
	});
});
