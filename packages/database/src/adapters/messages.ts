import { randomUUID } from "node:crypto";
import type { AuditLogEntry, ChannelProvider, Message } from "@repo/domain";
import type {
	NormalizedWebhookReaction,
	NormalizedWebhookReferral,
} from "@repo/whatsapp";
import {
	buildMetaSendPayload,
	classifyMetaSendError,
	extractMetaGraphError,
	isAmbiguousMetaHttpFailure,
	isPreSendNetworkError,
	MEDIA_LINK_PRESIGN_FAILED,
	MediaLinkResolutionError,
	MetaMarketingMessageError,
	type MetaSendErrorClassification,
	providerConstraints,
	resolveMetaSendTimeoutMs,
	sendMarketingMessage,
	validateSendEligibility,
	validateTemplateSend,
} from "@repo/whatsapp";
import type { SupabaseClient } from "@supabase/supabase-js";
import { keys } from "../../keys";
import type { Database, Json, Row } from "../../types";
// BORD-realtime: Broadcast event helpers for real-time UI updates
import { broadcastEvent } from "../broadcast";
import { MESSAGE_STATUS_UPDATED } from "../broadcast-events";
import { isSingleTenantSelfHosted } from "../deployment-mode";
import { OUTBOX_PRIORITY } from "../outbox-priorities";
import {
	isMessageStatusCasEnabled,
	isMetaSendGuardEnabled,
} from "../pipeline-flags";
import {
	type MessageStatus,
	shouldProgressStatus,
} from "../status-reconciliation";
import { reconcileCampaignRecipientStatusInSupabase } from "./campaigns";
import { WORKSPACE_CHANNEL_ROUTING_CONFLICT_ERROR } from "./channels";
import { normalizePhoneNumber } from "./contacts";
import { runWithInboxSortKeyWrite } from "./conversations-inbox-sort";
import {
	cancelPendingProactiveDraftsInSupabase,
	expirePendingConversationDraftsInSupabase,
} from "./gb-agent-settings";
import {
	isOutboxDoorbellEnabled,
	ringOutboxDoorbellsForRows,
} from "./outbox-doorbell";
import { resolveChannelAccessToken } from "./provider-accounts";
import { mintProviderMediaLinks } from "./provider-media-links";
import {
	addHours,
	expectData,
	extractPayloadRecord,
	mapSubscriberStatus,
	nowIso,
	resolveEffectiveProviderApiVersion,
	toJson,
} from "./shared";
import {
	loadTemplateVersionForMessageDispatch,
	resolveTemplateVersionForTemplateSend,
} from "./template-send-attribution";
import { loadTemplateForChannelWaba } from "./template-waba-scope";
import { fetchTemplatesForWorkspace } from "./templates";
import { ensureDefaultChannel, resolveWorkspaceContext } from "./workspaces";

// Re-export conversation functions from the new domain module for backward compatibility
export {
	buildConversationTagsFromLabels,
	buildQuickActions,
	createConversationTag,
	fetchConversationLabelsByConversationIds,
	filterConversationIdsByLabels,
	getConversationByIdFromSupabase,
	getInboxSummaryFromSupabase,
	listConversationsByLabelsFromSupabase,
	listConversationsFromSupabase,
	mapConversationStatus,
	mapMessageDirection,
	mapMessageRow,
	resolveServiceWindowClosesAt,
} from "./conversations";

// ─── MESSAGES domain ───

export const insertAuditLog = async (
	admin: SupabaseClient<Database>,
	entry: {
		workspaceId: string;
		actorType: AuditLogEntry["actorType"];
		action: string;
		entityType: string;
		entityId?: string;
		summary: string;
		traceId?: string; // BORD-207: correlation ID
	},
) => {
	const workspaceId = entry.workspaceId;
	const result = await admin.from("audit_logs").insert({
		workspace_id: workspaceId,
		actor_type: entry.actorType,
		action: entry.action,
		entity_type: entry.entityType,
		entity_id: entry.entityId ?? null,
		trace_id: entry.traceId ?? null, // BORD-207
		metadata: {
			summary: entry.summary,
		},
	});

	if (result.error) {
		throw new Error(`insert audit log: ${result.error.message}`);
	}
};

export type AuditLogWriteEntry = {
	workspaceId: string;
	actorId?: string;
	action: string;
	resourceType: string;
	resourceId?: string;
	details?: Record<string, unknown>;
	ipAddress?: string;
	userAgent?: string;
};

export const writeAuditLogInSupabase = async (
	admin: SupabaseClient<Database>,
	entry: AuditLogWriteEntry,
): Promise<void> => {
	const { error } = await admin.from("audit_logs").insert({
		workspace_id: entry.workspaceId,
		actor_user_id: entry.actorId ?? null,
		actor_type: "operator",
		action: entry.action,
		entity_type: entry.resourceType,
		resource_id: entry.resourceId ?? null,
		details: (entry.details ?? {}) as Json,
		metadata: {
			summary: `${entry.action} ${entry.resourceType}${entry.resourceId ? ` ${entry.resourceId}` : ""}`,
			...(entry.details ?? {}),
		} as Json,
		ip_address: entry.ipAddress ?? null,
		user_agent: entry.userAgent ?? null,
	});
	if (error) {
		// Best-effort: don't throw — audit logging should never break the caller
		console.error("writeAuditLog failed:", error.message);
	}
};

export const incrementUsageStatInSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	metric: string,
	increment = 1,
): Promise<void> => {
	const today = new Date().toISOString().split("T")[0];
	const { error } = await admin.rpc("increment_usage_stat", {
		p_workspace_id: workspaceId,
		p_period: today,
		p_metric: metric,
		p_increment: increment,
	});
	if (error) {
		// Best-effort: don't throw
		console.error("incrementUsageStat failed:", error.message);
	}
};

export const queueOutboxJobInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly jobType: string;
		readonly channelId?: string | null;
		readonly priority?: number;
		readonly scheduledAt?: string;
		readonly dedupeKey?: string;
		readonly payload?: Json;
		readonly maxAttempts?: number;
		readonly traceId?: string; // BORD-207: correlation ID
	},
	workspaceId: string,
): Promise<import("@repo/domain").OutboxJob> => {
	await resolveWorkspaceContext(admin, { workspaceId });
	const row = {
		workspace_id: workspaceId,
		channel_id: input.channelId ?? null,
		job_type: input.jobType,
		status: "pending" as const,
		priority: input.priority ?? 100,
		scheduled_at: input.scheduledAt ?? nowIso(),
		attempt_count: 0,
		max_attempts: input.maxAttempts ?? 10,
		dedupe_key: input.dedupeKey ?? null,
		payload: input.payload ?? {},
		trace_id: input.traceId ?? null, // BORD-207
	};
	// Use upsert with ignoreDuplicates so the natural "Meta retried the same
	// webhook" / "two clients raced the same enqueue" case becomes a clean
	// ON CONFLICT DO NOTHING at the DB level instead of a logged unique
	// violation. When a duplicate is hit, the returned data array is empty;
	// we then load the existing row by (workspace_id, dedupe_key) and surface
	// the same duplicate-error message the caller already knows how to detect.
	const result =
		input.dedupeKey !== undefined && input.dedupeKey !== null
			? await admin
					.from("outbox_jobs")
					.upsert(row, {
						onConflict: "workspace_id,dedupe_key",
						ignoreDuplicates: true,
					})
					.select("*")
			: await admin.from("outbox_jobs").insert(row).select("*");

	if (result.error) {
		throw new Error(`queue outbox job: ${result.error.message}`);
	}

	const { mapOutboxRow } = await import("./shared");
	const inserted = (result.data ?? [])[0] ?? null;

	if (!inserted) {
		// Duplicate path: re-raise with the historical message so callers that
		// detect "outbox_jobs_workspace_id_dedupe_key_key" (e.g. meta-webhook
		// idempotency handler) still match.
		throw new Error(
			`queue outbox job: duplicate key value violates unique constraint "outbox_jobs_workspace_id_dedupe_key_key" (workspace_id=${workspaceId}, dedupe_key=${input.dedupeKey ?? "null"})`,
		);
	}

	// BORD-1091: the row is committed; ring its doorbell (off unless OUTBOX_DOORBELL=sqs).
	if (isOutboxDoorbellEnabled()) {
		await ringOutboxDoorbellsForRows([inserted]);
	}

	await insertAuditLog(admin, {
		workspaceId,
		actorType: "system",
		action: "outbox.queued",
		entityType: "outbox_job",
		entityId: inserted.id,
		summary: `Queued outbox job ${inserted.id} (${inserted.job_type}).`,
		traceId: input.traceId, // BORD-207: propagate trace_id to audit log
	});

	return mapOutboxRow(inserted);
};

const normalizeChannelProvider = (value: unknown): ChannelProvider =>
	value === "website_widget" ? "website_widget" : "meta_whatsapp_cloud";

const loadOutboundConversationChannel = async (
	admin: SupabaseClient<Database>,
	conversation: Row<"conversations">,
) => {
	const channelResult = await admin
		.from("channels")
		.select("id, workspace_id, provider, display_name, is_active")
		.eq("id", conversation.channel_id)
		.eq("workspace_id", conversation.workspace_id)
		.maybeSingle();
	if (channelResult.error) {
		throw new Error(
			`load channel for outbound message ${conversation.channel_id}: ${channelResult.error.message}`,
		);
	}
	if (!channelResult.data) {
		return {
			id: conversation.channel_id,
			workspace_id: conversation.workspace_id,
			provider: "meta_whatsapp_cloud" as const,
			display_name: null,
			is_active: true,
		};
	}
	return {
		...channelResult.data,
		provider: normalizeChannelProvider(
			(channelResult.data as { provider?: unknown }).provider,
		),
	};
};

const assertWebsiteWidgetSendMode = (
	sendMode: Message["sendMode"] | "reaction" | undefined,
) => {
	if (sendMode && sendMode !== "freeform") {
		throw new Error(
			`unsupported_channel_provider: ${sendMode} sends are WhatsApp-only`,
		);
	}
};

export const appendOutboundMessageInSupabase = async (
	admin: SupabaseClient<Database>,
	conversationId: string,
	input: {
		readonly body: string;
		readonly sendMode: Message["sendMode"] | "reaction";
		readonly clientMessageId?: string;
		readonly reactionTargetMessageId?: string;
		readonly reactionTargetProviderMessageId?: string;
		readonly reactionEmoji?: string;
		// Threaded reply target. `replyToProviderMessageId` is sent to Meta via
		// `context`; `replyToMessageId` is the local row id (kept for audit). Both
		// stored so the outbound bubble renders its own quote.
		readonly replyToMessageId?: string;
		readonly replyToProviderMessageId?: string;
		readonly templateName?: string;
		readonly templateLocale?: string;
		readonly templateComponents?: readonly import("@repo/whatsapp").TemplateComponent[];
		readonly headerImageUrl?: string;
		readonly mediaUrl?: string;
		readonly mediaType?: "image" | "video" | "document" | "audio";
		readonly mediaCaption?: string;
		readonly mediaFilename?: string;
		// Interactive message fields
		readonly interactiveType?: "button" | "list" | "flow";
		readonly interactiveBody?: string;
		readonly interactiveHeader?: import("@repo/whatsapp").InteractiveHeader;
		readonly interactiveFooter?: import("@repo/whatsapp").InteractiveFooter;
		readonly interactiveButtons?: readonly {
			readonly id: string;
			readonly title: string;
		}[];
		readonly interactiveListSections?: readonly import("@repo/whatsapp").InteractiveListSection[];
		readonly interactiveListButtonLabel?: string;
		readonly flowId?: string;
		readonly flowToken?: string;
		readonly flowCta?: string;
		readonly flowAction?: "navigate" | "data_exchange";
		readonly flowActionPayload?: Record<string, unknown>;
		/** Operator/agent display name written to author_label. Falls back to "Operator". */
		readonly authorLabel?: string;
		/** auth.users.id of the operator who sent this message. Stored for audit/attribution. */
		readonly createdBy?: string;
		/** Trusted system path: caller already validated template status/category/components. */
		readonly skipOperatorTemplatePickerValidation?: boolean;
		/**
		 * Trusted system path for opt-out acknowledgements. Allows one final
		 * freeform acknowledgement after a contact has been marked unsubscribed.
		 */
		readonly allowUnsubscribedTransactionalAck?: boolean;
	},
	workspaceId: string,
): Promise<Message | null> => {
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{
			workspaceId,
		},
	);
	const conversationResult = await admin
		.from("conversations")
		.select("*")
		.eq("id", conversationId)
		.eq("workspace_id", resolvedWorkspaceId)
		.maybeSingle();

	if (conversationResult.error) {
		throw new Error(
			`load conversation for outbound message: ${conversationResult.error.message}`,
		);
	}

	const conversation = conversationResult.data;
	if (!conversation) {
		return null;
	}
	const channel = await loadOutboundConversationChannel(admin, conversation);
	const channelProvider = channel.provider;
	if (channelProvider === "website_widget") {
		assertWebsiteWidgetSendMode(input.sendMode);
	}

	// BORD-46: Send eligibility check (opt-out + service window)
	// BORD-193: also pull consent_state from contacts for explicit opt-out gate.
	// biome-ignore lint/suspicious/noExplicitAny: consent_state column not yet in generated types
	const contactResult = await (admin as any)
		.from("contacts")
		.select("subscriber_status, consent_state")
		.eq("id", conversation.contact_id)
		.maybeSingle();

	if (contactResult.error) {
		throw new Error(
			`load contact for eligibility check: ${contactResult.error.message}`,
		);
	}

	const allowUnsubscribedTransactionalAck =
		input.sendMode !== "template" &&
		input.allowUnsubscribedTransactionalAck === true;
	const contactRow = contactResult.data;
	if (
		contactRow &&
		channelProvider === "meta_whatsapp_cloud" &&
		!allowUnsubscribedTransactionalAck
	) {
		const consentStateRaw: string | null | undefined = contactRow.consent_state;
		const consentState =
			consentStateRaw === "opted_in" ||
			consentStateRaw === "opted_out" ||
			consentStateRaw === "unknown"
				? consentStateRaw
				: undefined;
		const eligibility = validateSendEligibility({
			subscriberStatus: mapSubscriberStatus(contactRow.subscriber_status),
			serviceWindowState: conversation.service_window_state,
			serviceWindowClosesAt: conversation.service_window_closes_at,
			sendMode:
				input.sendMode === "reaction"
					? "freeform"
					: (input.sendMode ?? "freeform"),
			consentState,
		});
		if (!eligibility.eligible) {
			throw new Error(`send_eligibility_failed: ${eligibility.reason}`);
		}
	}

	// Send-time template validation: reject sends for unknown/non-approved templates.
	// Inbox sends also honor workspace template organization: hidden templates and
	// English locales are not operator-sendable from this route/API path. Public
	// transactional sends provide an explicit locale and validate category/status
	// before reaching this lower-level enqueue helper, so they bypass the inbox
	// picker-only locale/visibility rules here.
	if (
		channelProvider === "meta_whatsapp_cloud" &&
		input.sendMode === "template" &&
		input.templateName &&
		!input.skipOperatorTemplatePickerValidation
	) {
		const knownTemplates = await fetchTemplatesForWorkspace(
			admin,
			conversation.workspace_id,
			200,
			0,
		);
		const operatorTemplateAllowed = (
			template: (typeof knownTemplates)[number],
		) =>
			!template.workspaceHidden &&
			(template.locale === "it" || template.locale === "it_IT");

		if (input.templateLocale) {
			// Exact locale validation: validate against the locale the operator picked
			const validation = validateTemplateSend(
				{ templateName: input.templateName, locale: input.templateLocale },
				knownTemplates.map((t) => ({
					name: t.name,
					locale: t.locale,
					status: t.status,
				})),
			);
			if (!validation.valid) {
				throw new Error(`template_validation_failed: ${validation.reason}`);
			}

			const selectedTemplate = knownTemplates.find(
				(t) =>
					t.name === input.templateName &&
					t.locale === input.templateLocale &&
					t.status === "approved",
			);
			if (selectedTemplate && !operatorTemplateAllowed(selectedTemplate)) {
				throw new Error(
					"template_validation_failed: Template is hidden or unavailable in the inbox picker",
				);
			}
		} else {
			// Legacy fallback: find any approved, operator-visible version of this template
			const approvedMatch = knownTemplates.find(
				(t) =>
					t.name === input.templateName &&
					t.status === "approved" &&
					operatorTemplateAllowed(t),
			);
			if (!approvedMatch) {
				const anyMatch = knownTemplates.find(
					(t) => t.name === input.templateName,
				);
				if (anyMatch) {
					throw new Error(
						`template_validation_failed: Template "${input.templateName}" is not approved or visible in the inbox picker`,
					);
				}
				// Template unknown — let the worker handle it
			}
		}
	}

	let reactionTargetProviderMessageId = input.reactionTargetProviderMessageId;
	if (input.sendMode === "reaction") {
		if (!input.reactionTargetMessageId) {
			throw new Error("reaction_target_message_required");
		}
		const targetResult = await admin
			.from("messages")
			.select("id, provider_message_id")
			.eq("id", input.reactionTargetMessageId)
			.eq("workspace_id", conversation.workspace_id)
			.eq("conversation_id", conversation.id)
			.maybeSingle();
		if (targetResult.error) {
			throw new Error(`load reaction target: ${targetResult.error.message}`);
		}
		if (!targetResult.data?.provider_message_id) {
			throw new Error("reaction_target_provider_message_id_missing");
		}
		if (
			reactionTargetProviderMessageId &&
			reactionTargetProviderMessageId !== targetResult.data.provider_message_id
		) {
			throw new Error("reaction_target_provider_message_id_mismatch");
		}
		reactionTargetProviderMessageId = targetResult.data.provider_message_id;
	}

	const clientMessageId = input.clientMessageId ?? randomUUID();
	const { mapMessageRow } = await import("./conversations");
	if (input.clientMessageId) {
		const existingMessageResult = await admin
			.from("messages")
			.select("*")
			.eq("workspace_id", conversation.workspace_id)
			.eq("conversation_id", conversation.id)
			.eq("client_message_id", input.clientMessageId)
			.maybeSingle();

		if (existingMessageResult.error) {
			throw new Error(
				`load existing outbound message: ${existingMessageResult.error.message}`,
			);
		}

		if (existingMessageResult.data) {
			return mapMessageRow(existingMessageResult.data);
		}
	}

	const templateVersion =
		channelProvider === "meta_whatsapp_cloud" &&
		input.sendMode === "template" &&
		input.templateName
			? await resolveTemplateVersionForTemplateSend(admin, {
					workspaceId: conversation.workspace_id,
					selectedChannel: channel,
					name: input.templateName,
					locale: input.templateLocale,
				})
			: null;
	const templateVersionId = templateVersion?.id ?? null;

	const createdAt = nowIso();
	const outboundStatus =
		channelProvider === "website_widget" ? "sent" : "queued";
	const authorLabel = input.authorLabel ?? "Operator";
	// biome-ignore lint/suspicious/noExplicitAny: created_by/template_version_id pending generated types refresh
	const insertResult = await (admin as any)
		.from("messages")
		.insert({
			workspace_id: conversation.workspace_id,
			conversation_id: conversation.id,
			channel_id: conversation.channel_id,
			contact_id: conversation.contact_id,
			client_message_id: clientMessageId,
			direction: "outbound",
			status: outboundStatus,
			send_mode: input.sendMode ?? "freeform",
			author_label: authorLabel,
			created_by: input.createdBy ?? null,
			body: input.body,
			template_name: input.templateName ?? null,
			template_version_id: templateVersionId,
			// BORD-342: persist outbound media columns so mapMessageRow can
			// build message.media and render thumbnails/captions immediately
			// after the server row arrives.
			...(input.sendMode === "media" && input.mediaUrl
				? ({
						media_type: input.mediaType ?? null,
						media_url: input.mediaUrl,
						media_caption: input.mediaCaption ?? null,
						media_filename: input.mediaFilename ?? null,
					} as Record<string, unknown>)
				: {}),
			payload: {
				body: input.body,
				sendMode: input.sendMode,
				templateName: input.templateName,
				...(input.sendMode === "reaction"
					? {
							reactionTargetMessageId: input.reactionTargetMessageId,
							reactionTargetProviderMessageId,
							reactionEmoji: input.reactionEmoji ?? input.body,
						}
					: {}),
				...(input.replyToProviderMessageId
					? {
							replyToMessageId: input.replyToMessageId,
							replyToProviderMessageId: input.replyToProviderMessageId,
							// Mirror onto `quotedProviderMessageId` so the outbound
							// bubble renders the quote via the same mapper path as
							// inbound replies (the mapper is direction-agnostic).
							quotedProviderMessageId: input.replyToProviderMessageId,
						}
					: {}),
				...(channelProvider === "website_widget"
					? {
							provider: "website_widget",
							source: "website_widget",
							authorLabel,
						}
					: {}),
				...(input.templateLocale
					? { templateLocale: input.templateLocale }
					: {}),
				...(templateVersionId ? { templateVersionId } : {}),
				...(input.templateComponents
					? { templateComponents: input.templateComponents }
					: {}),
				...(input.headerImageUrl
					? { headerImageUrl: input.headerImageUrl }
					: {}),
				...(input.allowUnsubscribedTransactionalAck
					? { allowUnsubscribedTransactionalAck: true }
					: {}),
				...(input.mediaUrl
					? {
							mediaUrl: input.mediaUrl,
							mediaType: input.mediaType,
							mediaCaption: input.mediaCaption,
							mediaFilename: input.mediaFilename,
						}
					: {}),
				...(input.sendMode === "interactive"
					? {
							interactiveType: input.interactiveType,
							interactiveBody: input.interactiveBody,
							...(input.interactiveHeader
								? { interactiveHeader: input.interactiveHeader }
								: {}),
							...(input.interactiveFooter
								? { interactiveFooter: input.interactiveFooter }
								: {}),
							...(input.interactiveButtons
								? { interactiveButtons: input.interactiveButtons }
								: {}),
							...(input.interactiveListSections
								? { interactiveListSections: input.interactiveListSections }
								: {}),
							...(input.interactiveListButtonLabel
								? {
										interactiveListButtonLabel:
											input.interactiveListButtonLabel,
									}
								: {}),
							...(input.flowId ? { flowId: input.flowId } : {}),
							...(input.flowToken ? { flowToken: input.flowToken } : {}),
							...(input.flowCta ? { flowCta: input.flowCta } : {}),
							...(input.flowAction ? { flowAction: input.flowAction } : {}),
							...(input.flowActionPayload
								? { flowActionPayload: input.flowActionPayload }
								: {}),
						}
					: {}),
			} as unknown as Json,
		})
		.select("*")
		.single();

	if (insertResult.error) {
		if (input.clientMessageId) {
			const existingMessageResult = await admin
				.from("messages")
				.select("*")
				.eq("workspace_id", conversation.workspace_id)
				.eq("conversation_id", conversation.id)
				.eq("client_message_id", input.clientMessageId)
				.maybeSingle();
			if (existingMessageResult.error) {
				throw new Error(
					`load existing outbound message after insert conflict: ${existingMessageResult.error.message}`,
				);
			}
			if (existingMessageResult.data) {
				return mapMessageRow(existingMessageResult.data);
			}
		}
		throw new Error(`insert outbound message: ${insertResult.error.message}`);
	}

	const message = expectData(
		insertResult.data,
		null,
		"insert outbound message",
	);

	// v0.18.205: also write inbox_sort_at (flag-gated) as the stored message's
	// created_at, the value the messages trigger uses, so the two agree.
	const updateConversation = await runWithInboxSortKeyWrite(
		(sortKey) =>
			admin
				.from("conversations")
				.update({
					last_message_at: createdAt,
					...sortKey,
					// biome-ignore lint/suspicious/noExplicitAny: inbox_sort_at is newer than the generated types
				} as any)
				.eq("id", conversation.id),
		message.created_at,
	);

	if (updateConversation.error) {
		throw new Error(
			`update conversation timestamp: ${updateConversation.error.message}`,
		);
	}

	// Split-brain guard (GB-Agent): a HUMAN operator just sent an outbound
	// reply (created_by is a real user id). Cancel any still-pending proactive
	// GB-Agent draft job for this conversation so the auto-responder can't fire
	// a second reply right behind the operator. Best-effort — a failure here
	// must NEVER break the operator's send. Template/campaign/system sends carry
	// created_by NULL and are intentionally excluded (they don't represent a
	// human taking over the conversation).
	if (input.createdBy) {
		try {
			await cancelPendingProactiveDraftsInSupabase(admin, {
				workspaceId: conversation.workspace_id,
				conversationId: conversation.id,
			});
			// A human takeover also retires any already-staged pending draft
			// (both draft_reply AND human_review) so the conversation stops
			// showing amber in the inbox once the operator has replied. Kept in
			// the same best-effort try — expiry must NEVER fail the operator's
			// send.
			await expirePendingConversationDraftsInSupabase(admin, {
				workspaceId: conversation.workspace_id,
				conversationId: conversation.id,
				reason: "human_reply_takeover",
			});
		} catch (cancelError) {
			console.warn(
				`[sendOutboundMessage] cancel pending proactive drafts failed for conversation ${conversation.id}: ${
					cancelError instanceof Error
						? cancelError.message
						: String(cancelError)
				}`,
			);
		}
	}

	const updateContact = await admin
		.from("contacts")
		.update({
			last_outbound_at: createdAt,
		})
		.eq("id", conversation.contact_id);

	if (updateContact.error) {
		throw new Error(
			`update contact outbound timestamp: ${updateContact.error.message}`,
		);
	}

	if (channelProvider === "meta_whatsapp_cloud") {
		await queueOutboxJobInSupabase(
			admin,
			{
				jobType:
					input.sendMode === "reaction"
						? "message.reaction.dispatch"
						: "message.dispatch",
				channelId: conversation.channel_id,
				priority:
					input.sendMode === "template"
						? OUTBOX_PRIORITY.TEMPLATE_DISPATCH
						: OUTBOX_PRIORITY.OPERATOR_DISPATCH,
				dedupeKey:
					input.sendMode === "reaction"
						? `${conversationId}:${message.id}:reaction:${reactionTargetProviderMessageId}`
						: `${conversationId}:${message.id}`,
				payload: {
					body: input.body,
					conversationId,
					messageId: message.id,
					sendMode: input.sendMode,
					templateName: input.templateName,
					...(input.sendMode === "reaction"
						? {
								reactionTargetMessageId: input.reactionTargetMessageId,
								reactionTargetProviderMessageId,
								reactionEmoji: input.reactionEmoji ?? input.body,
							}
						: {}),
					...(input.replyToProviderMessageId
						? { replyToProviderMessageId: input.replyToProviderMessageId }
						: {}),
					...(input.templateLocale
						? { templateLocale: input.templateLocale }
						: {}),
					...(templateVersionId ? { templateVersionId } : {}),
					...(input.templateComponents
						? { templateComponents: input.templateComponents }
						: {}),
					...(input.headerImageUrl
						? { headerImageUrl: input.headerImageUrl }
						: {}),
					...(input.sendMode === "interactive"
						? {
								interactiveType: input.interactiveType,
								interactiveBody: input.interactiveBody,
								...(input.interactiveButtons
									? { interactiveButtons: input.interactiveButtons }
									: {}),
								...(input.interactiveListSections
									? { interactiveListSections: input.interactiveListSections }
									: {}),
								...(input.interactiveListButtonLabel
									? {
											interactiveListButtonLabel:
												input.interactiveListButtonLabel,
										}
									: {}),
								...(input.flowId ? { flowId: input.flowId } : {}),
								...(input.flowToken ? { flowToken: input.flowToken } : {}),
								...(input.flowCta ? { flowCta: input.flowCta } : {}),
								...(input.flowAction ? { flowAction: input.flowAction } : {}),
								...(input.flowActionPayload
									? { flowActionPayload: input.flowActionPayload }
									: {}),
							}
						: {}),
					...(input.mediaUrl
						? {
								mediaUrl: input.mediaUrl,
								mediaType: input.mediaType,
								mediaCaption: input.mediaCaption,
								mediaFilename: input.mediaFilename,
							}
						: {}),
				} as unknown as Json,
				traceId: undefined,
			},
			conversation.workspace_id,
		);
	}

	await insertAuditLog(admin, {
		workspaceId: conversation.workspace_id,
		actorType: "operator",
		action:
			channelProvider === "website_widget" ? "message.sent" : "message.queued",
		entityType: "message",
		entityId: message.id,
		summary:
			channelProvider === "website_widget"
				? `Persisted website widget outbound message ${message.id}.`
				: `Queued outbound message ${message.id} for dispatch.`,
	});

	return mapMessageRow(message);
};

export const createDraftOutboundMessageInSupabase = async (
	admin: SupabaseClient<Database>,
	conversationId: string,
	input: {
		readonly body: string;
		readonly sendMode?: Message["sendMode"];
		readonly recipientPhone?: string;
	},
	workspaceId: string,
): Promise<Message | null> => {
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{ workspaceId },
	);
	const conversationResult = await admin
		.from("conversations")
		.select("*")
		.eq("id", conversationId)
		.eq("workspace_id", resolvedWorkspaceId)
		.maybeSingle();

	if (conversationResult.error) {
		throw new Error(
			`load conversation for draft outbound message: ${conversationResult.error.message}`,
		);
	}

	const conversation = conversationResult.data;
	if (!conversation) {
		return null;
	}

	const createdAt = nowIso();
	const insertResult = await admin
		.from("messages")
		.insert({
			workspace_id: conversation.workspace_id,
			conversation_id: conversation.id,
			channel_id: conversation.channel_id,
			contact_id: conversation.contact_id,
			client_message_id: randomUUID(),
			direction: "outbound",
			status: "draft",
			send_mode: input.sendMode ?? "freeform",
			author_label: "Margaret",
			body: input.body,
			template_name: null,
			payload: {
				body: input.body,
				sendMode: input.sendMode ?? "freeform",
				...(input.recipientPhone
					? { recipientPhone: input.recipientPhone }
					: {}),
			} as unknown as Json,
		})
		.select("*")
		.single();

	const { mapMessageRow } = await import("./conversations");
	const message = expectData(
		insertResult.data,
		insertResult.error,
		"insert draft outbound message",
	);

	// Update conversation timestamp so the draft appears in recent activity
	// (v0.18.205: and inbox_sort_at, flag-gated, as the messages trigger would).
	const updateConversation = await runWithInboxSortKeyWrite(
		(sortKey) =>
			admin
				.from("conversations")
				// biome-ignore lint/suspicious/noExplicitAny: inbox_sort_at is newer than the generated types
				.update({ last_message_at: createdAt, ...sortKey } as any)
				.eq("id", conversation.id),
		message.created_at,
	);

	if (updateConversation.error) {
		throw new Error(
			`update conversation timestamp for draft: ${updateConversation.error.message}`,
		);
	}

	await insertAuditLog(admin, {
		workspaceId: conversation.workspace_id,
		actorType: "operator",
		action: "message.drafted",
		entityType: "message",
		entityId: message.id,
		summary: `Drafted outbound message ${message.id} in conversation ${conversationId}.`,
	});

	return mapMessageRow(message);
};

export const mapProviderMessageStatus = (
	status: string,
): Row<"messages">["status"] => {
	switch (status) {
		case "accepted":
			return "accepted";
		case "queued":
			return "queued";
		case "sent":
			return "sent";
		case "delivered":
			return "delivered";
		case "read":
			return "read";
		case "failed":
			return "failed";
		default:
			return "queued";
	}
};

const resolveConversationExpirationMs = (
	conversationExpiration?: string,
): number | null => {
	if (!conversationExpiration) {
		return null;
	}

	const numericExpiration = Number(conversationExpiration);
	if (Number.isFinite(numericExpiration)) {
		return numericExpiration * 1000;
	}

	const parsedExpiration = Date.parse(conversationExpiration);
	return Number.isFinite(parsedExpiration) ? parsedExpiration : null;
};

export const resolveServiceWindowState = (
	conversationExpiration?: string,
): Row<"conversations">["service_window_state"] => {
	const expirationMs = resolveConversationExpirationMs(conversationExpiration);
	if (expirationMs === null) {
		return "open";
	}

	return expirationMs > Date.now() ? "open" : "template_only";
};

const SIGNAL_DISCOVERY_REREAD_DELAYS_MS = [0, 25, 75, 150] as const;

const isUniqueViolationError = (
	error:
		| { readonly code?: string; readonly message?: string }
		| null
		| undefined,
) =>
	error?.code === "23505" ||
	/duplicate key value violates unique constraint/i.test(error?.message ?? "");

const isLockTimeoutError = (
	error:
		| { readonly code?: string; readonly message?: string }
		| null
		| undefined,
) =>
	error?.code === "55P03" ||
	/(lock timeout|could not obtain lock|canceling statement due to lock timeout)/i.test(
		error?.message ?? "",
	);

const isSignalDiscoveryRaceError = (
	error:
		| { readonly code?: string; readonly message?: string }
		| null
		| undefined,
) => isUniqueViolationError(error) || isLockTimeoutError(error);

const waitForSignalDiscoveryReread = async (delayMs: number) => {
	if (delayMs <= 0) return;
	await new Promise((resolve) => setTimeout(resolve, delayMs));
};

/**
 * A webhook signal named a phone number this workspace has no channel for
 * (hosted mode): refused, never discovered (see ensureChannelForSignal).
 */
export const SIGNAL_PHONE_NOT_ROUTED_ERROR = "signal_phone_not_routed";

export const ensureChannelForSignal = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	input: {
		readonly phoneNumberId?: string;
		readonly displayPhoneNumber?: string;
		/** The payload's entry.id. Ignored: never written to a channel or route. */
		readonly wabaId?: string;
		readonly existingChannelId?: string | null;
	},
) => {
	if (!input.phoneNumberId) {
		return input.existingChannelId ?? ensureDefaultChannel(admin, workspaceId);
	}

	const hasNumericPhoneNumberId = /^\d+$/.test(input.phoneNumberId);
	let initialRouting:
		| {
				readonly workspace_id?: string;
				readonly channel_id?: string;
				readonly is_active?: boolean;
		  }
		| null
		| undefined;

	if (hasNumericPhoneNumberId) {
		// Validate canonical ownership BEFORE writing channels. The channels table
		// has an AFTER trigger that syncs phone_number_routing, including inactive
		// rows with the globally unique phone_number_id. Reading first prevents a
		// channel insert from reassigning another workspace's inactive route before
		// this application-level guard runs.
		// biome-ignore lint/suspicious/noExplicitAny: phone_number_routing may lag generated types
		const initialRoutingResult = await (admin as any)
			.from("phone_number_routing")
			.select("workspace_id, channel_id, is_active")
			.eq("phone_number_id", input.phoneNumberId)
			.maybeSingle();
		if (initialRoutingResult.error) {
			throw new Error(
				`read signal routing: ${initialRoutingResult.error.message}`,
			);
		}
		initialRouting = initialRoutingResult.data;
		if (initialRouting?.workspace_id !== undefined) {
			if (initialRouting.workspace_id !== workspaceId) {
				throw new Error(WORKSPACE_CHANNEL_ROUTING_CONFLICT_ERROR);
			}
			if (initialRouting.is_active && initialRouting.channel_id) {
				return initialRouting.channel_id;
			}
		}
	}

	const existingChannel = await admin
		.from("channels")
		.select("id")
		.eq("workspace_id", workspaceId)
		.eq("phone_number_id", input.phoneNumberId)
		.maybeSingle();

	if (existingChannel.error) {
		throw new Error(`read signal channel: ${existingChannel.error.message}`);
	}

	const env = keys();
	const phoneNumberE164 = normalizePhoneNumber(
		input.displayPhoneNumber ??
			env.DEFAULT_CHANNEL_PHONE_E164 ??
			"+100****0000",
	);
	// Never the payload's WABA (entry.id): a verified delivery may name any
	// WABA, and a channel on another tenant's WABA makes that WABA's template
	// and account webhooks ambiguous for its owner. A discovered channel gets
	// the deployment default; routing rows keep the WABA they already have.
	const wabaId = env.DEFAULT_CHANNEL_WABA_ID;
	let channelId = existingChannel.data?.id;
	// Hosted (multi-tenant): a webhook never creates the channel or the route
	// of a number this workspace does not already have. A payload can name any
	// number, so discovery would be a first claim on numbers nobody routes yet.
	// Only a single-tenant self-hosted install discovers (deployment-mode.ts).
	const singleTenant = await isSingleTenantSelfHosted(admin, workspaceId);

	if (!channelId && !singleTenant) {
		throw new Error(SIGNAL_PHONE_NOT_ROUTED_ERROR);
	}

	if (!channelId) {
		const insertResult = await admin
			.from("channels")
			.insert({
				workspace_id: workspaceId,
				waba_id: wabaId,
				phone_number_id: input.phoneNumberId,
				phone_number_e164: phoneNumberE164,
				display_name:
					input.displayPhoneNumber ?? env.DEFAULT_CHANNEL_DISPLAY_NAME,
				is_active: true,
			})
			.select("id")
			.single();

		if (insertResult.error) {
			if (!isSignalDiscoveryRaceError(insertResult.error)) {
				throw new Error(`insert signal channel: ${insertResult.error.message}`);
			}

			for (const delayMs of SIGNAL_DISCOVERY_REREAD_DELAYS_MS) {
				await waitForSignalDiscoveryReread(delayMs);
				const rereadResult = await admin
					.from("channels")
					.select("id")
					.eq("workspace_id", workspaceId)
					.eq("phone_number_id", input.phoneNumberId)
					.maybeSingle();

				if (rereadResult.error) {
					throw new Error(
						`read signal channel after insert failure: ${rereadResult.error.message}`,
					);
				}

				const recoveredChannelId = rereadResult.data?.id;
				if (!recoveredChannelId) continue;

				// A concurrent creator must have committed the canonical active route
				// with the channel trigger before its duplicate/lock result is visible.
				// Never accept an orphaned, inactive, or other-channel row as recovery.
				// biome-ignore lint/suspicious/noExplicitAny: phone_number_routing may lag generated types
				const recoveredRoutingResult = await (admin as any)
					.from("phone_number_routing")
					.select("workspace_id, channel_id, is_active")
					.eq("phone_number_id", input.phoneNumberId)
					.maybeSingle();
				if (recoveredRoutingResult.error) {
					throw new Error(
						`read signal routing after channel insert failure: ${recoveredRoutingResult.error.message}`,
					);
				}

				const recoveredRouting = recoveredRoutingResult.data;
				if (recoveredRouting?.workspace_id !== undefined) {
					if (recoveredRouting.workspace_id !== workspaceId) {
						throw new Error(WORKSPACE_CHANNEL_ROUTING_CONFLICT_ERROR);
					}
					if (
						recoveredRouting.is_active &&
						recoveredRouting.channel_id !== recoveredChannelId
					) {
						throw new Error(WORKSPACE_CHANNEL_ROUTING_CONFLICT_ERROR);
					}
					if (
						recoveredRouting.is_active &&
						recoveredRouting.channel_id === recoveredChannelId
					) {
						channelId = recoveredChannelId;
						break;
					}
				}
			}

			if (!channelId) {
				throw new Error(`insert signal channel: ${insertResult.error.message}`);
			}
		} else {
			channelId = expectData(
				insertResult.data,
				insertResult.error,
				"insert signal channel",
			).id;
		}
	}
	if (hasNumericPhoneNumberId) {
		// Re-read after potential channel insert: the DB channel trigger may have
		// created/reactivated the route for this same workspace.
		// biome-ignore lint/suspicious/noExplicitAny: phone_number_routing may lag generated types
		const existingRouting = await (admin as any)
			.from("phone_number_routing")
			.select("workspace_id, channel_id, is_active")
			.eq("phone_number_id", input.phoneNumberId)
			.maybeSingle();
		if (existingRouting.error) {
			throw new Error(`read signal routing: ${existingRouting.error.message}`);
		}
		if (existingRouting.data?.workspace_id !== undefined) {
			if (existingRouting.data.workspace_id !== workspaceId) {
				throw new Error(WORKSPACE_CHANNEL_ROUTING_CONFLICT_ERROR);
			}
			if (
				existingRouting.data.is_active &&
				existingRouting.data.channel_id !== channelId
			) {
				throw new Error(WORKSPACE_CHANNEL_ROUTING_CONFLICT_ERROR);
			}
			if (
				!existingRouting.data.is_active ||
				existingRouting.data.channel_id !== channelId
			) {
				// Guarded by workspace_id: the ownership read above is not atomic
				// with this write, and a row another workspace claimed meanwhile
				// must not be taken over (it matches nothing → conflict below).
				// biome-ignore lint/suspicious/noExplicitAny: phone_number_routing may lag generated types
				const routingUpdate = await (admin as any)
					.from("phone_number_routing")
					.update({
						workspace_id: workspaceId,
						channel_id: channelId,
						display_phone_number: phoneNumberE164,
						is_active: true,
					})
					.eq("phone_number_id", input.phoneNumberId)
					.eq("workspace_id", workspaceId)
					.select("phone_number_id")
					.maybeSingle();
				if (!routingUpdate.error && !routingUpdate.data) {
					throw new Error(WORKSPACE_CHANNEL_ROUTING_CONFLICT_ERROR);
				}
				if (routingUpdate.error) {
					if (!isSignalDiscoveryRaceError(routingUpdate.error)) {
						throw new Error(
							`sync signal routing: ${routingUpdate.error.message}`,
						);
					}

					let recoveredRouting:
						| {
								readonly workspace_id?: string;
								readonly channel_id?: string;
								readonly is_active?: boolean;
						  }
						| null
						| undefined;
					for (const delayMs of SIGNAL_DISCOVERY_REREAD_DELAYS_MS) {
						await waitForSignalDiscoveryReread(delayMs);
						// A concurrent route reactivation may have completed after the
						// advisory-lock wait timed out. Accept only our canonical owner.
						// biome-ignore lint/suspicious/noExplicitAny: phone_number_routing may lag generated types
						const rereadRouting = await (admin as any)
							.from("phone_number_routing")
							.select("workspace_id, channel_id, is_active")
							.eq("phone_number_id", input.phoneNumberId)
							.maybeSingle();
						if (rereadRouting.error) {
							throw new Error(
								`read signal routing after update failure: ${rereadRouting.error.message}`,
							);
						}
						recoveredRouting = rereadRouting.data;
						if (recoveredRouting) break;
					}
					if (
						!recoveredRouting ||
						recoveredRouting.workspace_id !== workspaceId ||
						recoveredRouting.channel_id !== channelId ||
						!recoveredRouting.is_active
					) {
						throw new Error(
							`sync signal routing: ${routingUpdate.error.message}`,
						);
					}
				}
			}
		} else if (!singleTenant) {
			// Hosted: this workspace's channel already has the number but nobody
			// routes it (legacy rows the BORD-720 backfill skipped). Storing the
			// signal is fine; claiming the route is a Settings save with a Meta
			// ownership proof, never a side effect of a webhook.
			return channelId;
		} else {
			// biome-ignore lint/suspicious/noExplicitAny: phone_number_routing may lag generated types
			const routing = await (admin as any)
				.from("phone_number_routing")
				.insert({
					phone_number_id: input.phoneNumberId,
					workspace_id: workspaceId,
					channel_id: channelId,
					waba_id: wabaId,
					display_phone_number: phoneNumberE164,
					is_active: true,
				})
				.select("phone_number_id")
				.maybeSingle();
			if (routing.error) {
				if (!isSignalDiscoveryRaceError(routing.error)) {
					throw new Error(`sync signal routing: ${routing.error.message}`);
				}

				let recoveredRouting:
					| {
							readonly workspace_id?: string;
							readonly channel_id?: string;
							readonly is_active?: boolean;
					  }
					| null
					| undefined;
				for (const delayMs of SIGNAL_DISCOVERY_REREAD_DELAYS_MS) {
					await waitForSignalDiscoveryReread(delayMs);
					// A concurrent webhook may have created the route between our read and
					// insert. Re-read before failing so the race stays idempotent while
					// still refusing cross-workspace/channel ownership changes.
					// biome-ignore lint/suspicious/noExplicitAny: phone_number_routing may lag generated types
					const rereadRouting = await (admin as any)
						.from("phone_number_routing")
						.select("workspace_id, channel_id, is_active")
						.eq("phone_number_id", input.phoneNumberId)
						.maybeSingle();
					if (rereadRouting.error) {
						throw new Error(
							`read signal routing after insert failure: ${rereadRouting.error.message}`,
						);
					}
					recoveredRouting = rereadRouting.data;
					if (recoveredRouting) break;
				}
				if (
					!recoveredRouting ||
					recoveredRouting.workspace_id !== workspaceId ||
					recoveredRouting.channel_id !== channelId ||
					!recoveredRouting.is_active
				) {
					throw new Error(`sync signal routing: ${routing.error.message}`);
				}
			}
		}
	}

	return channelId;
};

export const findOrCreateConversation = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly channelId: string;
		readonly contactId: string;
		readonly timestamp: string;
	},
) => {
	const existingResult = await admin
		.from("conversations")
		.select("*")
		.eq("workspace_id", input.workspaceId)
		.eq("channel_id", input.channelId)
		.eq("contact_id", input.contactId)
		.order("last_message_at", { ascending: false })
		.limit(1)
		.maybeSingle();

	if (existingResult.error) {
		throw new Error(
			`load conversation for contact ${input.contactId}: ${existingResult.error.message}`,
		);
	}

	const closesAt = addHours(
		input.timestamp,
		providerConstraints.serviceWindowHours,
	);

	if (existingResult.data) {
		const existingId = existingResult.data.id;
		const existingUnread = existingResult.data.unread_count;
		// v0.18.205: also advance inbox_sort_at (flag-gated) with the same
		// timestamp the inbound message is stored with, so the messages
		// trigger has nothing left to update on this path.
		const updateResult = await runWithInboxSortKeyWrite(
			(sortKey) =>
				admin
					.from("conversations")
					.update({
						status: "open",
						unread_count: existingUnread + 1,
						last_message_at: input.timestamp,
						...sortKey,
						service_window_state: "open",
						service_window_closes_at: closesAt,
						archived_at: null,
						closed_at: null,
						// biome-ignore lint/suspicious/noExplicitAny: archive columns are pending generated types
					} as any)
					.eq("id", existingId)
					.select("*")
					.single(),
			input.timestamp,
		);

		return expectData(
			updateResult.data,
			updateResult.error,
			"update inbound conversation",
		);
	}

	const insertResult = await runWithInboxSortKeyWrite(
		(sortKey) =>
			admin
				.from("conversations")
				.insert({
					workspace_id: input.workspaceId,
					channel_id: input.channelId,
					contact_id: input.contactId,
					subject: "",
					queue: "general",
					status: "open",
					unread_count: 1,
					tags: [],
					service_window_state: "open",
					service_window_closes_at: closesAt,
					last_message_at: input.timestamp,
					...sortKey,
					// biome-ignore lint/suspicious/noExplicitAny: inbox_sort_at is newer than the generated types
				} as any)
				.select("*")
				.single(),
		input.timestamp,
	);

	return expectData(
		insertResult.data,
		insertResult.error,
		"create inbound conversation",
	);
};

export const findOrCreateOutboundConversationInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly channelId: string;
		readonly contactId: string;
	},
) => {
	const [contactResult, channelResult] = await Promise.all([
		admin
			.from("contacts")
			.select("id")
			.eq("id", input.contactId)
			.eq("workspace_id", input.workspaceId)
			.maybeSingle(),
		admin
			.from("channels")
			.select("id")
			.eq("id", input.channelId)
			.eq("workspace_id", input.workspaceId)
			.maybeSingle(),
	]);

	if (contactResult.error) {
		throw new Error(
			`load contact for outbound conversation: ${contactResult.error.message}`,
		);
	}
	if (!contactResult.data) {
		throw new Error("contact_not_found");
	}
	if (channelResult.error) {
		throw new Error(
			`load channel for outbound conversation: ${channelResult.error.message}`,
		);
	}
	if (!channelResult.data) {
		throw new Error("channel_not_found");
	}

	const existingResult = await admin
		.from("conversations")
		.select("*")
		.eq("workspace_id", input.workspaceId)
		.eq("channel_id", input.channelId)
		.eq("contact_id", input.contactId)
		.order("last_message_at", { ascending: false })
		.limit(1)
		.maybeSingle();

	if (existingResult.error) {
		throw new Error(
			`load outbound conversation for contact ${input.contactId}: ${existingResult.error.message}`,
		);
	}

	if (existingResult.data) {
		return existingResult.data;
	}

	const createdAt = nowIso();
	const insertResult = await admin
		.from("conversations")
		.insert({
			workspace_id: input.workspaceId,
			channel_id: input.channelId,
			contact_id: input.contactId,
			subject: "",
			queue: "general",
			status: "open",
			unread_count: 0,
			tags: [],
			service_window_state: "template_only",
			service_window_closes_at: null,
			last_message_at: createdAt,
		})
		.select("*")
		.single();

	return expectData(
		insertResult.data,
		insertResult.error,
		"create outbound conversation",
	);
};

export const insertMessageEvent = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly messageId: string;
		readonly eventType: string;
		readonly providerEventId: string;
		readonly payload: Json;
	},
) => {
	const result = await admin.from("message_events").upsert(
		{
			workspace_id: input.workspaceId,
			message_id: input.messageId,
			event_type: input.eventType,
			provider_event_id: input.providerEventId,
			payload: input.payload,
		},
		{ onConflict: "workspace_id,provider_event_id" },
	);

	if (result.error) {
		throw new Error(`insert message event: ${result.error.message}`);
	}
};

export interface InboundReactionInput {
	readonly workspaceId: string;
	readonly reactionProviderMessageId: string;
	readonly targetProviderMessageId: string;
	readonly emoji?: string;
	readonly timestamp: string;
	readonly raw: Record<string, unknown>;
}

export const buildInboundReactionPayload = (
	input: InboundReactionInput,
): Json => ({
	reactionProviderMessageId: input.reactionProviderMessageId,
	targetProviderMessageId: input.targetProviderMessageId,
	emoji: input.emoji ?? null,
	removed: input.emoji === "",
	timestamp: input.timestamp,
	raw: input.raw as Json,
});

export const recordInboundReactionInSupabase = async (
	admin: SupabaseClient<Database>,
	input: InboundReactionInput,
): Promise<false | { readonly messageId: string }> => {
	const targetResult = await admin
		.from("messages")
		.select("id")
		.eq("workspace_id", input.workspaceId)
		.eq("provider_message_id", input.targetProviderMessageId)
		.maybeSingle();

	if (targetResult.error) {
		throw new Error(
			`load reaction target ${input.targetProviderMessageId}: ${targetResult.error.message}`,
		);
	}

	if (!targetResult.data) {
		return false;
	}

	const payload = buildInboundReactionPayload(input);
	await insertMessageEvent(admin, {
		workspaceId: input.workspaceId,
		messageId: targetResult.data.id,
		eventType: "provider.reaction",
		providerEventId: `${input.reactionProviderMessageId}:reaction:${input.targetProviderMessageId}`,
		payload,
	});

	return { messageId: targetResult.data.id };
};

export const upsertInboundMessage = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly conversationId: string;
		readonly channelId: string;
		readonly contactId: string;
		readonly providerMessageId: string;
		readonly body: string;
		readonly profileName?: string;
		readonly timestamp: string;
		readonly raw: Record<string, unknown>;
		readonly type: string;
		readonly buttonId?: string;
		readonly buttonTitle?: string;
		readonly replyDescription?: string;
		readonly replyKind?: string;
		readonly flowResponseRedacted?: Record<string, unknown> | null;
		readonly flowResponseParseError?: string;
		readonly quotedProviderMessageId?: string;
		readonly referral?: NormalizedWebhookReferral;
		// BORD-414: error info for `unsupported` message types (Cloud API
		// code 131051) so the inbox can render a descriptive placeholder.
		readonly unsupported?: {
			readonly type?: string;
			readonly code?: number;
			readonly details?: string;
		};
		// BORD-342: inbound media columns (all optional — best-effort).
		readonly reaction?: NormalizedWebhookReaction;
		readonly media?: {
			readonly mediaType?: string;
			readonly mediaUrl?: string | null;
			readonly mediaS3Key?: string | null;
			readonly mediaMimeType?: string | null;
			readonly mediaSha256?: string | null;
			readonly mediaCaption?: string | null;
			readonly mediaFilename?: string | null;
			readonly mediaSizeBytes?: number | null;
		};
		/**
		 * BORD-1093 (MSG-06): effect-ownership stamp written in the same INSERT
		 * (never on the existing-row path), see webhook-inbound-effects.ts.
		 */
		readonly inboundEffectsMarker?: Record<string, Json>;
	},
) => {
	const referralPayload = input.referral
		? {
				ctwaReferral: {
					provider: "meta_whatsapp_cloud",
					sourceType: input.referral.sourceType,
					sourceId: input.referral.sourceId,
					ctwaClid: input.referral.ctwaClid,
					sourceUrl: input.referral.sourceUrl,
					headline: input.referral.headline,
					body: input.referral.body,
					mediaType: input.referral.mediaType,
					imageUrl: input.referral.imageUrl,
					welcomeMessageText: input.referral.welcomeMessageText,
					urlParams: input.referral.urlParams,
					utm: input.referral.utm,
					fbclid: input.referral.fbclid,
					adId: input.referral.adId,
					campaignId: input.referral.campaignId,
					firstSeenAt: input.timestamp,
				},
			}
		: {};
	const reactionPayload = input.reaction
		? {
				reaction: {
					emoji: input.reaction.emoji,
					targetProviderMessageId: input.reaction.targetProviderMessageId,
					removed: input.reaction.removed,
				},
			}
		: {};
	const unsupportedPayload = input.unsupported
		? {
				unsupported: {
					...(input.unsupported.type ? { type: input.unsupported.type } : {}),
					...(input.unsupported.code !== undefined
						? { code: input.unsupported.code }
						: {}),
					...(input.unsupported.details
						? { details: input.unsupported.details }
						: {}),
				},
			}
		: {};

	const existingResult = await admin
		.from("messages")
		.select("*")
		.eq("workspace_id", input.workspaceId)
		.eq("provider_message_id", input.providerMessageId)
		.maybeSingle();

	if (existingResult.error) {
		throw new Error(
			`load message by provider id ${input.providerMessageId}: ${existingResult.error.message}`,
		);
	}

	if (existingResult.data) {
		// BORD-342: If the message already exists but has no media columns set,
		// and we now have media resolved, backfill the media columns.
		// This handles the race where the message was persisted before the
		// BORD-342 worker deploy, or where the outbox job ran twice.
		const existing = existingResult.data;
		let resolvedExisting = existing;
		const hasMedia =
			"media_type" in existing &&
			(existing as Record<string, unknown>).media_type != null;
		if (!hasMedia && input.media?.mediaType) {
			const mediaBackfill = {
				media_type: input.media.mediaType,
				media_url: input.media.mediaUrl ?? null,
				media_s3_key: input.media.mediaS3Key ?? null,
				media_mime_type: input.media.mediaMimeType ?? null,
				media_sha256: input.media.mediaSha256 ?? null,
				media_caption: input.media.mediaCaption ?? null,
				media_filename: input.media.mediaFilename ?? null,
				media_size_bytes: input.media.mediaSizeBytes ?? null,
			};
			// biome-ignore lint/suspicious/noExplicitAny: media columns cast until types regen
			await (admin as any)
				.from("messages")
				.update(mediaBackfill)
				.eq("id", existing.id)
				.eq("workspace_id", input.workspaceId);
		}
		if (input.referral) {
			const existingPayload = extractPayloadRecord(existing.payload) ?? {};
			const existingCtwaReferral = extractPayloadRecord(
				existingPayload.ctwaReferral as Json,
			);
			const shouldBackfillReferral =
				!existingCtwaReferral ||
				(Boolean(input.referral.ctwaClid) &&
					typeof existingCtwaReferral.ctwaClid !== "string");
			if (shouldBackfillReferral) {
				const updatedPayload = {
					...existingPayload,
					ctwaReferral: {
						...(existingCtwaReferral ?? {}),
						...(referralPayload as { ctwaReferral: Record<string, unknown> })
							.ctwaReferral,
					},
				};
				// biome-ignore lint/suspicious/noExplicitAny: payload JSONB update on generated type.
				await (admin as any)
					.from("messages")
					.update({ payload: updatedPayload })
					.eq("id", existing.id)
					.eq("workspace_id", input.workspaceId);
				resolvedExisting = {
					...resolvedExisting,
					payload: updatedPayload as unknown as Json,
				};
			}
		}
		if (input.unsupported?.type) {
			const existingPayload =
				extractPayloadRecord(resolvedExisting.payload) ?? {};
			const existingUnsupported = extractPayloadRecord(
				existingPayload.unsupported as Json,
			);
			if (typeof existingUnsupported?.type !== "string") {
				const updatedPayload = {
					...existingPayload,
					unsupported: {
						...(existingUnsupported ?? {}),
						...(
							unsupportedPayload as {
								unsupported: Record<string, unknown>;
							}
						).unsupported,
					},
				};
				// A provider retry after this fix should repair rows written by older
				// workers that retained only code/details and lost `unsupported.type`.
				// biome-ignore lint/suspicious/noExplicitAny: payload JSONB update on generated type.
				await (admin as any)
					.from("messages")
					.update({ payload: updatedPayload })
					.eq("id", existing.id)
					.eq("workspace_id", input.workspaceId);
				resolvedExisting = {
					...resolvedExisting,
					payload: updatedPayload as unknown as Json,
				};
			}
		}
		return resolvedExisting;
	}

	// BORD-342: media_* columns are not yet in the generated Database types;
	// cast through `any` only for this insert until `types.generated.ts`
	// regenerates after the migration.
	const mediaColumns = input.media
		? {
				media_type: input.media.mediaType ?? null,
				media_url: input.media.mediaUrl ?? null,
				media_s3_key: input.media.mediaS3Key ?? null,
				media_mime_type: input.media.mediaMimeType ?? null,
				media_sha256: input.media.mediaSha256 ?? null,
				media_caption: input.media.mediaCaption ?? null,
				media_filename: input.media.mediaFilename ?? null,
				media_size_bytes: input.media.mediaSizeBytes ?? null,
			}
		: {};
	const replyPayload = {
		...(input.buttonId ? { buttonId: input.buttonId } : {}),
		...(input.buttonTitle ? { buttonTitle: input.buttonTitle } : {}),
		...(input.replyDescription
			? { buttonDescription: input.replyDescription }
			: {}),
		...(input.replyKind ? { replyKind: input.replyKind } : {}),
		...(input.flowResponseRedacted !== undefined
			? { flowResponseRedacted: input.flowResponseRedacted }
			: {}),
		...(input.flowResponseParseError
			? { flowResponseParseError: input.flowResponseParseError }
			: {}),
		...(input.quotedProviderMessageId
			? { quotedProviderMessageId: input.quotedProviderMessageId }
			: {}),
	};

	const insertResult = await admin
		.from("messages")
		.insert({
			workspace_id: input.workspaceId,
			conversation_id: input.conversationId,
			channel_id: input.channelId,
			contact_id: input.contactId,
			provider_message_id: input.providerMessageId,
			direction: "inbound",
			status: "delivered",
			send_mode: "freeform",
			author_label: input.profileName ?? "Customer",
			body: input.body,
			payload: {
				...input.raw,
				...reactionPayload,
				...referralPayload,
				...(input.replyKind === "interactive_flow"
					? { flowResponse: undefined }
					: {}),
				...replyPayload,
				...unsupportedPayload,
				messageType: input.type,
				webhookTimestamp: input.timestamp,
				...(input.inboundEffectsMarker
					? { inboundEffects: input.inboundEffectsMarker }
					: {}),
			},
			created_at: input.timestamp,
			...mediaColumns,
			// biome-ignore lint/suspicious/noExplicitAny: media_* columns pending generated-types refresh (BORD-342)
		} as any)
		.select("*")
		.single();

	const persistedMessage = expectData(
		insertResult.data,
		insertResult.error,
		"insert inbound message",
	);

	// H-07: Reset service window to now + 24h on every inbound message
	const serviceWindowClosesAt = addHours(
		input.timestamp,
		providerConstraints.serviceWindowHours,
	);
	const serviceWindowUpdate = await admin
		.from("conversations")
		.update({
			service_window_state: "open",
			service_window_closes_at: serviceWindowClosesAt,
		})
		.eq("id", input.conversationId);

	if (serviceWindowUpdate.error) {
		throw new Error(
			`update service window for conversation ${input.conversationId}: ${serviceWindowUpdate.error.message}`,
		);
	}

	return persistedMessage;
};

const extractProviderErrorMessage = (
	raw: Record<string, unknown>,
): string | undefined => {
	const errors = Array.isArray(raw.errors) ? raw.errors : [];
	const firstError = errors[0];
	if (
		typeof firstError === "object" &&
		firstError !== null &&
		!Array.isArray(firstError)
	) {
		const message = (firstError as Record<string, unknown>).message;
		if (typeof message === "string" && message.trim().length > 0) {
			return message;
		}
	}
	return undefined;
};

export type AppliedProviderStatusUpdate = {
	readonly messageId: string;
	readonly id: string;
	readonly conversationId: string;
	readonly contactId: string;
	readonly providerMessageId: string;
	readonly status: Row<"messages">["status"];
	readonly updatedAt: string;
};

/** BORD-1093 (MSG-13): bounded optimistic-concurrency retries per status. */
const STATUS_CAS_MAX_ATTEMPTS = 5;

const loadMessageForProviderStatus = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	providerMessageId: string,
) => {
	const messageResult = await admin
		.from("messages")
		.select("*")
		.eq("workspace_id", workspaceId)
		.eq("provider_message_id", providerMessageId)
		.maybeSingle();

	if (messageResult.error) {
		throw new Error(
			`load message for status ${providerMessageId}: ${messageResult.error.message}`,
		);
	}
	return messageResult.data;
};

/**
 * BORD-1093 (MSG-13, flag MESSAGE_STATUS_CAS): compare-and-set status write.
 *
 * The UPDATE only matches while the row still has the status and `updated_at`
 * we read (`trg_messages_updated_at` bumps `updated_at` on every write), so two
 * concurrent statuses cannot regress each other or drop each other's payload
 * merge: the loser re-reads and re-decides. A status that does not progress
 * (stale, duplicate, out of order) never touches the row.
 */
const applyProviderStatusWithCompareAndSet = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	input: {
		readonly providerMessageId: string;
		readonly status: string;
		readonly timestamp?: string;
		readonly errorCode?: string;
	},
	nextStatus: Row<"messages">["status"],
	providerStatusAt: string,
): Promise<Row<"messages"> | null> => {
	for (let attempt = 1; ; attempt += 1) {
		const message = await loadMessageForProviderStatus(
			admin,
			workspaceId,
			input.providerMessageId,
		);
		if (!message) {
			return null;
		}
		if (
			!shouldProgressStatus(
				message.status as MessageStatus,
				nextStatus as MessageStatus,
			)
		) {
			return message;
		}
		const casResult = await admin
			.from("messages")
			.update({
				status: nextStatus,
				error_code: input.errorCode ?? message.error_code,
				updated_at: providerStatusAt,
				payload: {
					...(extractPayloadRecord(message.payload) ?? {}),
					lastProviderStatus: input.status,
					lastProviderTimestamp: input.timestamp,
				},
			})
			.eq("id", message.id)
			.eq("workspace_id", workspaceId)
			.eq("status", message.status)
			.eq("updated_at", message.updated_at)
			.select("*")
			.maybeSingle();
		if (casResult.error) {
			throw new Error(`update message status: ${casResult.error.message}`);
		}
		if (casResult.data) {
			return casResult.data;
		}
		if (attempt >= STATUS_CAS_MAX_ATTEMPTS) {
			// Idempotent: the job retry re-reads and re-applies.
			throw new Error(
				`update message status ${input.providerMessageId}: compare-and-set lost ${attempt} times`,
			);
		}
	}
};

export const applyProviderStatusUpdate = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	input: {
		readonly providerMessageId: string;
		readonly status: string;
		readonly timestamp?: string;
		readonly conversationExpiration?: string;
		readonly errorCode?: string;
		readonly raw: Record<string, unknown>;
	},
): Promise<false | AppliedProviderStatusUpdate> => {
	const nextStatus = mapProviderMessageStatus(input.status);
	const providerStatusAt = input.timestamp ?? nowIso();
	let updatedMessage: Row<"messages">;
	let statusUpdatedAt = providerStatusAt;

	if (isMessageStatusCasEnabled()) {
		const casMessage = await applyProviderStatusWithCompareAndSet(
			admin,
			workspaceId,
			input,
			nextStatus,
			providerStatusAt,
		);
		if (!casMessage) {
			return false;
		}
		updatedMessage = casMessage;
		statusUpdatedAt = casMessage.updated_at ?? providerStatusAt;
	} else {
		const message = await loadMessageForProviderStatus(
			admin,
			workspaceId,
			input.providerMessageId,
		);
		if (!message) {
			return false;
		}

		const shouldUpdateStatus = shouldProgressStatus(
			message.status as MessageStatus,
			nextStatus as MessageStatus,
		);
		const persistedStatus = shouldUpdateStatus ? nextStatus : message.status;
		statusUpdatedAt = shouldUpdateStatus
			? providerStatusAt
			: (message.updated_at ?? providerStatusAt);
		const updateResult = await admin
			.from("messages")
			.update({
				status: persistedStatus,
				error_code: input.errorCode ?? message.error_code,
				updated_at: statusUpdatedAt,
				payload: {
					...(extractPayloadRecord(message.payload) ?? {}),
					lastProviderStatus: input.status,
					lastProviderTimestamp: input.timestamp,
				},
			})
			.eq("id", message.id)
			.eq("workspace_id", workspaceId)
			.select("*")
			.single();

		updatedMessage = expectData(
			updateResult.data,
			updateResult.error,
			"update message status",
		);
	}

	await reconcileCampaignRecipientStatusInSupabase(admin, workspaceId, {
		message: updatedMessage,
		status: nextStatus,
		timestamp: input.timestamp,
		errorCode: input.errorCode,
		errorMessage: extractProviderErrorMessage(input.raw),
	});

	if (input.conversationExpiration) {
		const conversationExpirationMs = resolveConversationExpirationMs(
			input.conversationExpiration,
		);
		if (conversationExpirationMs !== null) {
			const conversationUpdate = await admin
				.from("conversations")
				.update({
					service_window_state: resolveServiceWindowState(
						input.conversationExpiration,
					),
					service_window_closes_at: new Date(
						conversationExpirationMs,
					).toISOString(),
				})
				.eq("id", updatedMessage.conversation_id)
				.eq("workspace_id", workspaceId);

			if (conversationUpdate.error) {
				throw new Error(
					`update conversation service window: ${conversationUpdate.error.message}`,
				);
			}
		}
	}

	await insertMessageEvent(admin, {
		workspaceId,
		messageId: updatedMessage.id,
		eventType: `provider.${input.status}`,
		providerEventId: [
			input.providerMessageId,
			input.status,
			input.timestamp ?? "undated",
		].join(":"),
		payload: input.raw as Json,
	});

	const providerMessageId =
		updatedMessage.provider_message_id ?? input.providerMessageId;
	return {
		messageId: updatedMessage.id,
		id: updatedMessage.id,
		conversationId: updatedMessage.conversation_id,
		contactId: updatedMessage.contact_id,
		providerMessageId,
		status: updatedMessage.status,
		updatedAt: updatedMessage.updated_at ?? statusUpdatedAt,
	};
};

type FailedDispatchRow = Pick<
	Row<"messages">,
	"id" | "workspace_id" | "payload"
>;

/**
 * Everything a failed dispatch records besides the message row: campaign
 * recipient and `provider.dispatch_failed` event (when a row was failed), and
 * the audit log.
 */
const recordMessageDispatchFailure = async (
	admin: SupabaseClient<Database>,
	job: Row<"outbox_jobs">,
	reason: string,
	failed: FailedDispatchRow | null,
) => {
	if (failed) {
		await reconcileCampaignRecipientStatusInSupabase(
			admin,
			failed.workspace_id,
			{
				message: failed,
				status: "failed",
				timestamp: nowIso(),
				errorCode: reason,
				errorMessage: reason,
				fallbackPayload: job.payload,
			},
		);

		await insertMessageEvent(admin, {
			workspaceId: failed.workspace_id,
			messageId: failed.id,
			eventType: "provider.dispatch_failed",
			providerEventId: `${job.id}:dispatch_failed`,
			payload: {
				reason,
			},
		});
	}

	await insertAuditLog(admin, {
		workspaceId: job.workspace_id,
		actorType: "system",
		action: "message.dispatch_failed",
		entityType: "outbox_job",
		entityId: job.id,
		summary: `Message dispatch blocked for job ${job.id}: ${reason}.`,
	});
};

export const failMessageDispatchInSupabase = async (
	admin: SupabaseClient<Database>,
	job: Row<"outbox_jobs">,
	reason: string,
) => {
	const payload = extractPayloadRecord(job.payload);
	const messageId =
		typeof payload?.messageId === "string" ? payload.messageId : undefined;

	let failed: FailedDispatchRow | null = null;
	if (messageId) {
		const updateResult = await admin
			.from("messages")
			.update({
				status: "failed",
				error_code: reason,
			})
			.eq("id", messageId)
			.eq("workspace_id", job.workspace_id)
			.select("id, workspace_id, payload")
			.maybeSingle();

		if (updateResult.error) {
			throw new Error(
				`mark message dispatch failure for ${messageId}: ${updateResult.error.message}`,
			);
		}
		failed = updateResult.data;
	}

	await recordMessageDispatchFailure(admin, job, reason, failed);
};

export const mergeMessagePayload = (
	currentPayload: Json,
	patch: Record<string, Json | undefined>,
): Json => ({
	...((extractPayloadRecord(currentPayload) as Record<
		string,
		Json | undefined
	> | null) ?? {}),
	...patch,
});

export const softDeleteMessageInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly conversationId: string;
		readonly messageId: string;
		readonly deletedBy: string;
		readonly deletedAt?: string;
	},
): Promise<Message | null> => {
	const existingResult = await admin
		.from("messages")
		.select("*")
		.eq("workspace_id", input.workspaceId)
		.eq("conversation_id", input.conversationId)
		.eq("id", input.messageId)
		.maybeSingle();

	if (existingResult.error) {
		throw new Error(
			`load message for soft delete: ${existingResult.error.message}`,
		);
	}
	if (!existingResult.data) {
		return null;
	}

	const deletedAt = input.deletedAt ?? nowIso();
	const payload = mergeMessagePayload(existingResult.data.payload, {
		deletedAt,
		deletedBy: input.deletedBy,
	});
	const updateResult = await admin
		.from("messages")
		.update({
			payload,
			updated_at: deletedAt,
		})
		.eq("workspace_id", input.workspaceId)
		.eq("conversation_id", input.conversationId)
		.eq("id", input.messageId)
		.select("*")
		.single();

	const updated = expectData(
		updateResult.data,
		updateResult.error,
		"soft delete message",
	);
	const { mapMessageRow } = await import("./conversations");
	await insertMessageEvent(admin, {
		workspaceId: input.workspaceId,
		messageId: input.messageId,
		eventType: "message.soft_deleted",
		providerEventId: `${input.messageId}:soft_deleted:${deletedAt}`,
		payload: {
			deletedAt,
			deletedBy: input.deletedBy,
		} as Json,
	});
	return mapMessageRow(updated);
};

export const loadMessageDispatchContext = async (
	admin: SupabaseClient<Database>,
	job: Row<"outbox_jobs">,
) => {
	const payload = extractPayloadRecord(job.payload);
	const messageId =
		typeof payload?.messageId === "string" ? payload.messageId : undefined;

	if (!messageId) {
		throw new Error(`outbox job ${job.id} is missing messageId`);
	}

	const messageResult = await admin
		.from("messages")
		.select("*")
		.eq("id", messageId)
		.eq("workspace_id", job.workspace_id)
		.maybeSingle();
	const message = expectData(
		messageResult.data,
		messageResult.error,
		`load message for dispatch ${messageId}`,
	);

	const [conversationResult, contactResult, channelResult] = await Promise.all([
		admin
			.from("conversations")
			.select("*")
			.eq("id", message.conversation_id)
			.eq("workspace_id", job.workspace_id)
			.maybeSingle(),
		admin
			.from("contacts")
			.select("*")
			.eq("id", message.contact_id)
			.eq("workspace_id", job.workspace_id)
			.maybeSingle(),
		admin
			.from("channels")
			.select("*")
			.eq("id", message.channel_id)
			.eq("workspace_id", job.workspace_id)
			.maybeSingle(),
	]);

	const conversation = expectData(
		conversationResult.data,
		conversationResult.error,
		`load conversation for dispatch ${message.conversation_id}`,
	);
	const contact = expectData(
		contactResult.data,
		contactResult.error,
		`load contact for dispatch ${message.contact_id}`,
	);
	const channel = expectData(
		channelResult.data,
		channelResult.error,
		`load channel for dispatch ${message.channel_id}`,
	);

	let template: Row<"templates"> | null = null;
	let templateVersion:
		| NonNullable<
				Awaited<ReturnType<typeof loadTemplateVersionForMessageDispatch>>
		  >["templateVersion"]
		| null = null;
	if (message.send_mode === "template") {
		if (!message.template_name) {
			throw new Error("template_name_required");
		}

		const templateLocale =
			typeof payload?.templateLocale === "string"
				? payload.templateLocale
				: undefined;
		// biome-ignore lint/suspicious/noExplicitAny: template_version_id pending generated types refresh
		const messageTemplateVersionId = (message as any).template_version_id;
		const pinnedTemplateVersionId =
			typeof messageTemplateVersionId === "string"
				? messageTemplateVersionId
				: typeof payload?.templateVersionId === "string"
					? payload.templateVersionId
					: undefined;

		if (pinnedTemplateVersionId) {
			const pinned = await loadTemplateVersionForMessageDispatch(admin, {
				workspaceId: job.workspace_id,
				templateVersionId: pinnedTemplateVersionId,
				fallbackTemplateName: message.template_name,
			});
			if (!pinned) {
				throw new Error(
					`load template version for dispatch ${pinnedTemplateVersionId}: missing data`,
				);
			}
			template = pinned.template;
			templateVersion = pinned.templateVersion;
		} else {
			template = await loadTemplateForChannelWaba(admin, {
				workspaceId: job.workspace_id,
				selectedChannel: channel,
				name: message.template_name,
				locale: templateLocale,
				notFoundMessage: `load template for dispatch ${message.template_name}: missing data`,
			});
		}
	}

	return {
		message,
		conversation,
		contact,
		channel,
		template,
		templateVersion,
	};
};

// ─── BORD-1093 (MSG-16/17/18): outbound send guard + error classes ───

type DispatchStateName = "submitting" | "accepted" | "rejected" | "unknown";

type DispatchState = {
	readonly state: DispatchStateName;
	readonly jobId?: string;
	readonly startedAt?: string;
};

const readDispatchState = (payload: Json): DispatchState | null => {
	const dispatch = extractPayloadRecord(payload)?.dispatch;
	if (
		typeof dispatch !== "object" ||
		dispatch === null ||
		Array.isArray(dispatch)
	) {
		return null;
	}
	const record = dispatch as Record<string, unknown>;
	const state = record.state;
	if (
		state !== "submitting" &&
		state !== "accepted" &&
		state !== "rejected" &&
		state !== "unknown"
	) {
		return null;
	}
	return {
		state,
		jobId: typeof record.jobId === "string" ? record.jobId : undefined,
		startedAt:
			typeof record.startedAt === "string" ? record.startedAt : undefined,
	};
};

const logDispatchDecision = (fields: Record<string, unknown>) => {
	console.log(JSON.stringify({ level: "info", ...fields }));
};

export type MetaSendOutcome =
	| {
			readonly kind: "accepted";
			readonly providerMessageId: string;
			readonly providerStatus: string;
			readonly raw: unknown;
	  }
	| {
			readonly kind: "rejected";
			readonly httpStatus: number | null;
			readonly classification: MetaSendErrorClassification;
			readonly errorMessage: string;
			readonly raw: unknown;
	  }
	| {
			/** Meta may have accepted: never re-POST without reconciliation. */
			readonly kind: "ambiguous";
			readonly reason:
				| "timeout"
				| "network"
				| "unparseable_success"
				| "http_5xx_no_error_code";
			readonly httpStatus?: number | null;
			readonly error?: unknown;
			readonly raw?: unknown;
	  }
	| {
			/** The request provably never reached Meta: safe to retry. */
			readonly kind: "pre_send_failure";
			readonly error: unknown;
	  };

/** Map a thrown fetch error to an outcome (timeout/reset are ambiguous). */
export const classifyMetaSendException = (error: unknown): MetaSendOutcome => {
	if (isPreSendNetworkError(error)) {
		return { kind: "pre_send_failure", error };
	}
	const name = error instanceof Error ? error.name : "";
	return {
		kind: "ambiguous",
		reason:
			name === "TimeoutError" || name === "AbortError" ? "timeout" : "network",
		error,
	};
};

/**
 * Outcome of a non-2xx Graph response (Cloud API and MM API).
 * With META_SEND_GUARD, a 5xx without a Graph error code is ambiguous: Meta's
 * edge can answer 502/503/504 after the message was accepted, so it becomes
 * "unknown" and is never re-POSTed (BORD-1093 review B1). Without the guard it
 * stays a transient rejection (previous bounded-retry behaviour).
 */
const resolveMetaHttpFailureOutcome = (input: {
	readonly sendGuardEnabled: boolean;
	readonly httpStatus: number | null;
	readonly raw: unknown;
	readonly fallbackMessage: string;
}): Exclude<MetaSendOutcome, { kind: "accepted" }> => {
	const details = extractMetaGraphError(input.raw);
	if (
		input.sendGuardEnabled &&
		isAmbiguousMetaHttpFailure({
			code: details.code,
			httpStatus: input.httpStatus,
		})
	) {
		return {
			kind: "ambiguous",
			reason: "http_5xx_no_error_code",
			httpStatus: input.httpStatus,
			raw: input.raw,
		};
	}
	return {
		kind: "rejected",
		httpStatus: input.httpStatus,
		classification: classifyMetaSendError({
			code: details.code,
			httpStatus: input.httpStatus,
		}),
		errorMessage: details.message ?? input.fallbackMessage,
		raw: input.raw,
	};
};

/** The error the worker requeues with a delay (`metaRateLimitCode`). */
const buildRateLimitError = (
	message: string,
	classification: MetaSendErrorClassification,
) =>
	Object.assign(new Error(message), {
		// Read by apps/worker (BORD-291). HTTP 429 without a Meta code maps to 429.
		metaRateLimitCode: classification.code ?? 429,
		metaErrorClass: classification.errorClass,
		retryAfterMs: classification.retryAfterMs,
	});

type DispatchClaim =
	| { readonly kind: "claimed"; readonly payload: Json }
	| { readonly kind: "already_accepted"; readonly message: Row<"messages"> }
	| { readonly kind: "in_flight"; readonly state: DispatchStateName };

/**
 * Compare-and-set `payload.dispatch.state = submitting` before the POST. Only
 * one attempt can win; the loser re-reads and backs off. Requires
 * `provider_message_id IS NULL` and the `updated_at` we read.
 */
const claimMessageDispatch = async (
	admin: SupabaseClient<Database>,
	job: Row<"outbox_jobs">,
	message: Row<"messages">,
): Promise<DispatchClaim> => {
	let current = message;
	for (let attempt = 1; attempt <= 3; attempt += 1) {
		if (current.provider_message_id) {
			return { kind: "already_accepted", message: current };
		}
		const state = readDispatchState(current.payload)?.state;
		if (state === "submitting" || state === "unknown") {
			return { kind: "in_flight", state };
		}
		const payload = mergeMessagePayload(current.payload, {
			dispatch: toJson({
				state: "submitting",
				jobId: job.id,
				attempt: job.attempt_count,
				startedAt: nowIso(),
			}),
		});
		const claimResult = await admin
			.from("messages")
			.update({ payload })
			.eq("id", current.id)
			.eq("workspace_id", job.workspace_id)
			.is("provider_message_id", null)
			.eq("updated_at", current.updated_at)
			.select("*")
			.maybeSingle();
		if (claimResult.error) {
			throw new Error(
				`claim message dispatch ${current.id}: ${claimResult.error.message}`,
			);
		}
		if (claimResult.data) {
			return { kind: "claimed", payload: claimResult.data.payload };
		}
		const reread = await admin
			.from("messages")
			.select("*")
			.eq("id", current.id)
			.eq("workspace_id", job.workspace_id)
			.maybeSingle();
		current = expectData(
			reread.data,
			reread.error,
			`reload message after lost dispatch claim ${current.id}`,
		);
	}
	return { kind: "in_flight", state: "submitting" };
};

const recordDispatchState = async (
	admin: SupabaseClient<Database>,
	job: Row<"outbox_jobs">,
	messageId: string,
	basePayload: Json,
	dispatch: Record<string, Json | undefined>,
) => {
	const result = await admin
		.from("messages")
		.update({
			payload: mergeMessagePayload(basePayload, {
				dispatch: toJson({ ...dispatch, jobId: job.id, at: nowIso() }),
			}),
		})
		.eq("id", messageId)
		.eq("workspace_id", job.workspace_id);
	if (result.error) {
		throw new Error(
			`record dispatch state for ${messageId}: ${result.error.message}`,
		);
	}
};

/**
 * Persist Meta's acceptance. Retried inline (bounded) because losing this
 * write after Meta accepted is what used to turn a DB blip into a re-POST.
 */
const persistAcceptedDispatch = async (
	admin: SupabaseClient<Database>,
	job: Row<"outbox_jobs">,
	messageId: string,
	providerMessageId: string,
	update: Record<string, unknown>,
	label: string,
): Promise<Row<"messages">> => {
	const delaysMs = [0, 250, 1_000];
	let lastError: string | null = null;
	for (const delayMs of delaysMs) {
		if (delayMs > 0) {
			await new Promise((resolve) => setTimeout(resolve, delayMs));
		}
		const result = await admin
			.from("messages")
			// biome-ignore lint/suspicious/noExplicitAny: mm_ad_id is not in generated types.
			.update(update as any)
			.eq("id", messageId)
			.eq("workspace_id", job.workspace_id)
			.select("*")
			.single();
		if (!result.error && result.data) {
			return result.data;
		}
		lastError = result.error?.message ?? "missing data";
	}
	// Keep the provider id in the job error so the send can be reconciled.
	throw new Error(
		`${label} ${messageId} (provider id ${providerMessageId}): ${lastError}`,
	);
};

/** Returns the existing dispatch result without contacting Meta again. */
const returnAlreadyDispatchedMessage = async (
	admin: SupabaseClient<Database>,
	job: Row<"outbox_jobs">,
	message: Row<"messages">,
) => {
	const providerMessageId = message.provider_message_id ?? "";
	logDispatchDecision({
		event: "message.dispatch.skipped",
		reason: "provider_message_id_present",
		job_id: job.id,
		message_id: message.id,
		status: message.status,
	});
	// Idempotent (upsert on provider_event_id): heals a missing accept event
	// when the previous attempt failed between the message update and here.
	await insertMessageEvent(admin, {
		workspaceId: job.workspace_id,
		messageId: message.id,
		eventType: "provider.dispatch_accepted",
		providerEventId: providerMessageId,
		payload: (extractPayloadRecord(message.payload)?.dispatchResponse ??
			{}) as Json,
	});
	return {
		message,
		providerMessageId,
		providerStatus: message.status,
	};
};

/** error_code for a send whose outcome is unknown (BORD-1093, MSG-17). */
export const DISPATCH_OUTCOME_UNKNOWN = "dispatch_outcome_unknown";

/**
 * Ambiguous send (timeout / reset after the request left, 2xx without a
 * provider id, or an attempt that died mid-flight): mark the message failed
 * with `dispatch_outcome_unknown` and never auto-retry. A status webhook or an
 * operator resolves it; a blind retry could deliver the message twice.
 */
const markDispatchOutcomeUnknown = async (
	admin: SupabaseClient<Database>,
	job: Row<"outbox_jobs">,
	message: Row<"messages">,
	basePayload: Json,
	input: { readonly reason: string; readonly httpStatus?: number | null },
) => {
	await recordDispatchState(admin, job, message.id, basePayload, {
		state: "unknown",
		reason: input.reason,
	});
	await failMessageDispatchInSupabase(admin, job, DISPATCH_OUTCOME_UNKNOWN);
	console.warn(
		JSON.stringify({
			level: "warn",
			event: "message.dispatch.outcome_unknown",
			reason: input.reason,
			...(input.httpStatus != null ? { http_status: input.httpStatus } : {}),
			job_id: job.id,
			job_type: job.job_type,
			workspace_id: job.workspace_id,
			message_id: message.id,
		}),
	);
};

const resolveDispatchFailureReason = (
	api: "cloud" | "mm",
	code: number | null,
): string => {
	if (api === "cloud") {
		return code !== null ? `meta_${code}` : "meta_dispatch_failed";
	}
	if (code === 131050) return "user_opted_out";
	// BORD-362 label kept for reporting continuity.
	if (code === 131047) return "ttl_expired";
	return `meta_mm_${code ?? "unknown"}`;
};

/**
 * Apply the retry class of a failed send (BORD-1093, MSG-18):
 *   rate_limited        → requeue with delay (worker `metaRateLimitCode`)
 *   backoff / transient → mark failed + throw (bounded worker backoff)
 *   permanent           → mark failed, return (job completes, no retry)
 *   pre_send_failure    → throw (provably not sent, safe to retry)
 *   ambiguous           → META_SEND_GUARD on: unknown, no retry;
 *                         off: legacy behaviour (throw → retry)
 */
const handleFailedMetaSend = async (
	admin: SupabaseClient<Database>,
	job: Row<"outbox_jobs">,
	input: {
		readonly message: Row<"messages">;
		readonly basePayload: Json;
		readonly outcome: Exclude<MetaSendOutcome, { kind: "accepted" }>;
		readonly sendGuardEnabled: boolean;
		readonly api: "cloud" | "mm";
		readonly recipient: string | null;
	},
): Promise<undefined> => {
	const { outcome, message } = input;
	if (outcome.kind === "pre_send_failure") {
		if (input.sendGuardEnabled) {
			await recordDispatchState(admin, job, message.id, input.basePayload, {
				state: "rejected",
				reason: "pre_send_network_error",
				retryable: true,
			});
		}
		throw outcome.error;
	}

	if (outcome.kind === "ambiguous") {
		if (input.sendGuardEnabled) {
			await markDispatchOutcomeUnknown(admin, job, message, input.basePayload, {
				reason: outcome.reason,
				httpStatus: outcome.httpStatus,
			});
			return undefined;
		}
		if (outcome.reason === "unparseable_success") {
			await failMessageDispatchInSupabase(
				admin,
				job,
				resolveDispatchFailureReason(input.api, null),
			);
			throw new Error("Meta dispatch failed: unparseable success response");
		}
		// Legacy (flag off): the worker retries and may re-POST.
		throw outcome.error;
	}

	const { classification } = outcome;
	if (input.sendGuardEnabled) {
		await recordDispatchState(admin, job, message.id, input.basePayload, {
			state: "rejected",
			errorClass: classification.errorClass,
			code: classification.code,
			retryable: classification.retryable,
		});
	}
	logDispatchDecision({
		event: "message.dispatch.rejected",
		api: input.api,
		job_id: job.id,
		message_id: message.id,
		http_status: outcome.httpStatus,
		code: classification.code,
		error_class: classification.errorClass,
		label: classification.label,
	});

	if (classification.errorClass === "rate_limited") {
		throw buildRateLimitError(
			`Meta rate limit (${classification.code ?? outcome.httpStatus ?? "unknown"}): ${outcome.errorMessage}`,
			classification,
		);
	}

	await failMessageDispatchInSupabase(
		admin,
		job,
		resolveDispatchFailureReason(input.api, classification.code),
	);

	if (input.api === "mm" && classification.code === 131050) {
		// User has stopped marketing messages: mark the contact unsubscribed so
		// future sends skip them (best effort).
		try {
			await admin
				.from("contacts")
				.update({
					subscriber_status: "unsubscribed",
					updated_at: new Date().toISOString(),
				})
				.eq("workspace_id", job.workspace_id)
				.eq("wa_id", input.recipient ?? "");
			console.log(
				`[mm-api] contact marked unsubscribed after 131050 (workspace ${job.workspace_id})`,
			);
		} catch (subErr) {
			console.warn(
				"[mm-api] failed to mark contact unsubscribed after 131050",
				(subErr as Error).message,
			);
		}
	}

	if (classification.errorClass === "permanent") {
		// Fail without retry: the job completes with the message marked failed
		// (`meta_<code>` / `meta_mm_<code>`). Keep the drop visible: 131042 and
		// 131049 used to be retried for hours, now they stop on attempt 1.
		console.warn(
			JSON.stringify({
				level: "warn",
				event: "message.dispatch.permanent_failure",
				jobType: job.job_type,
				workspaceId: job.workspace_id,
				code: classification.code,
				label: classification.label,
				api: input.api,
				httpStatus: outcome.httpStatus,
				jobId: job.id,
				messageId: message.id,
			}),
		);
		return undefined;
	}

	throw Object.assign(
		new Error(
			input.api === "mm"
				? `MM API dispatch failed: ${outcome.errorMessage}`
				: `Meta dispatch failed: ${outcome.errorMessage}`,
		),
		{
			metaErrorClass: classification.errorClass,
			retryAfterMs: classification.retryAfterMs,
		},
	);
};

type MintedDispatch<T> =
	| { readonly kind: "minted"; readonly value: T }
	| { readonly kind: "already_dispatched"; readonly message: Row<"messages"> };

/**
 * Fails the message for a pre-claim reason specific to this attempt, unless
 * another attempt (duplicate job, stale-lease re-claim) has claimed or
 * completed the dispatch since this one loaded the row (PR #1618 review N1).
 * Compare-and-set like claimMessageDispatch: `failed` is written only while
 * `provider_message_id IS NULL`, `payload.dispatch.state` is not
 * submitting/unknown and `updated_at` is the value last read. Otherwise
 * nothing is written: no campaign-recipient reconcile, no
 * `provider.dispatch_failed` event, no audit row.
 */
const failUnclaimedMessageDispatch = async (
	admin: SupabaseClient<Database>,
	job: Row<"outbox_jobs">,
	message: Row<"messages">,
	reason: string,
): Promise<
	| { readonly kind: "failed" }
	| { readonly kind: "already_accepted"; readonly message: Row<"messages"> }
	| { readonly kind: "held" }
> => {
	let current = message;
	for (let attempt = 1; attempt <= 3; attempt += 1) {
		if (current.provider_message_id) {
			return { kind: "already_accepted", message: current };
		}
		const state = readDispatchState(current.payload)?.state;
		if (state === "submitting" || state === "unknown") {
			return { kind: "held" };
		}
		const updateResult = await admin
			.from("messages")
			.update({ status: "failed", error_code: reason })
			.eq("id", current.id)
			.eq("workspace_id", job.workspace_id)
			.is("provider_message_id", null)
			.eq("updated_at", current.updated_at)
			.select("id, workspace_id, payload")
			.maybeSingle();
		if (updateResult.error) {
			throw new Error(
				`mark message dispatch failure for ${current.id}: ${updateResult.error.message}`,
			);
		}
		if (updateResult.data) {
			await recordMessageDispatchFailure(admin, job, reason, updateResult.data);
			return { kind: "failed" };
		}
		const reread = await admin
			.from("messages")
			.select("*")
			.eq("id", current.id)
			.eq("workspace_id", job.workspace_id)
			.maybeSingle();
		current = expectData(
			reread.data,
			reread.error,
			`reload message after a lost dispatch-failure write ${current.id}`,
		);
	}
	// The row keeps changing under this attempt: leave it to the writer.
	return { kind: "held" };
};

/**
 * BORD-1109: mint the provider media links of one dispatch (send time).
 * `value` keeps the stored links and is what gets persisted
 * (dispatchRequest, provider.dispatch_requested); only the returned copy goes
 * on the wire. Runs before the dispatch claim, so a failure has sent nothing
 * and leaves no in-flight state: the message is failed with
 * `media_link_presign_failed` and the MediaLinkResolutionError (class
 * "transient") is rethrown for the worker's bounded retry, like a transient
 * Meta rejection. Never falls back to sending the stored link.
 *
 * The failure belongs to this attempt only, so it never overwrites another
 * attempt's dispatch (failUnclaimedMessageDispatch): if a duplicate job or a
 * stale-lease re-claim has sent the message meanwhile, its accepted result is
 * returned (`already_dispatched`); if one holds the claim, nothing is written
 * and the error is still rethrown.
 */
const mintDispatchMediaLinks = async <T>(
	admin: SupabaseClient<Database>,
	job: Row<"outbox_jobs">,
	message: Row<"messages">,
	value: T,
	scope: { readonly workspaceId: string; readonly s3Key: string | null },
): Promise<MintedDispatch<T>> => {
	try {
		return {
			kind: "minted",
			value: await mintProviderMediaLinks(value, scope),
		};
	} catch (error) {
		const failure =
			error instanceof MediaLinkResolutionError
				? error
				: new MediaLinkResolutionError(error);
		const cause = failure.cause;
		console.warn(
			JSON.stringify({
				level: "warn",
				event: "message.dispatch.media_link_failed",
				jobType: job.job_type,
				jobId: job.id,
				messageId: message.id,
				workspaceId: job.workspace_id,
				errorClass: failure.metaErrorClass,
				cause:
					cause instanceof Error
						? `${cause.name}: ${cause.message}`.slice(0, 300)
						: typeof cause,
			}),
		);
		const outcome = await failUnclaimedMessageDispatch(
			admin,
			job,
			message,
			MEDIA_LINK_PRESIGN_FAILED,
		);
		if (outcome.kind === "already_accepted") {
			return { kind: "already_dispatched", message: outcome.message };
		}
		throw failure;
	}
};

export const dispatchMessageViaMetaInSupabase = async (
	admin: SupabaseClient<Database>,
	job: Row<"outbox_jobs">,
) => {
	const { parseMetaSendResponse } = await import("@repo/whatsapp");
	// Use job.workspace_id for multi-tenant isolation — never use env-var workspace (BORD-152)
	if (!job.workspace_id) {
		await failMessageDispatchInSupabase(admin, job, "missing_workspace_id");
		return;
	}
	// biome-ignore lint/style/noNonNullAssertion: justified non-null assertion
	const workspace = (
		await admin
			.from("workspaces")
			.select("id, slug, name, locale, timezone, metadata")
			.eq("id", job.workspace_id)
			.single()
	).data!;
	if (!workspace) {
		await failMessageDispatchInSupabase(admin, job, "workspace_not_found");
		return;
	}
	const { message, conversation, contact, channel, template } =
		await loadMessageDispatchContext(admin, job);
	const channelProvider = normalizeChannelProvider(
		(channel as { provider?: unknown }).provider,
	);
	if (channelProvider !== "meta_whatsapp_cloud") {
		await failMessageDispatchInSupabase(
			admin,
			job,
			"unsupported_channel_provider",
		);
		throw new Error(
			"message.dispatch is only supported for Meta WhatsApp channels",
		);
	}

	// BORD-1093 (MSG-17): a provider id means Meta already accepted this
	// message. Never POST it again — a retry after a post-accept failure, a
	// duplicate job or a stale-lease re-claim would deliver it twice.
	if (message.provider_message_id) {
		return returnAlreadyDispatchedMessage(admin, job, message);
	}
	const sendGuardEnabled = isMetaSendGuardEnabled();
	const sendTimeoutMs = resolveMetaSendTimeoutMs(
		process.env.META_SEND_TIMEOUT_MS,
	);
	// The deadline only applies together with the double-send guard: without
	// the guard, a deadline would turn a slow but accepted send into a generic
	// retry (re-POST). Guard off = previous behaviour, no deadline.
	const sendDeadlineMs = sendGuardEnabled ? sendTimeoutMs : undefined;
	if (sendGuardEnabled) {
		const prior = readDispatchState(message.payload);
		if (prior?.state === "unknown") {
			logDispatchDecision({
				event: "message.dispatch.skipped",
				reason: "outcome_unknown_awaiting_reconciliation",
				job_id: job.id,
				message_id: message.id,
			});
			return;
		}
		if (prior?.state === "submitting") {
			const startedAtMs = prior.startedAt
				? Date.parse(prior.startedAt)
				: Number.NaN;
			if (
				Number.isFinite(startedAtMs) &&
				Date.now() - startedAtMs < sendTimeoutMs + 30_000
			) {
				// Another attempt may still be waiting on Meta: back off, no POST.
				throw new Error(
					`message ${message.id} dispatch is in flight (job ${prior.jobId ?? "unknown"}); retry later`,
				);
			}
			// A previous attempt died between its claim and its outcome. Meta may
			// have accepted: hold for reconciliation instead of re-POSTing.
			await markDispatchOutcomeUnknown(admin, job, message, message.payload, {
				reason: "previous_attempt_unfinished",
			});
			return;
		}
	}

	const env = keys();
	// Wave 3: resolve the token for this channel's WABA (per-provider-account),
	// falling back to the workspace-default token then env. `channel` is already
	// loaded above, so no extra fetch in the hot path.
	const accessToken = await resolveChannelAccessToken(admin, {
		workspaceId: workspace.id,
		channel: channel as {
			readonly id?: string | null;
			readonly waba_id?: string | null;
			readonly provider_account_id?: string | null;
			readonly display_name?: string | null;
		},
	});
	if (!accessToken) {
		await failMessageDispatchInSupabase(admin, job, "meta_credentials_missing");
		throw new Error("Meta access token is not configured");
	}

	if (!channel.is_active) {
		await failMessageDispatchInSupabase(admin, job, "channel_inactive");
		throw new Error(`channel ${channel.id} is inactive`);
	}

	const messagePayload =
		typeof message.payload === "object" &&
		message.payload !== null &&
		!Array.isArray(message.payload)
			? (message.payload as Record<string, unknown>)
			: {};
	const allowUnsubscribedTransactionalAck =
		message.send_mode !== "template" &&
		messagePayload.allowUnsubscribedTransactionalAck === true;

	if (
		contact.subscriber_status === "unsubscribed" &&
		!allowUnsubscribedTransactionalAck
	) {
		await failMessageDispatchInSupabase(admin, job, "contact_unsubscribed");
		throw new Error(`contact ${contact.id} is unsubscribed`);
	}

	if (
		message.send_mode !== "template" &&
		conversation.service_window_state !== "open"
	) {
		await failMessageDispatchInSupabase(admin, job, "service_window_closed");
		throw new Error(
			`conversation ${conversation.id} is not eligible for freeform sends`,
		);
	}

	if (message.send_mode === "template") {
		if (!template) {
			await failMessageDispatchInSupabase(admin, job, "template_not_found");
			throw new Error(`template ${message.template_name} was not found`);
		}

		if (template.status !== "approved") {
			await failMessageDispatchInSupabase(admin, job, "template_not_approved");
			throw new Error(
				`template ${template.name} is not approved for send (${template.status})`,
			);
		}
	}

	const recipient = contact.wa_id ?? contact.phone_e164;

	const resolvedSendMode =
		message.send_mode === "template"
			? ("template" as const)
			: message.send_mode === "media"
				? ("media" as const)
				: message.send_mode === "interactive"
					? ("interactive" as const)
					: message.send_mode === "reaction"
						? ("reaction" as const)
						: ("freeform" as const);

	const payload = buildMetaSendPayload({
		to: recipient,
		body:
			resolvedSendMode === "reaction" &&
			typeof messagePayload.reactionEmoji === "string"
				? messagePayload.reactionEmoji
				: message.body,
		sendMode: resolvedSendMode,
		templateName: template?.name ?? message.template_name ?? undefined,
		templateLanguage: template?.locale,
		templateComponents: Array.isArray(messagePayload.templateComponents)
			? (messagePayload.templateComponents as import("@repo/whatsapp").TemplateComponent[])
			: undefined,
		reactionTargetProviderMessageId:
			resolvedSendMode === "reaction" &&
			typeof messagePayload.reactionTargetProviderMessageId === "string"
				? messagePayload.reactionTargetProviderMessageId
				: undefined,
		replyToProviderMessageId:
			typeof messagePayload.replyToProviderMessageId === "string"
				? messagePayload.replyToProviderMessageId
				: undefined,
		...(resolvedSendMode === "media"
			? {
					mediaUrl:
						typeof messagePayload.mediaUrl === "string"
							? messagePayload.mediaUrl
							: undefined,
					mediaType:
						typeof messagePayload.mediaType === "string"
							? (messagePayload.mediaType as
									| "image"
									| "video"
									| "document"
									| "audio")
							: undefined,
					mediaCaption:
						typeof messagePayload.mediaCaption === "string"
							? messagePayload.mediaCaption
							: undefined,
					mediaFilename:
						typeof messagePayload.mediaFilename === "string"
							? messagePayload.mediaFilename
							: undefined,
				}
			: {}),
		...(resolvedSendMode === "interactive"
			? {
					interactiveType:
						typeof messagePayload.interactiveType === "string"
							? (messagePayload.interactiveType as "button" | "list" | "flow")
							: undefined,
					interactiveBody:
						typeof messagePayload.interactiveBody === "string"
							? messagePayload.interactiveBody
							: undefined,
					interactiveHeader:
						typeof messagePayload.interactiveHeader === "object" &&
						messagePayload.interactiveHeader !== null
							? (messagePayload.interactiveHeader as import("@repo/whatsapp").InteractiveHeader)
							: undefined,
					interactiveFooter:
						typeof messagePayload.interactiveFooter === "object" &&
						messagePayload.interactiveFooter !== null
							? (messagePayload.interactiveFooter as import("@repo/whatsapp").InteractiveFooter)
							: undefined,
					interactiveButtons: Array.isArray(messagePayload.interactiveButtons)
						? (messagePayload.interactiveButtons as readonly {
								readonly id: string;
								readonly title: string;
							}[])
						: undefined,
					interactiveListSections: Array.isArray(
						messagePayload.interactiveListSections,
					)
						? (messagePayload.interactiveListSections as readonly import("@repo/whatsapp").InteractiveListSection[])
						: undefined,
					interactiveListButtonLabel:
						typeof messagePayload.interactiveListButtonLabel === "string"
							? messagePayload.interactiveListButtonLabel
							: undefined,
					flowId:
						typeof messagePayload.flowId === "string"
							? messagePayload.flowId
							: undefined,
					flowToken:
						typeof messagePayload.flowToken === "string"
							? messagePayload.flowToken
							: undefined,
					flowCta:
						typeof messagePayload.flowCta === "string"
							? messagePayload.flowCta
							: undefined,
					flowAction:
						messagePayload.flowAction === "navigate" ||
						messagePayload.flowAction === "data_exchange"
							? messagePayload.flowAction
							: undefined,
					flowActionPayload:
						typeof messagePayload.flowActionPayload === "object" &&
						messagePayload.flowActionPayload !== null &&
						!Array.isArray(messagePayload.flowActionPayload)
							? (messagePayload.flowActionPayload as Record<string, unknown>)
							: undefined,
				}
			: {}),
	});
	const apiVersion = resolveEffectiveProviderApiVersion(env);
	// BORD-1109: provider media links are minted per send branch, before the
	// claim (mintDispatchMediaLinks). A row's media_s3_key only applies to the
	// single link of a media message.
	const storedMediaS3Key = (message as { media_s3_key?: unknown }).media_s3_key;
	const mediaLinkScope = {
		workspaceId: workspace.id,
		s3Key:
			resolvedSendMode === "media" && typeof storedMediaS3Key === "string"
				? storedMediaS3Key
				: null,
	};

	// BORD-373: Route MARKETING templates through MM API when channel has mm_api_enabled.
	// biome-ignore lint/suspicious/noExplicitAny: mm_api_enabled/marketing_send_mode not yet in generated types
	const channelAny = channel as any;
	const mmApiEnabled = Boolean(channelAny?.mm_api_enabled);
	const marketingSendMode =
		(channelAny?.marketing_send_mode as string) ?? "cloud_api";
	const templateCategory =
		(template?.category as string | undefined)?.toLowerCase() ?? "";
	const isMarketingTemplate = templateCategory === "marketing";

	// Use MM API when:
	// - mm_api_enabled is true on the channel (ToS signed), AND
	// - template is MARKETING category, AND
	// - marketing_send_mode is NOT 'cloud_api' (cloud_api = force Cloud API regardless)
	const useMMApi =
		mmApiEnabled && isMarketingTemplate && marketingSendMode !== "cloud_api";

	if (useMMApi) {
		// Re-use the components from the message payload if available
		const componentsFromPayload = Array.isArray(messagePayload.components)
			? (messagePayload.components as Array<Record<string, unknown>>)
			: Array.isArray(messagePayload.templateComponents)
				? (messagePayload.templateComponents as Array<Record<string, unknown>>)
				: undefined;
		const mintedComponents = componentsFromPayload
			? await mintDispatchMediaLinks(
					admin,
					job,
					message,
					componentsFromPayload,
					mediaLinkScope,
				)
			: undefined;
		if (mintedComponents?.kind === "already_dispatched") {
			return returnAlreadyDispatchedMessage(
				admin,
				job,
				mintedComponents.message,
			);
		}
		const wireComponents = mintedComponents?.value;

		let mmBasePayload: Json = message.payload;
		if (sendGuardEnabled) {
			const claim = await claimMessageDispatch(admin, job, message);
			if (claim.kind === "already_accepted") {
				return returnAlreadyDispatchedMessage(admin, job, claim.message);
			}
			if (claim.kind === "in_flight") {
				throw new Error(
					`message ${message.id} dispatch is ${claim.state}; retry later`,
				);
			}
			mmBasePayload = claim.payload;
		}

		await insertMessageEvent(admin, {
			workspaceId: job.workspace_id,
			messageId: message.id,
			eventType: "provider.dispatch_requested",
			providerEventId: `${job.id}:dispatch_requested`,
			payload: toJson(payload),
		});

		let mmOutcome: MetaSendOutcome;
		try {
			const mmResult = await sendMarketingMessage({
				phoneNumberId: channel.phone_number_id,
				to: recipient,
				templateName:
					// biome-ignore lint/style/noNonNullAssertion: validated above
					template!.name,
				languageCode: template?.locale ?? "en",
				components: wireComponents,
				token: accessToken,
				messageActivitySharing: Boolean(
					channelAny?.mm_api_message_activity_sharing ?? true,
				),
				// BORD-362: TTL from campaign settings or message payload; undefined = no TTL (message does not expire)
				ttl:
					typeof messagePayload.mmSendTtl === "number"
						? messagePayload.mmSendTtl
						: undefined,
				timeoutMs: sendDeadlineMs,
			});
			mmOutcome =
				mmResult.providerMessageId || !sendGuardEnabled
					? {
							kind: "accepted",
							providerMessageId: mmResult.providerMessageId,
							providerStatus: "accepted",
							raw: mmResult.raw,
						}
					: // 2xx without a provider id: Meta may have accepted.
						{
							kind: "ambiguous",
							reason: "unparseable_success",
							raw: mmResult.raw,
						};
		} catch (err) {
			if (err instanceof MetaMarketingMessageError) {
				mmOutcome = resolveMetaHttpFailureOutcome({
					sendGuardEnabled,
					httpStatus: err.status ?? null,
					raw: err.raw,
					fallbackMessage: err.message,
				});
			} else {
				mmOutcome = classifyMetaSendException(err);
			}
		}

		if (mmOutcome.kind !== "accepted") {
			return handleFailedMetaSend(admin, job, {
				message,
				basePayload: mmBasePayload,
				outcome: mmOutcome,
				sendGuardEnabled,
				api: "mm",
				recipient,
			});
		}

		const mmAcceptedStatus = mapProviderMessageStatus("accepted");

		// BORD-356: Extract ad_id from the MM API response if present.
		// The raw response shape is { messages: [{ id: string }], ... } but Meta
		// may also surface an `ad_id` top-level field for campaign-linked sends.
		// biome-ignore lint/suspicious/noExplicitAny: raw MM response shape varies.
		const mmRaw = mmOutcome.raw as any;
		const mmAdId: string | null =
			(typeof mmRaw?.ad_id === "string" ? mmRaw.ad_id : null) ??
			(typeof mmRaw?.messages?.[0]?.ad_id === "string"
				? mmRaw.messages[0].ad_id
				: null);

		const mmUpdatedMessage = await persistAcceptedDispatch(
			admin,
			job,
			message.id,
			mmOutcome.providerMessageId,
			{
				provider_message_id: mmOutcome.providerMessageId,
				status: mmAcceptedStatus,
				error_code: null,
				...(mmAdId !== null ? { mm_ad_id: mmAdId } : {}),
				payload: mergeMessagePayload(mmBasePayload, {
					dispatchRequest: toJson(payload),
					dispatchResponse: toJson(mmOutcome.raw),
					lastProviderStatus: "accepted",
					...(sendGuardEnabled
						? {
								dispatch: toJson({
									state: "accepted",
									jobId: job.id,
									providerMessageId: mmOutcome.providerMessageId,
									at: nowIso(),
								}),
							}
						: {}),
				}),
			},
			"update message after MM API dispatch",
		);

		await insertMessageEvent(admin, {
			workspaceId: job.workspace_id,
			messageId: message.id,
			eventType: "provider.dispatch_accepted",
			providerEventId: mmOutcome.providerMessageId,
			payload: toJson(mmOutcome.raw),
		});
		await insertAuditLog(admin, {
			workspaceId: job.workspace_id,
			actorType: "system",
			action: "message.dispatched",
			entityType: "message",
			entityId: message.id,
			summary: `Dispatched outbound ${message.send_mode} message ${message.id} to Meta via MM API.`,
		});

		return {
			message: mmUpdatedMessage,
			providerMessageId: mmOutcome.providerMessageId,
			providerStatus: mmAcceptedStatus,
		};
	}

	// Standard /messages path (Cloud API)
	const endpoint = `https://graph.facebook.com/${apiVersion}/${channel.phone_number_id}/messages`;
	const minted = await mintDispatchMediaLinks(
		admin,
		job,
		message,
		payload,
		mediaLinkScope,
	);
	if (minted.kind === "already_dispatched") {
		return returnAlreadyDispatchedMessage(admin, job, minted.message);
	}
	const wirePayload = minted.value;

	let basePayload: Json = message.payload;
	if (sendGuardEnabled) {
		const claim = await claimMessageDispatch(admin, job, message);
		if (claim.kind === "already_accepted") {
			return returnAlreadyDispatchedMessage(admin, job, claim.message);
		}
		if (claim.kind === "in_flight") {
			throw new Error(
				`message ${message.id} dispatch is ${claim.state}; retry later`,
			);
		}
		basePayload = claim.payload;
	}

	await insertMessageEvent(admin, {
		workspaceId: job.workspace_id,
		messageId: message.id,
		eventType: "provider.dispatch_requested",
		providerEventId: `${job.id}:dispatch_requested`,
		payload: toJson(payload),
	});

	let outcome: MetaSendOutcome;
	try {
		const response = await fetch(endpoint, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${accessToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify(wirePayload),
			// BORD-1093 (MSG-16): explicit deadline (META_SEND_GUARD only); expiry
			// is an ambiguous outcome.
			...(sendDeadlineMs !== undefined
				? { signal: AbortSignal.timeout(sendDeadlineMs) }
				: {}),
		});

		const rawResponse = (await response.json().catch(() => null)) as unknown;
		const parsedResponse = parseMetaSendResponse(rawResponse);

		if (response.ok && parsedResponse) {
			const providerMessage = parsedResponse.messages[0];
			outcome = {
				kind: "accepted",
				providerMessageId: providerMessage.id,
				providerStatus: providerMessage.message_status ?? "accepted",
				raw: rawResponse,
			};
		} else if (response.ok) {
			// 2xx without a provider id: Meta may have accepted the message.
			outcome = {
				kind: "ambiguous",
				reason: "unparseable_success",
				raw: rawResponse,
			};
		} else {
			outcome = resolveMetaHttpFailureOutcome({
				sendGuardEnabled,
				httpStatus: response.status,
				raw: rawResponse,
				fallbackMessage: response.statusText,
			});
		}
	} catch (error) {
		outcome = classifyMetaSendException(error);
	}

	if (outcome.kind !== "accepted") {
		return handleFailedMetaSend(admin, job, {
			message,
			basePayload,
			outcome,
			sendGuardEnabled,
			api: "cloud",
			recipient,
		});
	}

	const acceptedStatus = mapProviderMessageStatus(outcome.providerStatus);
	const updatedMessage = await persistAcceptedDispatch(
		admin,
		job,
		message.id,
		outcome.providerMessageId,
		{
			provider_message_id: outcome.providerMessageId,
			status: acceptedStatus,
			error_code: null,
			payload: mergeMessagePayload(basePayload, {
				dispatchRequest: toJson(payload),
				dispatchResponse: toJson(outcome.raw),
				lastProviderStatus: outcome.providerStatus,
				...(sendGuardEnabled
					? {
							dispatch: toJson({
								state: "accepted",
								jobId: job.id,
								providerMessageId: outcome.providerMessageId,
								at: nowIso(),
							}),
						}
					: {}),
			}),
		},
		"update message after dispatch",
	);
	const providerMessage = { id: outcome.providerMessageId };

	await insertMessageEvent(admin, {
		workspaceId: job.workspace_id,
		messageId: message.id,
		eventType: "provider.dispatch_accepted",
		providerEventId: providerMessage.id,
		payload: toJson(outcome.raw),
	});
	await insertAuditLog(admin, {
		workspaceId: job.workspace_id,
		actorType: "system",
		action: "message.dispatched",
		entityType: "message",
		entityId: message.id,
		summary: `Dispatched outbound ${message.send_mode} message ${message.id} to Meta.`,
	});

	// BORD-realtime: Broadcast message status update (queued → accepted/sent) so
	// the inbox UI reflects the dispatch result immediately without waiting for
	// a webhook status callback or a postgres_changes poll.
	void broadcastEvent(job.workspace_id, MESSAGE_STATUS_UPDATED, {
		messageId: message.id,
		conversationId: message.conversation_id,
		status: acceptedStatus,
		providerMessageId: providerMessage.id,
	});

	return {
		message: updatedMessage,
		providerMessageId: providerMessage.id,
		providerStatus: acceptedStatus,
	};
};
