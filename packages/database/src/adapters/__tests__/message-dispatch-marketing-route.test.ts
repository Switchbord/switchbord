// Campaign/template sends: marketing_send_mode × template category ×
// mm_api_enabled → Graph endpoint and product_policy, strict-mode refusal,
// the per-WABA token and the template's own language, through the outbox
// `message.dispatch` handler (dispatchMessageViaMetaInSupabase) that campaign
// sends use. Meta is a fake fetch; every id is synthetic.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dispatchMessageViaMetaInSupabase } from "../messages";
import { createFakeSupabase } from "./support/fake-supabase";

vi.mock("../../broadcast", () => ({ broadcastEvent: vi.fn() }));

// Vault: one token per secret kind. resolveChannelAccessToken itself is real,
// so the channel → provider account → credential slot lookup is exercised.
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
type Category = "marketing" | "utility";

type Post = {
	readonly url: string;
	readonly authorization: string | undefined;
	readonly body: Record<string, unknown>;
};

/** A Graph error reply ({ error: { code } } with this HTTP status). */
type MetaErrorReply = { readonly status: number; readonly code: number };

/** Fake Meta: answers queued error replies first, then accepts. */
const createFakeMeta = (errors: MetaErrorReply[] = []) => {
	const posts: Post[] = [];
	const fetchImpl = vi.fn(
		async (url: string, init: { headers?: unknown; body?: unknown }) => {
			const headers = (init.headers ?? {}) as Record<string, string>;
			posts.push({
				url: String(url),
				authorization: headers.Authorization,
				body: JSON.parse(String(init.body)) as Record<string, unknown>,
			});
			const error = errors.shift();
			if (error) {
				return new Response(
					JSON.stringify({
						error: {
							code: error.code,
							message: `(#${error.code}) synthetic`,
							type: "OAuthException",
						},
					}),
					{ status: error.status },
				);
			}
			return new Response(
				JSON.stringify({
					messaging_product: "whatsapp",
					contacts: [{ input: "15550001111", wa_id: "15550001111" }],
					messages: [{ id: `wamid.synthetic-${posts.length}` }],
				}),
				{ status: 200 },
			);
		},
	);
	return { posts, fetchImpl };
};

const providerAccount = (input: {
	readonly id: string;
	readonly wabaId: string;
	readonly kind: string;
	readonly isDefault: boolean;
}) => ({
	id: input.id,
	workspace_id: "ws-1",
	provider: "meta_whatsapp_cloud",
	waba_id: input.wabaId,
	display_name: null,
	credential_secret_kind: input.kind,
	is_default: input.isDefault,
	is_active: true,
	metadata: {},
	created_at: "2026-11-01T00:00:00.000Z",
	updated_at: "2026-11-01T00:00:00.000Z",
});

const seed = (input: {
	readonly mode: Mode;
	readonly category: Category;
	readonly mmApiEnabled: boolean;
	readonly locale?: string;
	/** Put the channel on a second WABA whose token sits in its own slot. */
	readonly secondWaba?: boolean;
	/**
	 * Pin the message to a template version with this category (as campaign
	 * sends do); `category` stays the live templates.category.
	 */
	readonly pinnedVersionCategory?: Category;
}) => {
	const locale = input.locale ?? "en";
	const wabaId = input.secondWaba ? "waba-2" : "waba-1";
	const pinned = input.pinnedVersionCategory !== undefined;
	return {
		template_versions: pinned
			? [
					{
						id: "tv-1",
						workspace_id: "ws-1",
						template_id: "tpl-1",
						channel_id: "ch-1",
						components: [],
						variables: [],
						preview: "Synthetic promo",
						category: input.pinnedVersionCategory,
						locale,
						status: "approved",
					},
				]
			: [],
		workspaces: [
			{
				id: "ws-1",
				slug: "ws",
				name: "Workspace",
				locale: "en-US",
				timezone: "UTC",
				metadata: {},
			},
		],
		messages: [
			{
				id: "msg-1",
				workspace_id: "ws-1",
				conversation_id: "conv-1",
				channel_id: "ch-1",
				contact_id: "contact-1",
				provider_message_id: null,
				direction: "outbound",
				status: "queued",
				send_mode: "template",
				body: null,
				template_name: "spring_promo",
				template_version_id: pinned ? "tv-1" : null,
				error_code: null,
				payload: {
					templateLocale: locale,
					campaignId: "camp-1",
					campaignRecipientId: "rcpt-1",
				},
				created_at: "2026-11-16T09:00:00.000Z",
				updated_at: "2026-11-16T09:00:00.000Z",
			},
		],
		conversations: [
			{ id: "conv-1", workspace_id: "ws-1", service_window_state: "closed" },
		],
		contacts: [
			{
				id: "contact-1",
				workspace_id: "ws-1",
				wa_id: "15550001111",
				phone_e164: "+15550001111",
				subscriber_status: "subscribed",
			},
		],
		channels: [
			{
				id: "ch-1",
				workspace_id: "ws-1",
				provider: "meta_whatsapp_cloud",
				is_active: true,
				phone_number_id: "pn-1",
				waba_id: wabaId,
				provider_account_id: input.secondWaba ? "pa-2" : "pa-1",
				display_name: null,
				mm_api_enabled: input.mmApiEnabled,
				marketing_send_mode: input.mode,
				mm_api_message_activity_sharing: true,
			},
		],
		whatsapp_provider_accounts: [
			providerAccount({
				id: "pa-1",
				wabaId: "waba-1",
				kind: "meta-access-token",
				isDefault: true,
			}),
			providerAccount({
				id: "pa-2",
				wabaId: "waba-2",
				kind: "meta-access-token-2",
				isDefault: false,
			}),
		],
		templates: [
			{
				id: "tpl-1",
				workspace_id: "ws-1",
				channel_id: "ch-1",
				name: "spring_promo",
				locale,
				category: input.category,
				status: "approved",
				body: "Synthetic promo",
				updated_at: "2026-11-16T08:00:00.000Z",
			},
		],
		campaign_recipients: [
			{
				id: "rcpt-1",
				workspace_id: "ws-1",
				campaign_id: "camp-1",
				contact_id: "contact-1",
				message_id: "msg-1",
				status: "accepted",
				error_code: null,
				error_message: null,
				failed_at: null,
			},
		],
	};
};

const job = () =>
	({
		id: "job-1",
		workspace_id: "ws-1",
		job_type: "message.dispatch",
		status: "running",
		payload: { messageId: "msg-1" },
		attempt_count: 1,
		max_attempts: 10,
	}) as never;

const run = async (tables: ReturnType<typeof seed>) => {
	const meta = createFakeMeta();
	vi.stubGlobal("fetch", meta.fetchImpl);
	const fake = createFakeSupabase(tables);
	const result = await dispatchMessageViaMetaInSupabase(fake.admin, job());
	const message = fake.rows("messages")[0] as Record<string, unknown>;
	return { meta, fake, result, message };
};

/** One worker attempt: "ok" | "completed_without_send" | the thrown error. */
const attempt = async (fake: ReturnType<typeof createFakeSupabase>) => {
	try {
		const result = await dispatchMessageViaMetaInSupabase(fake.admin, job());
		return result ? "ok" : "completed_without_send";
	} catch (error) {
		return error as Error & {
			metaErrorClass?: string;
			retryAfterMs?: number | null;
			metaRateLimitCode?: number;
		};
	}
};

/** META_SEND_GUARD / MESSAGE_STATUS_CAS as production runs them. */
const withProductionFlags = () => {
	beforeEach(() => {
		process.env.META_SEND_GUARD = "true";
		process.env.MESSAGE_STATUS_CAS = "true";
	});
	afterEach(() => {
		delete process.env.META_SEND_GUARD;
		delete process.env.MESSAGE_STATUS_CAS;
	});
};

const endpointOf = (url: string) =>
	/\/pn-1\/(marketing_messages|messages)$/.exec(url)?.[1];

afterEach(() => {
	vi.unstubAllGlobals();
});

type Expected =
	| { readonly endpoint: "messages" }
	| {
			readonly endpoint: "marketing_messages";
			readonly policy: "CLOUD_API_FALLBACK" | "STRICT";
	  }
	| { readonly endpoint: "refused" };

const MATRIX: ReadonlyArray<readonly [Mode, Category, boolean, Expected]> = [
	["cloud_api", "marketing", true, { endpoint: "messages" }],
	["cloud_api", "marketing", false, { endpoint: "messages" }],
	["cloud_api", "utility", true, { endpoint: "messages" }],
	["cloud_api", "utility", false, { endpoint: "messages" }],
	[
		"mm_api",
		"marketing",
		true,
		{ endpoint: "marketing_messages", policy: "CLOUD_API_FALLBACK" },
	],
	["mm_api", "marketing", false, { endpoint: "messages" }],
	["mm_api", "utility", true, { endpoint: "messages" }],
	["mm_api", "utility", false, { endpoint: "messages" }],
	[
		"mm_api_strict",
		"marketing",
		true,
		{ endpoint: "marketing_messages", policy: "STRICT" },
	],
	["mm_api_strict", "marketing", false, { endpoint: "refused" }],
	["mm_api_strict", "utility", true, { endpoint: "messages" }],
	["mm_api_strict", "utility", false, { endpoint: "messages" }],
];

describe("message.dispatch: marketing send routing", () => {
	it.each(
		MATRIX.filter(([, , , expected]) => expected.endpoint !== "refused"),
	)("mode %s × %s template × mm_api_enabled %s", async (mode, category, mmApiEnabled, expected) => {
		const { meta, result, message } = await run(
			seed({ mode, category, mmApiEnabled }),
		);
		expect(result).toBeDefined();
		expect(meta.posts).toHaveLength(1);
		const [post] = meta.posts;
		expect(endpointOf(post.url)).toBe(expected.endpoint);
		if (expected.endpoint === "marketing_messages") {
			expect(post.body.product_policy).toBe(expected.policy);
			expect(message.payload).toMatchObject({
				dispatchApi: "mm_api",
				mmProductPolicy: expected.policy,
			});
		} else {
			// Cloud API has no product_policy.
			expect("product_policy" in post.body).toBe(false);
			expect(message.payload).toMatchObject({ dispatchApi: "cloud_api" });
		}
		expect(post.body).toMatchObject({
			messaging_product: "whatsapp",
			// Cloud API sends E.164 (+…), the MM API the stored wa_id.
			to: expect.stringMatching(/^\+?15550001111$/),
			type: "template",
			template: { name: "spring_promo", language: { code: "en" } },
		});
		expect(message).toMatchObject({
			status: "accepted",
			provider_message_id: "wamid.synthetic-1",
		});
	});

	describe("mm_api_strict without MM API on the channel", () => {
		let warn: ReturnType<typeof vi.spyOn>;
		beforeEach(() => {
			warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		});
		afterEach(() => {
			warn.mockRestore();
		});

		it("refuses: no POST to either endpoint, message and recipient failed, job not retried", async () => {
			const { meta, fake, result, message } = await run(
				seed({
					mode: "mm_api_strict",
					category: "marketing",
					mmApiEnabled: false,
				}),
			);
			// Completed without a send (no throw → the worker does not retry).
			expect(result).toBeUndefined();
			expect(meta.fetchImpl).not.toHaveBeenCalled();
			expect(message).toMatchObject({
				status: "failed",
				error_code: "mm_api_strict_not_enabled",
				provider_message_id: null,
			});
			expect(fake.rows("campaign_recipients")[0]).toMatchObject({
				status: "failed",
				error_code: "mm_api_strict_not_enabled",
			});
			const events = warn.mock.calls
				.map(([line]) => {
					try {
						return JSON.parse(String(line)) as Record<string, unknown>;
					} catch {
						return null;
					}
				})
				.filter(
					(line) => line?.event === "message.dispatch.mm_api_strict_refused",
				);
			expect(events).toEqual([
				expect.objectContaining({
					level: "warn",
					reason: "mm_api_strict_not_enabled",
					outcome: "failed",
					workspaceId: "ws-1",
					messageId: "msg-1",
					channelId: "ch-1",
				}),
			]);
			// Ids and codes only: never the recipient.
			expect(JSON.stringify(events)).not.toContain("15550001111");
		});

		it("a re-run of the same job still never POSTs", async () => {
			const meta = createFakeMeta();
			vi.stubGlobal("fetch", meta.fetchImpl);
			const fake = createFakeSupabase(
				seed({
					mode: "mm_api_strict",
					category: "marketing",
					mmApiEnabled: false,
				}),
			);
			await dispatchMessageViaMetaInSupabase(fake.admin, job());
			await dispatchMessageViaMetaInSupabase(fake.admin, job());
			expect(meta.fetchImpl).not.toHaveBeenCalled();
		});
	});

	describe("per-WABA token", () => {
		it.each([
			["mm_api", true, "marketing_messages"],
			["cloud_api", true, "messages"],
		] as const)("mode %s: the channel's WABA slot token, not the workspace default", async (mode, mmApiEnabled, endpoint) => {
			const { meta } = await run(
				seed({ mode, category: "marketing", mmApiEnabled, secondWaba: true }),
			);
			expect(meta.posts).toHaveLength(1);
			expect(endpointOf(meta.posts[0].url)).toBe(endpoint);
			expect(meta.posts[0].authorization).toBe("Bearer token-second-waba");
		});

		it("the default WABA's channel uses the workspace default token", async () => {
			const { meta } = await run(
				seed({ mode: "mm_api", category: "marketing", mmApiEnabled: true }),
			);
			expect(meta.posts[0].authorization).toBe(
				"Bearer token-workspace-default",
			);
		});
	});

	describe("template language", () => {
		it.each([
			["mm_api", true, "marketing_messages"],
			["mm_api_strict", true, "marketing_messages"],
			["cloud_api", true, "messages"],
			["mm_api", false, "messages"],
		] as const)("mode %s (mm_api_enabled %s) sends the template's locale", async (mode, mmApiEnabled, endpoint) => {
			const { meta } = await run(
				seed({ mode, category: "marketing", mmApiEnabled, locale: "it" }),
			);
			expect(endpointOf(meta.posts[0].url)).toBe(endpoint);
			expect(meta.posts[0].body.template).toMatchObject({
				name: "spring_promo",
				language: { code: "it" },
			});
		});
	});

	describe("pinned template version: routes on the live templates.category (send guard on, as in production)", () => {
		withProductionFlags();

		// [mode, live category, pinned version category, mm_api_enabled, expected]
		const PINNED: ReadonlyArray<
			readonly [Mode, Category, Category, boolean, Expected]
		> = [
			// Meta reclassified UTILITY → MARKETING after the version was pinned.
			[
				"mm_api",
				"marketing",
				"utility",
				true,
				{ endpoint: "marketing_messages", policy: "CLOUD_API_FALLBACK" },
			],
			[
				"mm_api_strict",
				"marketing",
				"utility",
				true,
				{ endpoint: "marketing_messages", policy: "STRICT" },
			],
			["mm_api_strict", "marketing", "utility", false, { endpoint: "refused" }],
			// Reclassified MARKETING → UTILITY: fallback mode stays off
			// /marketing_messages (134100) …
			["mm_api", "utility", "marketing", true, { endpoint: "messages" }],
			// … strict mode still treats it as marketing (either says MARKETING).
			[
				"mm_api_strict",
				"utility",
				"marketing",
				true,
				{ endpoint: "marketing_messages", policy: "STRICT" },
			],
			["mm_api_strict", "utility", "marketing", false, { endpoint: "refused" }],
			["mm_api", "utility", "utility", true, { endpoint: "messages" }],
			["cloud_api", "marketing", "marketing", true, { endpoint: "messages" }],
		];

		it.each(
			PINNED,
		)("mode %s, live %s, pinned version %s, mm_api_enabled %s", async (mode, category, pinnedVersionCategory, mmApiEnabled, expected) => {
			const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
			try {
				const { meta, fake, result, message } = await run(
					seed({ mode, category, pinnedVersionCategory, mmApiEnabled }),
				);
				if (expected.endpoint === "refused") {
					expect(result).toBeUndefined();
					expect(meta.fetchImpl).not.toHaveBeenCalled();
					expect(message).toMatchObject({
						status: "failed",
						error_code: "mm_api_strict_not_enabled",
					});
					expect(fake.rows("campaign_recipients")[0]).toMatchObject({
						status: "failed",
						error_code: "mm_api_strict_not_enabled",
					});
					return;
				}
				expect(meta.posts).toHaveLength(1);
				const [post] = meta.posts;
				expect(endpointOf(post.url)).toBe(expected.endpoint);
				if (expected.endpoint === "marketing_messages") {
					expect(post.body.product_policy).toBe(expected.policy);
				} else {
					expect("product_policy" in post.body).toBe(false);
				}
				expect(message).toMatchObject({
					status: "accepted",
					provider_message_id: "wamid.synthetic-1",
					payload: { dispatch: { state: "accepted" } },
				});
			} finally {
				warn.mockRestore();
			}
		});
	});

	describe("MM API error responses through handleFailedMetaSend", () => {
		describe.each([
			["send guard off", false],
			["send guard on (production)", true],
		] as const)("%s", (_label, guard) => {
			beforeEach(() => {
				if (guard) {
					process.env.META_SEND_GUARD = "true";
					process.env.MESSAGE_STATUS_CAS = "true";
				}
			});
			afterEach(() => {
				delete process.env.META_SEND_GUARD;
				delete process.env.MESSAGE_STATUS_CAS;
			});

			const mmFake = (errors: MetaErrorReply[]) => {
				const meta = createFakeMeta(errors);
				vi.stubGlobal("fetch", meta.fetchImpl);
				const fake = createFakeSupabase(
					seed({ mode: "mm_api", category: "marketing", mmApiEnabled: true }),
				);
				return { meta, fake };
			};

			it.each([
				[134100, 400],
				// HTTP 500 *with* a Graph code: a rejection, never "outcome unknown".
				[134102, 500],
				[131055, 400],
				[132018, 400],
			])("%i (HTTP %i) marks the message failed without throwing (no retry)", async (code, status) => {
				const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
				try {
					const { meta, fake } = mmFake([{ status, code }]);
					expect(await attempt(fake)).toBe("completed_without_send");
					expect(endpointOf(meta.posts[0].url)).toBe("marketing_messages");
					const message = fake.rows("messages")[0] as Record<string, unknown>;
					expect(message).toMatchObject({
						status: "failed",
						error_code: `meta_mm_${code}`,
						provider_message_id: null,
					});
					expect(fake.rows("campaign_recipients")[0]).toMatchObject({
						status: "failed",
						error_code: `meta_mm_${code}`,
					});
				} finally {
					warn.mockRestore();
				}
			});

			it.each([
				134101, 131009,
			])("%i throws a backoff error with a 10-minute hint, so the worker retries; the retry sends", async (code) => {
				const { meta, fake } = mmFake([{ status: 400, code }]);
				const first = await attempt(fake);
				expect(first).toBeInstanceOf(Error);
				expect(first).toMatchObject({
					metaErrorClass: "backoff",
					retryAfterMs: 600_000,
				});
				expect(
					(first as { metaRateLimitCode?: number }).metaRateLimitCode,
				).toBeUndefined();
				expect(fake.rows("messages")[0]).toMatchObject({
					error_code: `meta_mm_${code}`,
				});
				// The worker's retry: Meta accepts this time.
				expect(await attempt(fake)).toBe("ok");
				expect(meta.posts).toHaveLength(2);
				expect(fake.rows("messages")[0]).toMatchObject({
					status: "accepted",
					provider_message_id: "wamid.synthetic-2",
				});
			});

			it("131009 on Cloud API stays a permanent invalid parameter", async () => {
				const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
				try {
					const meta = createFakeMeta([{ status: 400, code: 131009 }]);
					vi.stubGlobal("fetch", meta.fetchImpl);
					const fake = createFakeSupabase(
						seed({
							mode: "cloud_api",
							category: "marketing",
							mmApiEnabled: true,
						}),
					);
					expect(await attempt(fake)).toBe("completed_without_send");
					expect(endpointOf(meta.posts[0].url)).toBe("messages");
					expect(fake.rows("messages")[0]).toMatchObject({
						status: "failed",
						error_code: "meta_131009",
					});
				} finally {
					warn.mockRestore();
				}
			});
		});
	});
});
