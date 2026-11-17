// BORD-1109: provider media links are minted at dispatch (send time) and are
// never persisted. Exercised against a fake Meta Graph endpoint with real
// offline S3 presigning (dummy, non-functional credentials).

import { resetStorageClientForTests } from "@repo/storage";
import { buildMediaRoutePath } from "@repo/storage/media-url";
import {
	MediaLinkResolutionError,
	type TemplateComponent,
} from "@repo/whatsapp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dispatchMessageViaMetaInSupabase } from "../messages";
import { resolveChannelAccessToken } from "../provider-accounts";
import { createFakeSupabase } from "./support/fake-supabase";

vi.mock("../../broadcast", () => ({ broadcastEvent: vi.fn() }));
vi.mock("../provider-accounts", async (importOriginal) => ({
	...(await importOriginal<typeof import("../provider-accounts")>()),
	resolveChannelAccessToken: vi.fn(async () => "test-token"),
}));

const WS = "3f1c2b8e-1d2a-4c5b-9e7f-0a1b2c3d4e5f";
const OTHER_WS = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const BUCKET = "sb12-media-test-eu-south-1";
const S3_HOST = `${BUCKET}.s3.eu-south-1.amazonaws.com`;
const LEGACY = "https://minio-legacy.example.up.railway.app";
const ATTACHMENT_KEY = `attachments/${WS}/conv-1/photo.jpg`;
const ASSET_KEY = `assets/${WS}/hero.png`;
const ROUTE_URL = `https://app.example.test${buildMediaRoutePath({
	bucket: "workspace-assets",
	key: ASSET_KEY,
})}`;
const CANONICAL_URL = `https://${S3_HOST}/workspace-attachments/${ATTACHMENT_KEY}`;
const LEGACY_URL = `${LEGACY}/workspace-attachments/${ATTACHMENT_KEY}`;
const EXTERNAL_URL = "https://cdn.example.org/photo.jpg";

const stubRealS3 = (privateMedia: boolean) => {
	vi.stubEnv("STORAGE_DRIVER", "aws_s3");
	vi.stubEnv("STORAGE_REGION", "eu-south-1");
	vi.stubEnv("STORAGE_BUCKET", BUCKET);
	vi.stubEnv("STORAGE_ACCESS_KEY", "test-access-key-id");
	vi.stubEnv("STORAGE_SECRET_KEY", "test-secret-value");
	vi.stubEnv("STORAGE_ENDPOINT", "");
	vi.stubEnv("STORAGE_PUBLIC_URL", "");
	vi.stubEnv("STORAGE_FORCE_PATH_STYLE", "");
	vi.stubEnv("STORAGE_LEGACY_PUBLIC_URLS", LEGACY);
	vi.stubEnv("STORAGE_PRIVATE_MEDIA", privateMedia ? "true" : "false");
	vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.test");
};

/** The pre-S3 MinIO layout, flag off (what the stored legacy URLs came from). */
const stubMinio = () => {
	vi.stubEnv("STORAGE_DRIVER", "s3_compatible");
	vi.stubEnv("STORAGE_ENDPOINT", "http://minio.internal.test:9000");
	vi.stubEnv("STORAGE_PUBLIC_URL", LEGACY);
	vi.stubEnv("STORAGE_REGION", "");
	vi.stubEnv("STORAGE_BUCKET", "");
	vi.stubEnv("STORAGE_ACCESS_KEY", "test-access-key-id");
	vi.stubEnv("STORAGE_SECRET_KEY", "test-secret-value");
	vi.stubEnv("STORAGE_LEGACY_PUBLIC_URLS", "");
	vi.stubEnv("STORAGE_PRIVATE_MEDIA", "");
	vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.test");
};

/** Fake Meta: records every POST body. */
const createFakeMeta = () => {
	const posts: Array<{ url: string; body: Record<string, unknown> }> = [];
	const fetchImpl = vi.fn(async (url: string, init: { body?: string }) => {
		posts.push({ url, body: JSON.parse(String(init.body)) });
		return new Response(
			JSON.stringify({
				messaging_product: "whatsapp",
				contacts: [{ input: "15550001111", wa_id: "15550001111" }],
				messages: [{ id: `wamid.sent-${posts.length}` }],
			}),
			{ status: 200 },
		);
	});
	return { posts, fetchImpl };
};

const headerComponents = (
	link: string,
	type: "image" | "video" | "document" = "image",
): TemplateComponent[] => [
	{ type: "header", parameters: [{ type, [type]: { link } }] },
	{ type: "body", parameters: [{ type: "text", text: "Ada" }] },
];

const seedTables = (
	messageOverrides: Record<string, unknown>,
	options: { readonly marketing?: boolean; readonly template?: boolean } = {},
) => ({
	workspaces: [
		{
			id: WS,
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
			workspace_id: WS,
			conversation_id: "conv-1",
			channel_id: "ch-1",
			contact_id: "contact-1",
			provider_message_id: null,
			direction: "outbound",
			status: "queued",
			send_mode: "freeform",
			body: "hello",
			template_name: null,
			error_code: null,
			payload: {},
			created_at: "2026-11-17T09:00:00.000Z",
			updated_at: "2026-11-17T09:00:00.000Z",
			...messageOverrides,
		},
	],
	conversations: [
		{ id: "conv-1", workspace_id: WS, service_window_state: "open" },
	],
	contacts: [
		{
			id: "contact-1",
			workspace_id: WS,
			wa_id: "15550001111",
			phone_e164: "+15550001111",
			subscriber_status: "subscribed",
		},
	],
	channels: [
		{
			id: "ch-1",
			workspace_id: WS,
			provider: "meta_whatsapp_cloud",
			is_active: true,
			phone_number_id: "pn-1",
			waba_id: "waba-1",
			...(options.marketing
				? { mm_api_enabled: true, marketing_send_mode: "mm_api" }
				: {}),
		},
	],
	templates:
		options.template || options.marketing
			? [
					{
						id: "tpl-1",
						workspace_id: WS,
						channel_id: "ch-1",
						name: "promo",
						locale: "en",
						category: options.marketing ? "marketing" : "utility",
						status: "approved",
						body: "Promo",
						updated_at: "2026-11-17T08:00:00.000Z",
					},
				]
			: [],
});

const mediaMessage = (mediaUrl: string) => ({
	send_mode: "media",
	body: "",
	media_type: "image",
	media_url: mediaUrl,
	payload: { sendMode: "media", mediaUrl, mediaType: "image" },
});

const templateMessage = (components: TemplateComponent[]) => ({
	send_mode: "template",
	template_name: "promo",
	body: null,
	payload: {
		sendMode: "template",
		templateLocale: "en",
		templateComponents: components,
		headerImageUrl: (
			components[0]?.parameters?.[0] as { image?: { link: string } }
		)?.image?.link,
	},
});

const job = (attempt = 1) =>
	({
		id: "job-1",
		workspace_id: WS,
		job_type: "message.dispatch",
		status: "running",
		payload: { messageId: "msg-1" },
		attempt_count: attempt,
		max_attempts: 10,
	}) as never;

const attempt = async (
	fake: ReturnType<typeof createFakeSupabase>,
	attemptNumber = 1,
) => {
	try {
		const result = await dispatchMessageViaMetaInSupabase(
			fake.admin,
			job(attemptNumber),
		);
		return result ? "ok" : "completed_without_send";
	} catch (error) {
		return error as Error & Record<string, unknown>;
	}
};

const message = (fake: ReturnType<typeof createFakeSupabase>) =>
	fake.rows("messages")[0] as Record<string, unknown> & {
		payload: Record<string, unknown>;
	};

const expectPresigned = (link: unknown, physicalPath: string) => {
	const url = new URL(String(link));
	expect(url.host).toBe(S3_HOST);
	expect(decodeURIComponent(url.pathname)).toBe(physicalPath);
	expect(url.searchParams.get("X-Amz-Expires")).toBe("3600");
	expect(url.searchParams.get("X-Amz-Signature")).toBeTruthy();
};

/** No table row may carry a minted (presigned) link. */
const expectNothingPresignedPersisted = (
	fake: ReturnType<typeof createFakeSupabase>,
) => {
	for (const table of ["messages", "message_events", "audit_logs"]) {
		expect(JSON.stringify(fake.rows(table))).not.toContain("X-Amz-Signature");
	}
};

const dispatchRequestedEvent = (fake: ReturnType<typeof createFakeSupabase>) =>
	fake
		.rows("message_events")
		.find((row) => row.event_type === "provider.dispatch_requested") as
		| { payload: unknown }
		| undefined;

describe("dispatchMessageViaMetaInSupabase — provider media links (BORD-1109)", () => {
	let meta: ReturnType<typeof createFakeMeta>;

	beforeEach(() => {
		resetStorageClientForTests();
		meta = createFakeMeta();
		vi.stubGlobal("fetch", meta.fetchImpl);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
		resetStorageClientForTests();
		delete process.env.META_SEND_GUARD;
	});

	describe("media sends (payload.mediaUrl → [type].link)", () => {
		it("flag off: an /api/media route URL is presigned on the wire, the stored URL is persisted", async () => {
			stubRealS3(false);
			const fake = createFakeSupabase(seedTables(mediaMessage(ROUTE_URL)));
			expect(await attempt(fake)).toBe("ok");
			expect(meta.posts).toHaveLength(1);
			expectPresigned(
				(meta.posts[0]?.body.image as { link: string }).link,
				`/workspace-assets/${ASSET_KEY}`,
			);
			expect(message(fake).payload.dispatchRequest).toMatchObject({
				image: { link: ROUTE_URL },
			});
			expect(dispatchRequestedEvent(fake)?.payload).toMatchObject({
				image: { link: ROUTE_URL },
			});
			expectNothingPresignedPersisted(fake);
		});

		it("flag on: a canonical private-S3 URL is presigned", async () => {
			stubRealS3(true);
			const fake = createFakeSupabase(seedTables(mediaMessage(CANONICAL_URL)));
			expect(await attempt(fake)).toBe("ok");
			expectPresigned(
				(meta.posts[0]?.body.image as { link: string }).link,
				`/workspace-attachments/${ATTACHMENT_KEY}`,
			);
			expect(message(fake)).toMatchObject({ status: "accepted" });
			expectNothingPresignedPersisted(fake);
		});

		it("flag on: external links and other workspaces' objects pass through unchanged", async () => {
			stubRealS3(true);
			const foreign = `https://${S3_HOST}/workspace-attachments/attachments/${OTHER_WS}/c/x.jpg`;
			for (const link of [EXTERNAL_URL, foreign]) {
				meta.posts.length = 0;
				const fake = createFakeSupabase(seedTables(mediaMessage(link)));
				expect(await attempt(fake)).toBe("ok");
				expect(meta.posts[0]?.body.image).toEqual({ link });
			}
		});

		it.each([
			["MinIO env", stubMinio],
			["aws_s3 env", () => stubRealS3(false)],
		])("flag off (%s): a legacy MinIO URL is sent byte-identically to before", async (_label, stub) => {
			stub();
			const fake = createFakeSupabase(seedTables(mediaMessage(LEGACY_URL)));
			expect(await attempt(fake)).toBe("ok");
			expect(meta.posts[0]?.body.image).toEqual({ link: LEGACY_URL });
			// Wire body === the persisted dispatchRequest (the pre-change body).
			expect(meta.posts[0]?.body).toEqual(
				message(fake).payload.dispatchRequest,
			);
		});

		it("an /api/media path on another host is sent unchanged, flag off and on (PR #1618 review N3)", async () => {
			const foreignRoute = `https://cdn.example.org${buildMediaRoutePath({
				bucket: "workspace-assets",
				key: ASSET_KEY,
			})}`;
			for (const privateMedia of [false, true]) {
				stubRealS3(privateMedia);
				resetStorageClientForTests();
				const fake = createFakeSupabase(seedTables(mediaMessage(foreignRoute)));
				expect(await attempt(fake)).toBe("ok");
			}
			expect(
				meta.posts.map((post) => (post.body.image as { link: string }).link),
			).toEqual([foreignRoute, foreignRoute]);
		});

		it("uses media_s3_key when the row has one", async () => {
			stubRealS3(true);
			const fake = createFakeSupabase(
				seedTables({
					...mediaMessage(LEGACY_URL),
					media_s3_key: `workspace-attachments/${ATTACHMENT_KEY}`,
				}),
			);
			expect(await attempt(fake)).toBe("ok");
			expectPresigned(
				(meta.posts[0]?.body.image as { link: string }).link,
				`/workspace-attachments/${ATTACHMENT_KEY}`,
			);
		});
	});

	describe("template header links (inbox headerImageUrl, transactional, campaign runtimeComponents)", () => {
		it("flag off: a library-picked /api/media header is presigned; components are persisted as stored", async () => {
			stubRealS3(false);
			const fake = createFakeSupabase(
				seedTables(templateMessage(headerComponents(ROUTE_URL)), {
					template: true,
				}),
			);
			expect(await attempt(fake)).toBe("ok");
			const template = meta.posts[0]?.body.template as {
				components: Array<{ parameters: Array<Record<string, unknown>> }>;
			};
			expectPresigned(
				(template.components[0]?.parameters[0]?.image as { link: string }).link,
				`/workspace-assets/${ASSET_KEY}`,
			);
			expect(template.components[1]).toEqual(headerComponents(ROUTE_URL)[1]);
			expect(message(fake).payload.templateComponents).toEqual(
				headerComponents(ROUTE_URL),
			);
			expect(message(fake).payload.headerImageUrl).toBe(ROUTE_URL);
			expectNothingPresignedPersisted(fake);
		});

		it("flag on: canonical S3 document and video headers are presigned", async () => {
			stubRealS3(true);
			for (const type of ["document", "video"] as const) {
				meta.posts.length = 0;
				const fake = createFakeSupabase(
					seedTables(templateMessage(headerComponents(CANONICAL_URL, type)), {
						template: true,
					}),
				);
				expect(await attempt(fake)).toBe("ok");
				const template = meta.posts[0]?.body.template as {
					components: Array<{ parameters: Array<Record<string, unknown>> }>;
				};
				expectPresigned(
					(template.components[0]?.parameters[0]?.[type] as { link: string })
						.link,
					`/workspace-attachments/${ATTACHMENT_KEY}`,
				);
			}
		});

		it("MM API: header links in the marketing components are presigned", async () => {
			stubRealS3(true);
			const fake = createFakeSupabase(
				seedTables(templateMessage(headerComponents(CANONICAL_URL)), {
					marketing: true,
				}),
			);
			expect(await attempt(fake)).toBe("ok");
			expect(meta.posts[0]?.url).toContain("/marketing_messages");
			const template = meta.posts[0]?.body.template as {
				components: Array<{ parameters: Array<Record<string, unknown>> }>;
			};
			expectPresigned(
				(template.components[0]?.parameters[0]?.image as { link: string }).link,
				`/workspace-attachments/${ATTACHMENT_KEY}`,
			);
			expectNothingPresignedPersisted(fake);
		});

		it("flag off: a legacy MinIO header link is unchanged", async () => {
			stubRealS3(false);
			const fake = createFakeSupabase(
				seedTables(templateMessage(headerComponents(LEGACY_URL)), {
					template: true,
				}),
			);
			expect(await attempt(fake)).toBe("ok");
			expect(meta.posts[0]?.body).toEqual(
				message(fake).payload.dispatchRequest,
			);
			expect(JSON.stringify(meta.posts[0]?.body)).toContain(LEGACY_URL);
		});
	});

	it("interactive header links are presigned (flag on)", async () => {
		stubRealS3(true);
		const fake = createFakeSupabase(
			seedTables({
				send_mode: "interactive",
				body: "Pick one",
				payload: {
					sendMode: "interactive",
					interactiveType: "button",
					interactiveBody: "Pick one",
					interactiveHeader: { type: "image", image: { link: CANONICAL_URL } },
					interactiveButtons: [{ id: "a", title: "A" }],
				},
			}),
		);
		expect(await attempt(fake)).toBe("ok");
		const interactive = meta.posts[0]?.body.interactive as {
			header: { image: { link: string } };
		};
		expectPresigned(
			interactive.header.image.link,
			`/workspace-attachments/${ATTACHMENT_KEY}`,
		);
	});

	describe("presign failure", () => {
		// aws_s3 without STORAGE_REGION: createPresignedGetUrl throws.
		const stubBrokenSigner = () => {
			stubRealS3(true);
			vi.stubEnv("STORAGE_REGION", "");
		};

		it.each([
			["off", undefined],
			["on", "true"],
		])("META_SEND_GUARD %s: fails the send as transient without a POST, then a retry sends", async (_label, guard) => {
			if (guard) process.env.META_SEND_GUARD = guard;
			stubBrokenSigner();
			const fake = createFakeSupabase(seedTables(mediaMessage(ROUTE_URL)));
			const failure = await attempt(fake);
			expect(failure).toBeInstanceOf(MediaLinkResolutionError);
			expect(failure).toMatchObject({
				message: "media_link_presign_failed",
				metaErrorClass: "transient",
				retryable: true,
			});
			expect(meta.fetchImpl).not.toHaveBeenCalled();
			expect(message(fake)).toMatchObject({
				status: "failed",
				error_code: "media_link_presign_failed",
				provider_message_id: null,
			});
			// Nothing was claimed: no in-flight/unknown dispatch state to block a retry.
			expect(message(fake).payload.dispatch).toBeUndefined();

			// The signer recovers; the worker's bounded retry sends once.
			vi.stubEnv("STORAGE_REGION", "eu-south-1");
			resetStorageClientForTests();
			expect(await attempt(fake, 2)).toBe("ok");
			expect(meta.posts).toHaveLength(1);
			expectPresigned(
				(meta.posts[0]?.body.image as { link: string }).link,
				`/workspace-assets/${ASSET_KEY}`,
			);
		});

		describe("another attempt claimed or sent the message meanwhile (PR #1618 review N1)", () => {
			const RECIPIENT = {
				id: "rcpt-1",
				workspace_id: WS,
				campaign_id: "camp-1",
				message_id: "msg-1",
				status: "queued",
			};

			/**
			 * Runs `concurrent` after this attempt loaded the message and passed the
			 * send guards, before its link mint fails: the window in which a
			 * duplicate job or a stale-lease re-claim races the winning attempt.
			 */
			const interleave = (concurrent: () => Promise<unknown>) => {
				vi.mocked(resolveChannelAccessToken).mockImplementationOnce(
					async () => {
						await concurrent();
						return "test-token";
					},
				);
			};

			const expectNoDispatchFailure = (
				fake: ReturnType<typeof createFakeSupabase>,
				recipient: Record<string, unknown>,
			) => {
				expect(meta.fetchImpl).not.toHaveBeenCalled();
				expect(
					fake.rows("message_events").map((row) => row.event_type),
				).not.toContain("provider.dispatch_failed");
				expect(fake.rows("audit_logs").map((row) => row.action)).not.toContain(
					"message.dispatch_failed",
				);
				expect(fake.rows("campaign_recipients")).toEqual([recipient]);
			};

			it.each([
				["off", undefined],
				["on", "true"],
			])("META_SEND_GUARD %s: a sent message stays sent and the attempt returns the accepted result", async (_label, guard) => {
				if (guard) process.env.META_SEND_GUARD = guard;
				stubBrokenSigner();
				const recipient = { ...RECIPIENT, status: "sent" };
				const fake = createFakeSupabase({
					...seedTables(mediaMessage(ROUTE_URL)),
					campaign_recipients: [recipient],
				});
				let sentRow: Record<string, unknown> = {};
				interleave(async () => {
					await fake.admin
						.from("messages")
						.update({
							status: "sent",
							provider_message_id: "wamid.other-attempt",
						})
						.eq("id", "msg-1");
					sentRow = structuredClone(message(fake));
				});
				expect(await attempt(fake)).toBe("ok");
				expect(sentRow).toMatchObject({
					status: "sent",
					provider_message_id: "wamid.other-attempt",
					error_code: null,
				});
				expect(message(fake)).toEqual(sentRow);
				expectNoDispatchFailure(fake, recipient);
			});

			it.each([
				["submitting", "off", undefined],
				["submitting", "on", "true"],
				["unknown", "off", undefined],
				["unknown", "on", "true"],
			])("dispatch state %s (META_SEND_GUARD %s): nothing is written, the mint error is rethrown for a retry", async (state, _label, guard) => {
				if (guard) process.env.META_SEND_GUARD = guard;
				stubBrokenSigner();
				const recipient = { ...RECIPIENT };
				const fake = createFakeSupabase({
					...seedTables(mediaMessage(ROUTE_URL)),
					campaign_recipients: [recipient],
				});
				let heldRow: Record<string, unknown> = {};
				interleave(async () => {
					await fake.admin
						.from("messages")
						.update({
							...(state === "unknown"
								? { status: "failed", error_code: "dispatch_outcome_unknown" }
								: {}),
							payload: {
								...message(fake).payload,
								dispatch: {
									state,
									jobId: "job-other",
									startedAt: new Date().toISOString(),
								},
							},
						})
						.eq("id", "msg-1");
					heldRow = structuredClone(message(fake));
				});
				expect(await attempt(fake)).toBeInstanceOf(MediaLinkResolutionError);
				expect(message(fake)).toEqual(heldRow);
				expectNoDispatchFailure(fake, recipient);
			});
		});

		it("MM API: fails before the marketing POST", async () => {
			stubBrokenSigner();
			const fake = createFakeSupabase(
				seedTables(templateMessage(headerComponents(ROUTE_URL)), {
					marketing: true,
				}),
			);
			expect(await attempt(fake)).toBeInstanceOf(MediaLinkResolutionError);
			expect(meta.fetchImpl).not.toHaveBeenCalled();
			expect(message(fake)).toMatchObject({
				status: "failed",
				error_code: "media_link_presign_failed",
			});
		});
	});
});
