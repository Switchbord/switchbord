// processOutboxBatch (broadcast_outbox engine, BORD-85): the same marketing
// routing as message.dispatch, the channel's per-WABA token and the
// template's own language. Meta is a fake fetch; every id is synthetic.
import { afterEach, describe, expect, it, vi } from "vitest";
import { processOutboxBatch } from "../broadcast-engine";
import { createFakeSupabase } from "./support/fake-supabase";

vi.mock("../workspaces", () => ({
	resolveWorkspaceContext: vi.fn(async () => ({
		workspaceId: "ws-1",
		channelId: "ch-1",
	})),
}));

const TOKENS: Record<string, string> = {
	"meta-access-token": "token-workspace-default",
	"meta-access-token-2": "token-second-waba",
};
vi.mock("../../vault-store", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../vault-store")>()),
	readWorkspaceSecret: vi.fn(async (input: { kind: string }) =>
		Object.hasOwn(TOKENS, input.kind) ? TOKENS[input.kind] : undefined,
	),
}));

type Mode = "cloud_api" | "mm_api" | "mm_api_strict";

const providerAccount = (id: string, wabaId: string, kind: string) => ({
	id,
	workspace_id: "ws-1",
	provider: "meta_whatsapp_cloud",
	waba_id: wabaId,
	display_name: null,
	credential_secret_kind: kind,
	is_default: kind === "meta-access-token",
	is_active: true,
	metadata: {},
	created_at: "2026-11-01T00:00:00.000Z",
	updated_at: "2026-11-01T00:00:00.000Z",
});

const seed = (input: {
	readonly mode: Mode;
	readonly mmApiEnabled: boolean;
	readonly category?: "marketing" | "utility";
}) => ({
	channels: [
		{
			id: "ch-1",
			workspace_id: "ws-1",
			provider: "meta_whatsapp_cloud",
			is_active: true,
			phone_number_id: "pn-1",
			// A second WABA whose token sits in its own slot.
			waba_id: "waba-2",
			provider_account_id: "pa-2",
			display_name: null,
			mm_api_enabled: input.mmApiEnabled,
			marketing_send_mode: input.mode,
			mm_api_message_activity_sharing: false,
		},
	],
	whatsapp_provider_accounts: [
		providerAccount("pa-1", "waba-1", "meta-access-token"),
		providerAccount("pa-2", "waba-2", "meta-access-token-2"),
	],
	campaigns: [
		{
			id: "camp-1",
			workspace_id: "ws-1",
			template_id: "tpl-1",
			status: "running",
			sent_count: 0,
			delivered_count: 0,
			failed_count: 0,
		},
	],
	templates: [
		{
			id: "tpl-1",
			workspace_id: "ws-1",
			name: "spring_promo",
			category: input.category ?? "marketing",
			locale: "pt_BR",
		},
	],
	broadcast_outbox: [
		{
			id: "out-1",
			workspace_id: "ws-1",
			campaign_id: "camp-1",
			contact_id: "contact-1",
			phone_number: "+15550001111",
			status: "pending",
			created_at: "2026-11-27T09:00:00.000Z",
		},
	],
});

const runBatch = async (tables: ReturnType<typeof seed>) => {
	const posts: Array<{
		url: string;
		authorization: string | undefined;
		body: Record<string, unknown>;
	}> = [];
	const fetchImpl = vi.fn(
		async (url: string, init: { headers?: unknown; body?: unknown }) => {
			posts.push({
				url: String(url),
				authorization: (init.headers as Record<string, string>).Authorization,
				body: JSON.parse(String(init.body)) as Record<string, unknown>,
			});
			return new Response(
				JSON.stringify({
					messages: [{ id: `wamid.synthetic-${posts.length}` }],
				}),
				{ status: 200 },
			);
		},
	);
	vi.stubGlobal("fetch", fetchImpl);
	const fake = createFakeSupabase(tables);
	const result = await processOutboxBatch(fake.admin as never, "ws-1");
	const entry = fake.rows("broadcast_outbox")[0] as Record<string, unknown>;
	return { posts, fetchImpl, result, entry };
};

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("processOutboxBatch: marketing routing, token and language", () => {
	it.each([
		["mm_api", true, "marketing_messages", "CLOUD_API_FALLBACK"],
		["mm_api_strict", true, "marketing_messages", "STRICT"],
		["mm_api", false, "messages", undefined],
		["cloud_api", true, "messages", undefined],
	] as const)("mode %s × mm_api_enabled %s → /%s", async (mode, mmApiEnabled, endpoint, policy) => {
		const { posts, result, entry } = await runBatch(
			seed({ mode, mmApiEnabled }),
		);
		expect(result).toEqual({ processed: 1, sent: 1, failed: 0 });
		expect(posts).toHaveLength(1);
		const [post] = posts;
		expect(post.url).toMatch(new RegExp(`/pn-1/${endpoint}$`));
		// Per-WABA token (the channel's slot), never the workspace default.
		expect(post.authorization).toBe("Bearer token-second-waba");
		// The template's language, not a hard-coded "en".
		expect(post.body.template).toMatchObject({
			name: "spring_promo",
			language: { code: "pt_BR" },
		});
		if (policy) {
			expect(post.body.product_policy).toBe(policy);
			expect(post.body.message_activity_sharing).toBe(false);
		} else {
			expect("product_policy" in post.body).toBe(false);
		}
		expect(entry.status).toBe("sent");
	});

	it("a utility template stays on Cloud API in strict mode", async () => {
		const { posts } = await runBatch(
			seed({ mode: "mm_api_strict", mmApiEnabled: false, category: "utility" }),
		);
		expect(posts).toHaveLength(1);
		expect(posts[0].url).toMatch(/\/pn-1\/messages$/);
	});

	it("mm_api_strict without MM API: no POST, the entry fails with a clear code", async () => {
		const { fetchImpl, result, entry } = await runBatch(
			seed({ mode: "mm_api_strict", mmApiEnabled: false }),
		);
		expect(fetchImpl).not.toHaveBeenCalled();
		expect(result).toEqual({ processed: 1, sent: 0, failed: 1 });
		expect(entry).toMatchObject({
			status: "failed",
			error_message: "mm_api_strict_not_enabled",
		});
	});
});
