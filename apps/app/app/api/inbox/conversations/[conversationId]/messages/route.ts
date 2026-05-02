import { analytics } from "@repo/analytics/server";
import { auth } from "@repo/auth/server";
import {
	appendOutboundMessage,
	autoAssignConversationOnReply,
	createAdminClient,
	listConversationMessages,
	markConversationRead,
} from "@repo/database";
import { NextResponse } from "next/server";
import { z } from "zod";
import { publicUrlToStorageKey } from "@/lib/asset-url";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

const sendModeSchema = z.enum(["freeform", "template", "interactive", "media"]);
const DEFAULT_MESSAGE_LIMIT = 50;
const MAX_MESSAGE_LIMIT = 200;

const cursorDateSchema = z.string().datetime({ offset: true });

const cursorIdSchema = z.string().trim().min(1).max(128).uuid();

const messageSyncQuerySchema = z
	.object({
		limit: z.coerce
			.number()
			.int()
			.positive()
			.optional()
			.transform((value) =>
				Math.min(value ?? DEFAULT_MESSAGE_LIMIT, MAX_MESSAGE_LIMIT),
			),
		afterCreatedAt: cursorDateSchema.optional(),
		afterId: cursorIdSchema.optional(),
		beforeCreatedAt: cursorDateSchema.optional(),
		beforeId: cursorIdSchema.optional(),
		// BORD-513 prerequisite: lets the inbox cache pick up status mutations
		// (sent → delivered → read → failed) on rows it has already cached.
		updatedAfter: cursorDateSchema.optional(),
		updatedAfterId: cursorIdSchema.optional(),
	})
	.superRefine((value, context) => {
		const hasAfterCreatedAt = Boolean(value.afterCreatedAt);
		const hasAfterId = Boolean(value.afterId);
		const hasBeforeCreatedAt = Boolean(value.beforeCreatedAt);
		const hasBeforeId = Boolean(value.beforeId);
		const hasUpdatedAfter = Boolean(value.updatedAfter);
		const hasUpdatedAfterId = Boolean(value.updatedAfterId);

		if (hasAfterCreatedAt !== hasAfterId) {
			context.addIssue({
				code: z.ZodIssueCode.custom,
				message: "afterCreatedAt and afterId must be provided together",
				path: [hasAfterCreatedAt ? "afterId" : "afterCreatedAt"],
			});
		}

		if (hasBeforeCreatedAt !== hasBeforeId) {
			context.addIssue({
				code: z.ZodIssueCode.custom,
				message: "beforeCreatedAt and beforeId must be provided together",
				path: [hasBeforeCreatedAt ? "beforeId" : "beforeCreatedAt"],
			});
		}

		if (hasUpdatedAfter !== hasUpdatedAfterId) {
			context.addIssue({
				code: z.ZodIssueCode.custom,
				message: "updatedAfter and updatedAfterId must be provided together",
				path: [hasUpdatedAfter ? "updatedAfterId" : "updatedAfter"],
			});
		}

		if (
			(hasAfterCreatedAt || hasAfterId) &&
			(hasBeforeCreatedAt || hasBeforeId)
		) {
			context.addIssue({
				code: z.ZodIssueCode.custom,
				message: "after and before cursors are mutually exclusive",
				path: ["afterCreatedAt"],
			});
		}

		if (hasUpdatedAfter && (hasAfterCreatedAt || hasBeforeCreatedAt)) {
			context.addIssue({
				code: z.ZodIssueCode.custom,
				message: "updatedAfter is mutually exclusive with after/before cursors",
				path: ["updatedAfter"],
			});
		}
	});

const sendMessageSchema = z
	.object({
		// body is optional for media sends (caption); required for freeform/template
		body: z.string().trim().max(4096).optional().default(""),
		sendMode: sendModeSchema.default("freeform"),
		templateName: z.string().trim().min(1).max(256).optional(),
		templateLocale: z.string().trim().min(2).max(20).optional(),
		clientMessageId: z.string().trim().min(1).max(128).optional(),
		templateComponents: z
			.array(
				z.object({
					type: z.enum(["header", "body", "footer", "button"]),
					sub_type: z.string().optional(),
					index: z.number().optional(),
					parameters: z
						.array(
							z
								.object({
									type: z.string(),
									text: z.string().optional(),
									image: z
										.object({
											id: z.string().min(1).optional(),
											link: z.string().url().optional(),
										})
										.refine(
											(image) => Boolean(image.id) !== Boolean(image.link),
											{
												message: "image must include exactly one of id or link",
											},
										)
										.optional(),
								})
								.superRefine((parameter, context) => {
									if (parameter.type !== "image") return;
									if (!parameter.image) {
										context.addIssue({
											code: z.ZodIssueCode.custom,
											message: "image parameter requires image data",
											path: ["image"],
										});
									}
								}),
						)
						.optional(),
				}),
			)
			.optional(),
		mediaUrl: z.string().url().optional(),
		mediaType: z.enum(["image", "video", "document", "audio"]).optional(),
		mediaCaption: z.string().trim().max(1024).optional(),
		mediaFilename: z.string().trim().max(256).optional(),
	})
	.superRefine((value, context) => {
		if (value.sendMode !== "media" && (!value.body || value.body.length < 1)) {
			context.addIssue({
				code: z.ZodIssueCode.custom,
				message: "body is required for freeform and template sends",
				path: ["body"],
			});
		}
		if (value.sendMode === "template" && !value.templateName) {
			context.addIssue({
				code: z.ZodIssueCode.custom,
				message: "templateName is required when sendMode is template",
				path: ["templateName"],
			});
		}
		if (value.sendMode !== "template" && value.templateName) {
			context.addIssue({
				code: z.ZodIssueCode.custom,
				message: "templateName is only allowed when sendMode is template",
				path: ["templateName"],
			});
		}
		if (value.sendMode === "media") {
			if (!value.mediaUrl) {
				context.addIssue({
					code: z.ZodIssueCode.custom,
					message: "mediaUrl is required when sendMode is media",
					path: ["mediaUrl"],
				});
			}
			if (!value.mediaType) {
				context.addIssue({
					code: z.ZodIssueCode.custom,
					message: "mediaType is required when sendMode is media",
					path: ["mediaType"],
				});
			}
		}
		if (value.sendMode !== "media" && (value.mediaUrl || value.mediaType)) {
			context.addIssue({
				code: z.ZodIssueCode.custom,
				message: "mediaUrl/mediaType are only allowed when sendMode is media",
				path: ["mediaUrl"],
			});
		}
	});

const resolveAuthorLabel = (
	metadata: Record<string, unknown> | undefined,
	email: string | undefined,
) => {
	const firstName =
		typeof metadata?.first_name === "string" ? metadata.first_name.trim() : "";
	const lastName =
		typeof metadata?.last_name === "string" ? metadata.last_name.trim() : "";
	const fullName = [firstName, lastName].filter(Boolean).join(" ");
	if (fullName) return fullName;
	for (const key of ["full_name", "name", "display_name"]) {
		const value = metadata?.[key];
		if (typeof value === "string" && value.trim()) return value.trim();
	}
	return email?.split("@")[0] || "Operator";
};

const resolveInboxAccess = async () => {
	const authState = await auth();
	if (!authState.userId) {
		throw new Error("unauthenticated");
	}

	const access = await resolveOperatorWorkspaceAccessForRequest({
		userId: authState.userId,
		email: authState.user?.email,
		emailConfirmed: Boolean(authState.user?.email_confirmed_at),
	});

	if (access.status !== "active" || !access.workspace) {
		throw new Error("forbidden");
	}

	return {
		userId: authState.userId,
		workspaceId: access.workspace.id,
		authorLabel: resolveAuthorLabel(
			authState.user?.user_metadata as Record<string, unknown> | undefined,
			authState.user?.email,
		),
	};
};

interface RouteContext {
	readonly params: Promise<{
		readonly conversationId: string;
	}>;
}

const validateConversationId = (conversationId: string) => {
	const normalized = conversationId.trim();
	if (!normalized || normalized.length > 128) {
		throw new Error("invalid_conversation_id");
	}
	return normalized;
};

const imageHeaderReferencesFromComponents = (
	components: readonly import("@repo/whatsapp").TemplateComponent[] | undefined,
): { readonly links: string[]; readonly mediaIds: string[] } => {
	const references = { links: [] as string[], mediaIds: [] as string[] };
	if (!components) return references;
	for (const component of components) {
		if (component.type !== "header") continue;
		for (const parameter of component.parameters ?? []) {
			const image = parameter.image;
			if (
				parameter.type !== "image" ||
				typeof image !== "object" ||
				image === null ||
				Array.isArray(image)
			) {
				continue;
			}
			const link = (image as { readonly link?: unknown }).link;
			if (typeof link === "string") {
				references.links.push(link);
			}
			const id = (image as { readonly id?: unknown }).id;
			if (typeof id === "string") {
				references.mediaIds.push(id);
			}
		}
	}
	return references;
};

const IMAGE_HEADER_BUCKETS = [
	"workspace-assets",
	"workspace-attachments",
] as const;

const storageKeyCandidatesForImageHeaderLink = (link: string) => {
	const candidates = IMAGE_HEADER_BUCKETS.flatMap((bucket) => {
		const storageKey = publicUrlToStorageKey(link, bucket);
		return storageKey ? [{ bucket, storageKey, link }] : [];
	});
	if (candidates.length > 0) return candidates;
	try {
		const url = new URL(link);
		const marker = "/assets/";
		const index = url.pathname.indexOf(marker);
		if (index === -1) return [];
		const storageKey = decodeURIComponent(url.pathname.slice(index + 1));
		return IMAGE_HEADER_BUCKETS.map((bucket) => ({ bucket, storageKey, link }));
	} catch {
		return [];
	}
};

const verifyWorkspaceImageHeaderLinks = async ({
	workspaceId,
	components,
}: {
	readonly workspaceId: string;
	readonly components:
		| readonly import("@repo/whatsapp").TemplateComponent[]
		| undefined;
}) => {
	const { links, mediaIds } = imageHeaderReferencesFromComponents(components);
	if (mediaIds.length > 0) {
		throw new Error("image_header_asset_not_found");
	}
	if (links.length === 0) {
		return;
	}

	const linkCandidates = new Map(
		links.map((link) => [link, storageKeyCandidatesForImageHeaderLink(link)]),
	);
	if (
		[...linkCandidates.values()].some((candidates) => candidates.length === 0)
	) {
		throw new Error("image_header_asset_not_found");
	}

	const storageKeys = [
		...new Set(
			[...linkCandidates.values()]
				.flat()
				.map((candidate) => candidate.storageKey),
		),
	];

	const admin = createAdminClient();
	// biome-ignore lint/suspicious/noExplicitAny: asset_files added by BORD-187 migration
	const { data, error } = await (admin as any)
		.from("asset_files")
		.select("bucket, storage_key, public_url, content_type")
		.eq("workspace_id", workspaceId)
		.eq("asset_type", "image")
		.in("storage_key", storageKeys);
	if (error) {
		throw error;
	}
	const assetsByIdentity = new Map(
		(data ?? []).map(
			(row: {
				readonly bucket?: string;
				readonly storage_key?: string;
				readonly public_url?: string;
				readonly content_type?: string;
			}) => [
				`${row.bucket ?? ""}\u0000${row.storage_key ?? ""}\u0000${row.public_url ?? ""}`,
				row,
			],
		),
	);
	for (const [link, candidates] of linkCandidates) {
		const asset = candidates
			.map((candidate) =>
				assetsByIdentity.get(
					`${candidate.bucket}\u0000${candidate.storageKey}\u0000${link}`,
				),
			)
			.find(
				(
					row,
				): row is {
					readonly content_type?: string;
				} => Boolean(row),
			);
		if (!asset) {
			throw new Error("image_header_asset_not_found");
		}
		if (
			asset.content_type !== "image/jpeg" &&
			asset.content_type !== "image/png"
		) {
			throw new Error("unsupported_image_header_mime");
		}
	}
};

const parseJsonBody = async (request: Request) => {
	try {
		return await request.json();
	} catch {
		throw new Error("invalid_json");
	}
};

const parseMessageSyncQuery = (request: Request) => {
	const url = new URL(request.url);
	const parsed = messageSyncQuerySchema.safeParse({
		limit: url.searchParams.get("limit") ?? undefined,
		afterCreatedAt: url.searchParams.get("afterCreatedAt") ?? undefined,
		afterId: url.searchParams.get("afterId") ?? undefined,
		beforeCreatedAt: url.searchParams.get("beforeCreatedAt") ?? undefined,
		beforeId: url.searchParams.get("beforeId") ?? undefined,
		updatedAfter: url.searchParams.get("updatedAfter") ?? undefined,
		updatedAfterId: url.searchParams.get("updatedAfterId") ?? undefined,
	});

	if (!parsed.success) {
		throw new Error("invalid_message_cursor");
	}

	return {
		limit: parsed.data.limit,
		...(parsed.data.afterCreatedAt && parsed.data.afterId
			? {
					after: {
						createdAt: parsed.data.afterCreatedAt,
						id: parsed.data.afterId,
					},
				}
			: {}),
		...(parsed.data.beforeCreatedAt && parsed.data.beforeId
			? {
					before: {
						createdAt: parsed.data.beforeCreatedAt,
						id: parsed.data.beforeId,
					},
				}
			: {}),
		...(parsed.data.updatedAfter && parsed.data.updatedAfterId
			? {
					updatedAfter: {
						updatedAt: parsed.data.updatedAfter,
						id: parsed.data.updatedAfterId,
					},
				}
			: {}),
	};
};

export const GET = async (request: Request, context: RouteContext) => {
	try {
		const { workspaceId } = await resolveInboxAccess();
		const { conversationId } = await context.params;
		const normalizedConversationId = validateConversationId(conversationId);
		const query = parseMessageSyncQuery(request);
		const page = await listConversationMessages(
			normalizedConversationId,
			workspaceId,
			query,
		);

		if (!page) {
			return NextResponse.json(
				{ error: "conversation_not_found" },
				{ status: 404 },
			);
		}

		return NextResponse.json(page);
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		if (error instanceof Error && error.message === "invalid_conversation_id") {
			return NextResponse.json(
				{ error: "invalid_conversation_id" },
				{ status: 400 },
			);
		}
		if (error instanceof Error && error.message === "invalid_message_cursor") {
			return NextResponse.json(
				{ error: "invalid_message_cursor" },
				{ status: 400 },
			);
		}
		return NextResponse.json(
			{ error: "inbox_message_sync_failed" },
			{ status: 500 },
		);
	}
};

export const POST = async (request: Request, context: RouteContext) => {
	try {
		const { userId, workspaceId, authorLabel } = await resolveInboxAccess();
		const { conversationId } = await context.params;
		const normalizedConversationId = validateConversationId(conversationId);
		const payload = sendMessageSchema.safeParse(await parseJsonBody(request));

		if (!payload.success) {
			return NextResponse.json(
				{
					error: "invalid_outbound_message",
					issues: payload.error.flatten(),
				},
				{ status: 400 },
			);
		}

		await verifyWorkspaceImageHeaderLinks({
			workspaceId,
			components: payload.data
				.templateComponents as unknown as import("@repo/whatsapp").TemplateComponent[],
		});

		const message = await appendOutboundMessage(
			normalizedConversationId,
			{
				body: payload.data.body,
				sendMode: payload.data.sendMode,
				clientMessageId: payload.data.clientMessageId,
				templateName: payload.data.templateName,
				templateLocale: payload.data.templateLocale,
				...(payload.data.templateComponents
					? {
							templateComponents: payload.data
								.templateComponents as unknown as import("@repo/whatsapp").TemplateComponent[],
						}
					: {}),
				mediaUrl: payload.data.mediaUrl,
				mediaType: payload.data.mediaType,
				mediaCaption: payload.data.mediaCaption,
				mediaFilename: payload.data.mediaFilename,
				authorLabel,
				createdBy: userId,
			},
			workspaceId,
		);
		if (!message) {
			return NextResponse.json(
				{ error: "conversation_not_found" },
				{ status: 404 },
			);
		}

		void markConversationRead(normalizedConversationId, workspaceId).catch(
			() => {
				// The outbound message was already accepted. Mark-read reconciliation is
				// best-effort so a transient failure cannot make the client retry and
				// risk duplicating a real send.
			},
		);

		// Auto-assign this conversation to the operator when it has no current
		// assignee — the first human to reply takes ownership.  Fire-and-forget:
		// the assignment is non-blocking so send latency is unaffected.  The DB
		// update uses WHERE assignee_user_id IS NULL, so concurrent replies are
		// race-safe at the database level.
		void autoAssignConversationOnReply(
			workspaceId,
			normalizedConversationId,
			userId,
		).catch((err) => {
			console.error("[inbox-send] auto-assign failed (non-fatal):", err);
		});

		analytics?.capture({
			distinctId: userId,
			event: "message_sent",
			properties: {
				sendMode: payload.data.sendMode,
				hasTemplate: !!payload.data.templateName,
			},
		});
		await analytics?.shutdown();

		return NextResponse.json({ accepted: true, message }, { status: 201 });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		if (error instanceof Error && error.message === "invalid_conversation_id") {
			return NextResponse.json(
				{ error: "invalid_conversation_id" },
				{ status: 400 },
			);
		}
		if (error instanceof Error && error.message === "invalid_json") {
			return NextResponse.json({ error: "invalid_json" }, { status: 400 });
		}
		if (error instanceof Error) {
			const msg = error.message;
			console.error("[inbox-send] Error:", msg);

			if (msg === "image_header_asset_not_found") {
				return NextResponse.json(
					{
						error: "image_header_asset_not_found",
						hint: "Choose an image from this workspace's asset library before sending the template.",
					},
					{ status: 400 },
				);
			}
			if (msg === "unsupported_image_header_mime") {
				return NextResponse.json(
					{
						error: "unsupported_image_header_mime",
						hint: "WhatsApp template header images must be JPEG or PNG.",
					},
					{ status: 400 },
				);
			}

			// Surface eligibility failures with a user-readable code + hint
			if (msg.startsWith("send_eligibility_failed:")) {
				const reason = msg.replace("send_eligibility_failed: ", "");
				let userHint: string;
				if (reason.startsWith("service_window")) {
					userHint =
						"The 24-hour WhatsApp messaging window has closed for this contact. Send a template message to re-open the conversation.";
				} else if (
					reason.startsWith("contact_opted_out") ||
					reason.startsWith("opted_out")
				) {
					userHint =
						"This contact has opted out of messages and cannot be contacted.";
				} else {
					userHint = "This message cannot be sent at this time.";
				}
				return NextResponse.json(
					{ error: "send_eligibility_failed", reason, hint: userHint },
					{ status: 409 },
				);
			}
			if (msg.startsWith("template_validation_failed")) {
				return NextResponse.json(
					{
						error: "template_validation_failed",
						reason: msg.replace("template_validation_failed: ", ""),
					},
					{ status: 409 },
				);
			}
			return NextResponse.json(
				{ error: "send_failed", reason: msg },
				{ status: 500 },
			);
		}
		return NextResponse.json({ error: "inbox_send_failed" }, { status: 500 });
	}
};
