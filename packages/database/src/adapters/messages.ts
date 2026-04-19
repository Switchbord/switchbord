import { randomUUID } from "node:crypto";
import type {
	AccountAlert,
	AccountAlertSeverity,
	AccountAlertStatus,
	AuditLogEntry,
	BillingSettings,
	Campaign,
	ChannelSettingsSummary,
	Contact,
	Conversation,
	CredentialSource,
	CredentialStatus,
	CredentialValidationStatus,
	CustomerDataSettings,
	DeveloperEndpoint,
	IntegrationInstall,
	Journey,
	Message,
	OnboardingStatus,
	OperationsSnapshot,
	Operator,
	OperatorAccessState,
	OutboxJob,
	RuntimeStatus,
	SettingsOverview,
	Tag,
	Template,
	WebhookDelivery,
	WorkspaceAccessSettings,
	WorkspaceContext,
	WorkspaceInviteStatus,
	WorkspaceInviteSummary,
	WorkspaceMemberRole,
	WorkspaceSecretKind,
} from "@repo/domain";
import {
	buildMetaSendPayload,
	detectConsentKeyword,
	extractMetaWebhookSignals,
	fetchMetaTemplates,
	type NormalizedWebhookAccountAlert,
	parseMetaSendResponse,
	providerConstraints,
	resolveProviderApiVersion,
	validateSendEligibility,
	validateTemplateSend,
	webhookEnvelopeSchema,
} from "@repo/whatsapp";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
	keys,
	resolveSupabasePublicKey,
	resolveSupabaseServerKey,
} from "../../keys";
import type {
	Database,
	Json,
	RecordWebhookEventInput,
	Row,
	TablesInsert,
	TablesUpdate,
} from "../../types";
import {
	listWorkspaceSecretBindings,
	readWorkspaceSecret,
	storeWorkspaceSecret,
	updateWorkspaceSecretValidation,
} from "../vault-store";

import { addHours, countRows, expectData, extractPayloadRecord, mapOutboxRow, mapSubscriberStatus, nowIso, resolveEffectiveProviderApiVersion, toJson } from "./shared";
import { ensureDefaultChannel, resolveWorkspaceContext } from "./workspaces";
import { fetchContactsByIds, normalizePhoneNumber } from "./contacts";
import { fetchTemplatesForWorkspace } from "./templates";

// ─── MESSAGES domain ───

export const mapMessageDirection = (
	direction: Row<"messages">["direction"],
): Message["direction"] => (direction === "system" ? "internal" : direction);


export const mapConversationStatus = (
	row: Row<"conversations">,
): Conversation["status"] => {
	if (row.status === "resolved" || row.status === "archived") {
		return "resolved";
	}

	if (row.service_window_state === "template_only") {
		return "needs_template";
	}

	if (row.status === "waiting") {
		return "pending";
	}

	return "open";
};


export const resolveServiceWindowClosesAt = (row: Row<"conversations">): string => {
	if (row.service_window_closes_at) {
		return row.service_window_closes_at;
	}

	return new Date(
		Date.parse(row.last_message_at) + 24 * 60 * 60 * 1000,
	).toISOString();
};


export const mapMessageRow = (row: Row<"messages">): Message => {
	const payload = extractPayloadRecord(row.payload);
	const sendMode =
		row.send_mode === "freeform" ||
		row.send_mode === "template" ||
		row.send_mode === "interactive" ||
		row.send_mode === "media"
			? row.send_mode
			: undefined;

	return {
		id: row.id,
		direction: mapMessageDirection(row.direction),
		deliveryStatus: row.status,
		sendMode,
		authorLabel: row.author_label,
		body: row.body,
		createdAt: row.created_at,
		providerMessageId: row.provider_message_id ?? undefined,
		templateName: row.template_name ?? undefined,
		meta: {
			errorCode: row.error_code ?? undefined,
			interactiveReplyId:
				typeof payload?.interactiveReplyId === "string"
					? payload.interactiveReplyId
					: undefined,
			mediaType:
				typeof payload?.mediaType === "string" ? payload.mediaType : undefined,
		},
	};
};


export const createConversationTag = (
	conversationId: string,
	label: string,
	index: number,
): Tag => ({
	id: `${conversationId}:${index}:${label}`,
	label,
	tone: "neutral",
});


export const buildQuickActions = (
	conversation: Row<"conversations">,
	templates: readonly Template[],
): Conversation["quickActions"] => {
	if (conversation.service_window_state === "template_only") {
		const template = templates[0];
		return template
			? [
					{
						id: `template:${template.id}`,
						label: "Send template",
						description: `Use ${template.name}`,
						tone: "neutral",
						templateId: template.id,
					},
				]
			: [];
	}

	return [
		{
			id: "reply:freeform",
			label: "Reply",
			description: "Send a freeform reply",
			tone: "neutral",
		},
	];
};


export const listConversationsFromSupabase = async (
	admin: SupabaseClient<Database>,
	limit = 50,
	offset = 0,
	workspaceId: string,
): Promise<Conversation[]> => {
	const safeLimit = Math.min(limit, 200);
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{
			workspaceId,
		},
	);
	const conversationResult = await admin
		.from("conversations")
		.select("*")
		.eq("workspace_id", resolvedWorkspaceId)
		.order("last_message_at", { ascending: false })
		.range(offset, offset + safeLimit - 1);
	const conversationRows = expectData(
		conversationResult.data,
		conversationResult.error,
		"list conversations",
	);

	const contactsById = await fetchContactsByIds(
		admin,
		conversationRows.map((conversation) => conversation.contact_id),
	);
	const templates = await fetchTemplatesForWorkspace(
		admin,
		resolvedWorkspaceId,
	);

	const conversationIds = conversationRows.map(
		(conversation) => conversation.id,
	);
	const messageResult =
		conversationIds.length > 0
			? await admin
					.from("messages")
					.select("*")
					.in("conversation_id", conversationIds)
					.order("created_at", { ascending: true })
			: { data: [], error: null };
	const messageRows = expectData(
		messageResult.data,
		messageResult.error,
		"list messages for conversations",
	);
	const messagesByConversation = new Map<string, Message[]>();

	for (const message of messageRows) {
		messagesByConversation.set(message.conversation_id, [
			...(messagesByConversation.get(message.conversation_id) ?? []),
			mapMessageRow(message),
		]);
	}

	// Fetch workspace member info for assignees
	const assigneeUserIds = [
		...new Set(
			conversationRows
				.map((c) => c.assignee_user_id)
				.filter((id): id is string => typeof id === "string"),
		),
	];
	const assigneeMap = new Map<string, { userId: string; role: string }>();
	if (assigneeUserIds.length > 0) {
		const memberResult = await admin
			.from("workspace_members")
			.select("user_id, role")
			.eq("workspace_id", resolvedWorkspaceId)
			.in("user_id", assigneeUserIds);
		if (!memberResult.error && memberResult.data) {
			for (const member of memberResult.data) {
				assigneeMap.set(member.user_id, {
					userId: member.user_id,
					role: member.role,
				});
			}
		}
	}

	return conversationRows.map((conversation) => {
		const contact = contactsById.get(conversation.contact_id);
		if (!contact) {
			throw new Error(
				`conversation ${conversation.id} references missing contact ${conversation.contact_id}`,
			);
		}

		const tags = conversation.tags.map((label: string, index: number) =>
			createConversationTag(conversation.id, label, index),
		);

		const assigneeMember = conversation.assignee_user_id
			? assigneeMap.get(conversation.assignee_user_id)
			: undefined;
		const assignee = assigneeMember
			? ({
					id: assigneeMember.userId,
					name: assigneeMember.userId,
					email: assigneeMember.userId,
					role: (assigneeMember.role as Operator["role"]) ?? "agent",
				} satisfies Operator)
			: undefined;

		return {
			id: conversation.id,
			contact,
			subject: conversation.subject,
			assignmentStatus: conversation.assignee_user_id
				? "assigned"
				: "unassigned",
			status: mapConversationStatus(conversation),
			assignee,
			queue: conversation.queue,
			unreadCount: conversation.unread_count,
			lastMessageAt: conversation.last_message_at,
			serviceWindowClosesAt: resolveServiceWindowClosesAt(conversation),
			serviceWindowState: conversation.service_window_state,
			draftError: undefined,
			tags,
			notes: [],
			quickActions: buildQuickActions(conversation, templates),
			messages: messagesByConversation.get(conversation.id) ?? [],
		};
	});
};


export const getConversationByIdFromSupabase = async (
	admin: SupabaseClient<Database>,
	conversationId: string,
	workspaceId: string,
): Promise<Conversation | null> => {
	// Direct single-row lookup - avoids the full-table scan that
	// listConversationsFromSupabase performs, which fetches every conversation
	// in the workspace just to find one by id.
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
			`get conversation by id: ${conversationResult.error.message}`,
		);
	}

	const conversation = conversationResult.data;
	if (!conversation) {
		return null;
	}

	const contactsById = await fetchContactsByIds(admin, [
		conversation.contact_id,
	]);
	const templates = await fetchTemplatesForWorkspace(
		admin,
		conversation.workspace_id,
	);

	const messageResult = await admin
		.from("messages")
		.select("*")
		.eq("conversation_id", conversationId)
		.order("created_at", { ascending: true });
	const messageRows = expectData(
		messageResult.data,
		messageResult.error,
		"get messages for conversation",
	);

	const contact = contactsById.get(conversation.contact_id);
	if (!contact) {
		throw new Error(
			`conversation ${conversationId} references missing contact ${conversation.contact_id}`,
		);
	}

	const tags = conversation.tags.map((label: string, index: number) =>
		createConversationTag(conversation.id, label, index),
	);

	return {
		id: conversation.id,
		contact,
		subject: conversation.subject,
		assignmentStatus: conversation.assignee_user_id ? "assigned" : "unassigned",
		status: mapConversationStatus(conversation),
		assignee: undefined,
		queue: conversation.queue,
		unreadCount: conversation.unread_count,
		lastMessageAt: conversation.last_message_at,
		serviceWindowClosesAt: resolveServiceWindowClosesAt(conversation),
		serviceWindowState: conversation.service_window_state,
		draftError: undefined,
		tags,
		notes: [],
		quickActions: buildQuickActions(conversation, templates),
		messages: messageRows.map(mapMessageRow),
	};
};


export const getInboxSummaryFromSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<{
	totalConversations: number;
	openConversations: number;
	pendingConversations: number;
	templateOnlyConversations: number;
	resolvedConversations: number;
	unreadMessages: number;
	contactCount: number;
	templateCount: number;
	activeCampaignCount: number;
}> => {
	const [conversations, contactCount, templateCount, activeCampaignCount] =
		await Promise.all([
			listConversationsFromSupabase(admin, 50, 0, workspaceId),
			countRows(admin, "contacts", (query) => query),
			countRows(admin, "templates", (query) => query),
			countRows(admin, "campaigns", (query) => query.eq("status", "running")),
		]);

	return {
		totalConversations: conversations.length,
		openConversations: conversations.filter(({ status }) => status === "open")
			.length,
		pendingConversations: conversations.filter(
			({ status }) => status === "pending",
		).length,
		templateOnlyConversations: conversations.filter(
			({ serviceWindowState }) => serviceWindowState === "template_only",
		).length,
		resolvedConversations: conversations.filter(
			({ status }) => status === "resolved",
		).length,
		unreadMessages: conversations.reduce(
			(total, conversation) => total + conversation.unreadCount,
			0,
		),
		contactCount,
		templateCount,
		activeCampaignCount,
	};
};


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
		entity_id: entry.resourceId ?? null,
		resource_type: entry.resourceType,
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
): Promise<OutboxJob> => {
	await resolveWorkspaceContext(admin, { workspaceId });
	const result = await admin
		.from("outbox_jobs")
		.insert({
			workspace_id: workspaceId,
			channel_id: input.channelId ?? null,
			job_type: input.jobType,
			status: "pending",
			priority: input.priority ?? 100,
			scheduled_at: input.scheduledAt ?? nowIso(),
			attempt_count: 0,
			max_attempts: input.maxAttempts ?? 10,
			dedupe_key: input.dedupeKey ?? null,
			payload: input.payload ?? {},
			trace_id: input.traceId ?? null, // BORD-207
		})
		.select("*")
		.single();

	const row = expectData(result.data, result.error, "queue outbox job");
	await insertAuditLog(admin, {
		workspaceId,
		actorType: "system",
		action: "outbox.queued",
		entityType: "outbox_job",
		entityId: row.id,
		summary: `Queued outbox job ${row.id} (${row.job_type}).`,
		traceId: input.traceId, // BORD-207: propagate trace_id to audit log
	});

	return mapOutboxRow(row);
};


export const appendOutboundMessageInSupabase = async (
	admin: SupabaseClient<Database>,
	conversationId: string,
	input: {
		readonly body: string;
		readonly sendMode: Message["sendMode"];
		readonly templateName?: string;
		readonly mediaUrl?: string;
		readonly mediaType?: "image" | "video" | "document" | "audio";
		readonly mediaCaption?: string;
		readonly mediaFilename?: string;
		// Interactive message fields
		readonly interactiveType?: "button" | "list";
		readonly interactiveBody?: string;
		readonly interactiveButtons?: readonly {
			readonly id: string;
			readonly title: string;
		}[];
		readonly interactiveListSections?: readonly import("@repo/whatsapp").InteractiveListSection[];
		readonly interactiveListButtonLabel?: string;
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

	const contactRow = contactResult.data;
	if (contactRow) {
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
			sendMode: input.sendMode ?? "freeform",
			consentState,
		});
		if (!eligibility.eligible) {
			throw new Error(`send_eligibility_failed: ${eligibility.reason}`);
		}
	}

	// Send-time template validation: reject sends for unknown/non-approved templates
	if (input.sendMode === "template" && input.templateName) {
		const knownTemplates = await fetchTemplatesForWorkspace(
			admin,
			conversation.workspace_id,
		);
		const locale = "en_US"; // default locale when not explicitly provided
		const validation = validateTemplateSend(
			{ templateName: input.templateName, locale },
			knownTemplates.map((t) => ({
				name: t.name,
				locale: t.locale,
				status: t.status,
			})),
		);
		if (!validation.valid) {
			throw new Error(`template_validation_failed: ${validation.reason}`);
		}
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
			status: "queued",
			send_mode: input.sendMode ?? "freeform",
			author_label: "Operator",
			body: input.body,
			template_name: input.templateName ?? null,
			payload: {
				body: input.body,
				sendMode: input.sendMode,
				templateName: input.templateName,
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
						}
					: {}),
			} as unknown as Json,
		})
		.select("*")
		.single();

	const message = expectData(
		insertResult.data,
		insertResult.error,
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

	await queueOutboxJobInSupabase(
		admin,
		{
			jobType: "message.dispatch",
			channelId: conversation.channel_id,
			priority: input.sendMode === "template" ? 40 : 80,
			dedupeKey: `${conversationId}:${message.id}`,
			payload: {
				body: input.body,
				conversationId,
				messageId: message.id,
				sendMode: input.sendMode,
				templateName: input.templateName,
			},
		},
		conversation.workspace_id,
	);
	await insertAuditLog(admin, {
		workspaceId: conversation.workspace_id,
		actorType: "operator",
		action: "message.queued",
		entityType: "message",
		entityId: message.id,
		summary:
			input.sendMode === "template"
				? `Queued template send in conversation ${conversationId}.`
				: `Queued freeform reply in conversation ${conversationId}.`,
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


export const resolveServiceWindowState = (
	conversationExpiration?: string,
): Row<"conversations">["service_window_state"] => {
	if (!conversationExpiration) {
		return "open";
	}

	return Date.parse(conversationExpiration) > Date.now()
		? "open"
		: "template_only";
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

	const env = keys();
	const result = await admin
		.from("channels")
		.upsert(
			{
				workspace_id: workspaceId,
				waba_id: input.wabaId ?? env.DEFAULT_CHANNEL_WABA_ID,
				phone_number_id: input.phoneNumberId,
				phone_number_e164: normalizePhoneNumber(
					input.displayPhoneNumber ??
						env.DEFAULT_CHANNEL_PHONE_E164 ??
						"+10000000000",
				),
				display_name:
					input.displayPhoneNumber ?? env.DEFAULT_CHANNEL_DISPLAY_NAME,
				is_active: true,
			},
			{ onConflict: "workspace_id,phone_number_id" },
		)
		.select("id")
		.single();

	return expectData(result.data, result.error, "ensure signal channel").id;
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
			})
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
	},
) => {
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
		return existingResult.data;
	}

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
				messageType: input.type,
				webhookTimestamp: input.timestamp,
			},
			created_at: input.timestamp,
		})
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
) => {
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
	const updateResult = await admin
		.from("messages")
		.update({
			status: nextStatus,
			error_code: input.errorCode ?? message.error_code,
			payload: {
				...(extractPayloadRecord(message.payload) ?? {}),
				lastProviderStatus: input.status,
				lastProviderTimestamp: input.timestamp,
			},
		})
		.eq("id", message.id)
		.select("*")
		.single();

	const updatedMessage = expectData(
		updateResult.data,
		updateResult.error,
		"update message status",
	);

	if (input.conversationExpiration) {
		const conversationUpdate = await admin
			.from("conversations")
			.update({
				service_window_state: resolveServiceWindowState(
					input.conversationExpiration,
				),
				service_window_closes_at: new Date(
					Number(input.conversationExpiration) * 1000,
				).toISOString(),
			})
			.eq("id", updatedMessage.conversation_id);

		if (conversationUpdate.error) {
			throw new Error(
				`update conversation service window: ${conversationUpdate.error.message}`,
			);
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

	return true;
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
			.select("id, workspace_id")
			.maybeSingle();

		if (updateResult.error) {
			throw new Error(
				`mark message dispatch failure for ${messageId}: ${updateResult.error.message}`,
			);
		}

		if (updateResult.data) {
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
	if (message.send_mode === "template") {
		if (!message.template_name) {
			throw new Error("template_name_required");
		}

		const templateResult = await admin
			.from("templates")
			.select("*")
			.eq("workspace_id", job.workspace_id)
			.eq("name", message.template_name)
			.order("updated_at", { ascending: false })
			.limit(1)
			.maybeSingle();

		template = expectData(
			templateResult.data,
			templateResult.error,
			`load template for dispatch ${message.template_name}`,
		);
	}

	return {
		message,
		conversation,
		contact,
		channel,
		template,
	};
};


export const dispatchMessageViaMetaInSupabase = async (
	admin: SupabaseClient<Database>,
	job: Row<"outbox_jobs">,
) => {
	const env = keys();
	// Use job.workspace_id for multi-tenant isolation — never use env-var workspace (BORD-152)
	if (!job.workspace_id) {
		await failMessageDispatchInSupabase(admin, job, "missing_workspace_id");
		return;
	}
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
	const accessToken = await readWorkspaceSecret({
		workspaceId: workspace.id,
		kind: "meta-access-token",
		fallbackValue: env.WHATSAPP_META_ACCESS_TOKEN,
	});
	if (!accessToken) {
		await failMessageDispatchInSupabase(admin, job, "meta_credentials_missing");
		throw new Error("Meta access token is not configured");
	}

	const { message, conversation, contact, channel, template } =
		await loadMessageDispatchContext(admin, job);

	if (!channel.is_active) {
		await failMessageDispatchInSupabase(admin, job, "channel_inactive");
		throw new Error(`channel ${channel.id} is inactive`);
	}

	if (contact.subscriber_status === "unsubscribed") {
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
	const messagePayload =
		typeof message.payload === "object" &&
		message.payload !== null &&
		!Array.isArray(message.payload)
			? (message.payload as Record<string, unknown>)
			: {};

	const resolvedSendMode =
		message.send_mode === "template"
			? ("template" as const)
			: message.send_mode === "media"
				? ("media" as const)
				: message.send_mode === "interactive"
					? ("interactive" as const)
					: ("freeform" as const);

	const payload = buildMetaSendPayload({
		to: recipient,
		body: message.body,
		sendMode: resolvedSendMode,
		templateName:
			template?.meta_template_id ??
			template?.name ??
			message.template_name ??
			undefined,
		templateLanguage: template?.locale,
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
							? (messagePayload.interactiveType as "button" | "list")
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
				}
			: {}),
	});
	const apiVersion = resolveEffectiveProviderApiVersion(env);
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

	return {
		message: updatedMessage,
		providerMessageId: providerMessage.id,
		providerStatus: acceptedStatus,
	};
};

