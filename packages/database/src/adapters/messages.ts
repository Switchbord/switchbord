import { randomUUID } from "node:crypto";
import type { AuditLogEntry, ChannelProvider, Message } from "@repo/domain";
import type {
	NormalizedWebhookReaction,
	NormalizedWebhookReferral,
} from "@repo/whatsapp";
import {
	buildMetaSendPayload,
	MetaMarketingMessageError,
	providerConstraints,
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
import { OUTBOX_PRIORITY } from "../outbox-priorities";
import {
	type MessageStatus,
	shouldProgressStatus,
} from "../status-reconciliation";
import { reconcileCampaignRecipientStatusInSupabase } from "./campaigns";
import { WORKSPACE_CHANNEL_ROUTING_CONFLICT_ERROR } from "./channels";
import { normalizePhoneNumber } from "./contacts";
import {
	cancelPendingProactiveDraftsInSupabase,
	expirePendingConversationDraftsInSupabase,
} from "./gb-agent-settings";
import { resolveChannelAccessToken } from "./provider-accounts";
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

	const updateConversation = await admin
		.from("conversations")
		.update({
			last_message_at: createdAt,
		})
		.eq("id", conversation.id);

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
	const updateConversation = await admin
		.from("conversations")
		.update({ last_message_at: createdAt })
		.eq("id", conversation.id);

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

export const ensureChannelForSignal = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	input: {
		readonly phoneNumberId?: string;
		readonly displayPhoneNumber?: string;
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
	const wabaId = input.wabaId ?? env.DEFAULT_CHANNEL_WABA_ID;
	let channelId = existingChannel.data?.id;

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
				// biome-ignore lint/suspicious/noExplicitAny: phone_number_routing may lag generated types
				const routingUpdate = await (admin as any)
					.from("phone_number_routing")
					.update({
						workspace_id: workspaceId,
						channel_id: channelId,
						waba_id: wabaId,
						display_phone_number: phoneNumberE164,
						is_active: true,
					})
					.eq("phone_number_id", input.phoneNumberId)
					.select("phone_number_id")
					.maybeSingle();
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
		const updateResult = await admin
			.from("conversations")
			.update({
				status: "open",
				unread_count: existingResult.data.unread_count + 1,
				last_message_at: input.timestamp,
				service_window_state: "open",
				service_window_closes_at: closesAt,
				archived_at: null,
				closed_at: null,
				// biome-ignore lint/suspicious/noExplicitAny: archive columns are pending generated types
			} as any)
			.eq("id", existingResult.data.id)
			.select("*")
			.single();

		return expectData(
			updateResult.data,
			updateResult.error,
			"update inbound conversation",
		);
	}

	const insertResult = await admin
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
		})
		.select("*")
		.single();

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
	const messageResult = await admin
		.from("messages")
		.select("*")
		.eq("workspace_id", workspaceId)
		.eq("provider_message_id", input.providerMessageId)
		.maybeSingle();

	if (messageResult.error) {
		throw new Error(
			`load message for status ${input.providerMessageId}: ${messageResult.error.message}`,
		);
	}

	const message = messageResult.data;
	if (!message) {
		return false;
	}

	const nextStatus = mapProviderMessageStatus(input.status);
	const shouldUpdateStatus = shouldProgressStatus(
		message.status as MessageStatus,
		nextStatus as MessageStatus,
	);
	const persistedStatus = shouldUpdateStatus ? nextStatus : message.status;
	const providerStatusAt = input.timestamp ?? nowIso();
	const statusUpdatedAt = shouldUpdateStatus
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

	const updatedMessage = expectData(
		updateResult.data,
		updateResult.error,
		"update message status",
	);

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

export const failMessageDispatchInSupabase = async (
	admin: SupabaseClient<Database>,
	job: Row<"outbox_jobs">,
	reason: string,
) => {
	const payload = extractPayloadRecord(job.payload);
	const messageId =
		typeof payload?.messageId === "string" ? payload.messageId : undefined;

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

		if (updateResult.data) {
			await reconcileCampaignRecipientStatusInSupabase(
				admin,
				updateResult.data.workspace_id,
				{
					message: updateResult.data,
					status: "failed",
					timestamp: nowIso(),
					errorCode: reason,
					errorMessage: reason,
					fallbackPayload: job.payload,
				},
			);

			await insertMessageEvent(admin, {
				workspaceId: updateResult.data.workspace_id,
				messageId: updateResult.data.id,
				eventType: "provider.dispatch_failed",
				providerEventId: `${job.id}:dispatch_failed`,
				payload: {
					reason,
				},
			});
		}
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

		await insertMessageEvent(admin, {
			workspaceId: job.workspace_id,
			messageId: message.id,
			eventType: "provider.dispatch_requested",
			providerEventId: `${job.id}:dispatch_requested`,
			payload: toJson(payload),
		});

		try {
			const mmResult = await sendMarketingMessage({
				phoneNumberId: channel.phone_number_id,
				to: recipient,
				templateName:
					// biome-ignore lint/style/noNonNullAssertion: validated above
					template!.name,
				languageCode: template?.locale ?? "en",
				components: componentsFromPayload,
				token: accessToken,
				messageActivitySharing: Boolean(
					channelAny?.mm_api_message_activity_sharing ?? true,
				),
				// BORD-362: TTL from campaign settings or message payload; undefined = no TTL (message does not expire)
				ttl:
					typeof messagePayload.mmSendTtl === "number"
						? messagePayload.mmSendTtl
						: undefined,
			});

			const mmAcceptedStatus = mapProviderMessageStatus("accepted");

			// BORD-356: Extract ad_id from the MM API response if present.
			// The raw response shape is { messages: [{ id: string }], ... } but Meta
			// may also surface an `ad_id` top-level field for campaign-linked sends.
			// biome-ignore lint/suspicious/noExplicitAny: raw MM response shape varies.
			const mmRaw = mmResult.raw as any;
			const mmAdId: string | null =
				(typeof mmRaw?.ad_id === "string" ? mmRaw.ad_id : null) ??
				(typeof mmRaw?.messages?.[0]?.ad_id === "string"
					? mmRaw.messages[0].ad_id
					: null);

			const mmUpdateResult = await admin
				.from("messages")
				.update({
					provider_message_id: mmResult.providerMessageId,
					status: mmAcceptedStatus,
					error_code: null,
					// biome-ignore lint/suspicious/noExplicitAny: mm_ad_id is a new column not yet in generated types.
					...(mmAdId !== null ? ({ mm_ad_id: mmAdId } as any) : {}),
					payload: mergeMessagePayload(message.payload, {
						dispatchRequest: toJson(payload),
						dispatchResponse: toJson(mmResult.raw),
						lastProviderStatus: "accepted",
					}),
				})
				.eq("id", message.id)
				.eq("workspace_id", job.workspace_id)
				.select("*")
				.single();

			const mmUpdatedMessage = expectData(
				mmUpdateResult.data,
				mmUpdateResult.error,
				`update message after MM API dispatch ${message.id}`,
			);

			await insertMessageEvent(admin, {
				workspaceId: job.workspace_id,
				messageId: message.id,
				eventType: "provider.dispatch_accepted",
				providerEventId: mmResult.providerMessageId,
				payload: toJson(mmResult.raw),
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
				providerMessageId: mmResult.providerMessageId,
				providerStatus: mmAcceptedStatus,
			};
		} catch (err) {
			if (err instanceof MetaMarketingMessageError) {
				const mmErr = err as MetaMarketingMessageError;
				const rawErr =
					typeof mmErr.raw === "object" &&
					mmErr.raw !== null &&
					!Array.isArray(mmErr.raw)
						? (mmErr.raw as Record<string, unknown>)
						: null;
				const errorObj =
					rawErr &&
					typeof rawErr.error === "object" &&
					rawErr.error !== null &&
					!Array.isArray(rawErr.error)
						? (rawErr.error as Record<string, unknown>)
						: rawErr;
				const mmErrorCode =
					typeof errorObj?.code === "number" ? errorObj.code : null;

				if (mmErrorCode === 131050) {
					// User has stopped marketing messages
					await failMessageDispatchInSupabase(admin, job, "user_opted_out");
					// Best-effort: mark the contact as unsubscribed so future sends skip them.
					try {
						await admin
							.from("contacts")
							.update({
								subscriber_status: "unsubscribed",
								updated_at: new Date().toISOString(),
							})
							.eq("workspace_id", job.workspace_id)
							.eq("wa_id", recipient ?? "");
						console.log(
							`[mm-api] contact ${recipient} marked unsubscribed after 131050 (workspace ${job.workspace_id})`,
						);
					} catch (subErr) {
						console.warn(
							"[mm-api] failed to mark contact unsubscribed after 131050",
							(subErr as Error).message,
						);
					}
					throw new Error(
						`MM API: user opted out of marketing messages (${mmErrorCode})`,
					);
				}
				if (mmErrorCode === 131049) {
					// Per-user marketing message limit reached — back off like a rate limit
					const rateLimitErr = new Error(
						`MM API: per-user marketing message limit reached (${mmErrorCode})`,
					) as Error & { metaRateLimitCode: number };
					rateLimitErr.metaRateLimitCode = mmErrorCode;
					throw rateLimitErr;
				}
				// BORD-362: Message TTL expired — arrived as a send-time error (131047)
				// or as a status=failed webhook with code 130429. At send time we
				// fail the dispatch immediately with 'ttl_expired'.
				if (mmErrorCode === 131047 || mmErrorCode === 130429) {
					await failMessageDispatchInSupabase(admin, job, "ttl_expired");
					throw new Error(
						`MM API: message TTL expired — not delivered within TTL window (${mmErrorCode})`,
					);
				}
				// Generic MM API failure
				const errorMsg =
					typeof errorObj?.message === "string"
						? errorObj.message
						: mmErr.message;
				await failMessageDispatchInSupabase(
					admin,
					job,
					`meta_mm_${mmErrorCode ?? "unknown"}`,
				);
				throw new Error(`MM API dispatch failed: ${errorMsg}`);
			}
			throw err;
		}
	}

	// Standard /messages path (Cloud API)
	const endpoint = `https://graph.facebook.com/${apiVersion}/${channel.phone_number_id}/messages`;

	await insertMessageEvent(admin, {
		workspaceId: job.workspace_id,
		messageId: message.id,
		eventType: "provider.dispatch_requested",
		providerEventId: `${job.id}:dispatch_requested`,
		payload: toJson(payload),
	});

	const response = await fetch(endpoint, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${accessToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify(payload),
	});

	const rawResponse = (await response.json().catch(() => null)) as unknown;
	const parsedResponse = parseMetaSendResponse(rawResponse);

	if (!response.ok || !parsedResponse) {
		const responseRecord =
			typeof rawResponse === "object" &&
			rawResponse !== null &&
			!Array.isArray(rawResponse)
				? (rawResponse as Record<string, unknown>)
				: null;
		const errorRecord =
			responseRecord &&
			typeof responseRecord.error === "object" &&
			responseRecord.error !== null &&
			!Array.isArray(responseRecord.error)
				? (responseRecord.error as Record<string, unknown>)
				: null;
		const metaErrorCode =
			typeof errorRecord?.code === "number" ? errorRecord.code : null;
		const providerReason = metaErrorCode
			? `meta_${metaErrorCode}`
			: "meta_dispatch_failed";

		// BORD-291: Tag rate-limit errors so the worker can apply backoff
		// instead of permanently failing the job.
		if (metaErrorCode === 131056 || metaErrorCode === 131042) {
			const err = new Error(
				`Meta rate limit (${metaErrorCode}): ${typeof errorRecord?.message === "string" ? errorRecord.message : response.statusText}`,
			) as Error & { metaRateLimitCode: number };
			err.metaRateLimitCode = metaErrorCode;
			throw err;
		}

		await failMessageDispatchInSupabase(admin, job, providerReason);
		throw new Error(
			`Meta dispatch failed: ${typeof errorRecord?.message === "string" ? errorRecord.message : response.statusText}`,
		);
	}

	const providerMessage = parsedResponse.messages[0];
	const acceptedStatus = mapProviderMessageStatus(
		providerMessage.message_status ?? "accepted",
	);
	const updateResult = await admin
		.from("messages")
		.update({
			provider_message_id: providerMessage.id,
			status: acceptedStatus,
			error_code: null,
			payload: mergeMessagePayload(message.payload, {
				dispatchRequest: toJson(payload),
				dispatchResponse: toJson(rawResponse),
				lastProviderStatus: providerMessage.message_status ?? "accepted",
			}),
		})
		.eq("id", message.id)
		.eq("workspace_id", job.workspace_id)
		.select("*")
		.single();

	const updatedMessage = expectData(
		updateResult.data,
		updateResult.error,
		`update message after dispatch ${message.id}`,
	);

	await insertMessageEvent(admin, {
		workspaceId: job.workspace_id,
		messageId: message.id,
		eventType: "provider.dispatch_accepted",
		providerEventId: providerMessage.id,
		payload: toJson(rawResponse),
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
