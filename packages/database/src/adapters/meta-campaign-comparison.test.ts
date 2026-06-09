import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Mock the vault-store so resolveAdsToken returns deterministic tokens without
// touching pg/Supabase. Tests set the queue of responses per kind.
const secretByKind = new Map<string, string | undefined>();
vi.mock("../vault-store", () => ({
	readWorkspaceSecret: vi.fn(async (input: { kind: string }) =>
		secretByKind.get(input.kind),
	),
}));

// META_API_VERSION_DEFAULT comes from @repo/whatsapp; stub to a fixed value so
// the URL assertion is stable and we don't pull the whole package.
vi.mock("@repo/whatsapp", () => ({ META_API_VERSION_DEFAULT: "v21.0" }));

// keys() is read for the dev/staging fallback token; stub it out.
vi.mock("../../keys", () => ({ keys: () => ({}) }));

import {
	getMetaCampaignComparison,
	listMetaCampaignsForWorkspace,
} from "./meta-campaign-comparison";

// ── Configurable Supabase mock ────────────────────────────────────
// Each table returns a result object; a thenable proxy records the chained
// builder calls and resolves to the table's configured result.
type TableResult = { data: unknown; error: { message: string } | null };

const makeAdmin = (tables: Record<string, TableResult>) => {
	const calls: { table: string; method: string; args: unknown[] }[] = [];
	return {
		admin: {
			from(table: string) {
				const result = tables[table] ?? { data: [], error: null };
				const thenable: PromiseLike<TableResult> & Record<string, unknown> = {
					// biome-ignore lint/suspicious/noThenProperty: intentional thenable mock
					then: (onfulfilled?: (value: TableResult) => unknown) =>
						Promise.resolve(onfulfilled ? onfulfilled(result) : result),
				};
				const proxy: Record<string, unknown> = new Proxy(thenable, {
					get(target, prop) {
						if (prop === "then") return target.then;
						return (...args: unknown[]) => {
							calls.push({ table, method: String(prop), args });
							// maybeSingle resolves to a single row (first of data array).
							if (prop === "maybeSingle") {
								const data = Array.isArray(result.data)
									? (result.data[0] ?? null)
									: result.data;
								return Promise.resolve({ data, error: result.error });
							}
							return proxy;
						};
					},
				});
				return proxy;
			},
		},
		calls,
	};
};

const FETCH = vi.fn();

beforeEach(() => {
	secretByKind.clear();
	FETCH.mockReset();
	vi.stubGlobal("fetch", FETCH);
});

afterEach(() => {
	vi.unstubAllGlobals();
});

const okCampaignsResponse = (
	campaigns: Array<Record<string, unknown>>,
): Response =>
	({
		ok: true,
		status: 200,
		text: async () => JSON.stringify({ data: campaigns }),
	}) as unknown as Response;

describe("listMetaCampaignsForWorkspace", () => {
	it("returns configured=false and makes NO fetch when there is no ad account", async () => {
		const { admin } = makeAdmin({
			channels: { data: [], error: null }, // maybeSingle -> null
		});
		const result = await listMetaCampaignsForWorkspace(
			// biome-ignore lint/suspicious/noExplicitAny: test double
			admin as any,
			"ws-1",
		);
		expect(result.configured).toBe(false);
		expect(result.campaigns).toEqual([]);
		expect(FETCH).not.toHaveBeenCalled();
	});

	it("returns configured=false and NO fetch when ad account exists but no token", async () => {
		const { admin } = makeAdmin({
			channels: {
				data: [{ id: "ch-1", meta_ad_account_id: "act_123" }],
				error: null,
			},
		});
		// No tokens set in secretByKind.
		const result = await listMetaCampaignsForWorkspace(
			// biome-ignore lint/suspicious/noExplicitAny: test double
			admin as any,
			"ws-1",
		);
		expect(result.configured).toBe(false);
		expect(FETCH).not.toHaveBeenCalled();
	});

	it("fetches with Bearer header and token NOT in URL", async () => {
		const { admin } = makeAdmin({
			channels: {
				data: [{ id: "ch-1", meta_ad_account_id: "act_123" }],
				error: null,
			},
		});
		secretByKind.set("meta-ads-token", "SECRET_TOKEN_VALUE");
		FETCH.mockResolvedValue(
			okCampaignsResponse([
				{
					id: "111",
					name: "Spring",
					objective: "MESSAGES",
					effective_status: "ACTIVE",
				},
			]),
		);
		const result = await listMetaCampaignsForWorkspace(
			// biome-ignore lint/suspicious/noExplicitAny: test double
			admin as any,
			"ws-1",
		);
		expect(result.configured).toBe(true);
		expect(result.campaigns).toEqual([
			{ id: "111", name: "Spring", objective: "MESSAGES", status: "ACTIVE" },
		]);
		const [url, init] = FETCH.mock.calls[0];
		expect(String(url)).not.toContain("SECRET_TOKEN_VALUE");
		expect(String(url)).toContain("act_123/campaigns");
		expect((init as RequestInit).headers).toEqual({
			Authorization: "Bearer SECRET_TOKEN_VALUE",
		});
	});
});

describe("getMetaCampaignComparison", () => {
	it("includes a campaign that is in the ad account with 0 conversations", async () => {
		const { admin } = makeAdmin({
			channels: {
				data: [{ id: "ch-1", meta_ad_account_id: "act_123" }],
				error: null,
			},
			conversation_attributions: { data: [], error: null },
			messages: { data: [], error: null },
		});
		secretByKind.set("meta-ads-token", "tok");
		FETCH.mockResolvedValue(
			okCampaignsResponse([
				{
					id: "111",
					name: "Spring",
					objective: "MESSAGES",
					effective_status: "ACTIVE",
				},
			]),
		);

		const result = await getMetaCampaignComparison(
			// biome-ignore lint/suspicious/noExplicitAny: test double
			admin as any,
			"ws-1",
		);
		expect(result.configured).toBe(true);
		expect(result.rows).toHaveLength(1);
		expect(result.rows[0]).toMatchObject({
			campaignId: "111",
			campaignName: "Spring",
			objective: "MESSAGES",
			status: "ACTIVE",
			conversations: 0,
			leads: 0,
			replies: 0,
			inAdAccount: true,
			hasConversations: false,
		});
	});

	it("includes a DB campaign NOT in the ad account, with name from meta_campaign_name and reply counting", async () => {
		const { admin } = makeAdmin({
			channels: {
				data: [{ id: "ch-1", meta_ad_account_id: "act_123" }],
				error: null,
			},
			conversation_attributions: {
				data: [
					{
						conversation_id: "conv-1",
						meta_campaign_id: "999",
						meta_campaign_name: "Legacy Promo",
						source_id: "ad-1",
					},
					{
						conversation_id: "conv-2",
						meta_campaign_id: "999",
						meta_campaign_name: "Legacy Promo",
						source_id: "ad-1",
					},
				],
				error: null,
			},
			// conv-1 has an outbound reply, conv-2 does not.
			messages: {
				data: [{ conversation_id: "conv-1", direction: "outbound" }],
				error: null,
			},
		});
		secretByKind.set("meta-ads-token", "tok");
		// Ad account returns a DIFFERENT campaign id.
		FETCH.mockResolvedValue(
			okCampaignsResponse([
				{
					id: "111",
					name: "Spring",
					objective: "MESSAGES",
					effective_status: "ACTIVE",
				},
			]),
		);

		const result = await getMetaCampaignComparison(
			// biome-ignore lint/suspicious/noExplicitAny: test double
			admin as any,
			"ws-1",
		);

		// Two rows: the DB-only campaign (sorted first, 2 conversations) and the
		// ad-account-only campaign (0 conversations).
		expect(result.rows).toHaveLength(2);
		const dbRow = result.rows.find((r) => r.campaignId === "999");
		expect(dbRow).toMatchObject({
			campaignName: "Legacy Promo",
			objective: null,
			status: null,
			conversations: 2,
			leads: 2,
			replies: 1, // only conv-1 has an outbound reply
			inAdAccount: false,
			hasConversations: true,
		});
		const adRow = result.rows.find((r) => r.campaignId === "111");
		expect(adRow).toMatchObject({ inAdAccount: true, hasConversations: false });
		// Sorted by conversations desc -> DB row first.
		expect(result.rows[0]?.campaignId).toBe("999");
	});

	it("fails open: when fetch rejects, rows still include DB-derived campaigns and error is set", async () => {
		const { admin } = makeAdmin({
			channels: {
				data: [{ id: "ch-1", meta_ad_account_id: "act_123" }],
				error: null,
			},
			conversation_attributions: {
				data: [
					{
						conversation_id: "conv-1",
						meta_campaign_id: "999",
						meta_campaign_name: "Legacy Promo",
						source_id: "ad-1",
					},
				],
				error: null,
			},
			messages: { data: [], error: null },
		});
		secretByKind.set("meta-ads-token", "tok");
		FETCH.mockRejectedValue(new Error("network down"));

		const result = await getMetaCampaignComparison(
			// biome-ignore lint/suspicious/noExplicitAny: test double
			admin as any,
			"ws-1",
		);
		expect(result.error).toBeTruthy();
		expect(result.error).toContain("meta_campaigns_network_error");
		expect(result.rows).toHaveLength(1);
		expect(result.rows[0]).toMatchObject({
			campaignId: "999",
			campaignName: "Legacy Promo",
			conversations: 1,
			leads: 1,
			inAdAccount: false,
			hasConversations: true,
		});
	});
});
