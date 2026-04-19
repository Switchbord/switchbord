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

import { expectData, nowIso } from "./shared";
import { resolveWorkspaceContext } from "./workspaces";
import { queueOutboxJobInSupabase } from "./messages";

// ─── CAMPAIGNS domain ───

export const CAMPAIGN_DISPATCH_BATCH_SIZE = 200;


export const mapCampaignStatus = (
	status: Row<"campaigns">["status"],
): Campaign["status"] => {
	switch (status) {
		case "scheduled":
			return "scheduled";
		case "running":
			return "running";
		case "paused":
			return "paused";
		case "completed":
		case "cancelled":
		case "failed":
		case "archived":
			return "completed";
		default:
			return "draft";
	}
};


export const listCampaignsFromSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<Campaign[]> => {
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{
			workspaceId,
		},
	);
	const campaignsResult = await admin
		.from("campaigns")
		.select("*")
		.eq("workspace_id", resolvedWorkspaceId)
		.order("updated_at", { ascending: false });
	const campaignRows = expectData(
		campaignsResult.data,
		campaignsResult.error,
		"list campaigns",
	);

	const templateIds = [
		...new Set(
			campaignRows
				.map((campaign) => campaign.template_id)
				.filter((value): value is string => typeof value === "string"),
		),
	];
	const templateMap = new Map<string, string>();

	if (templateIds.length > 0) {
		const templatesResult = await admin
			.from("templates")
			.select("id, name")
			.in("id", templateIds);
		const templates = expectData(
			templatesResult.data,
			templatesResult.error,
			"fetch campaign templates",
		);
		for (const template of templates) {
			templateMap.set(template.id, template.name);
		}
	}

	const campaignIds = campaignRows.map((campaign) => campaign.id);
	const recipientsResult =
		campaignIds.length > 0
			? await admin
					.from("campaign_recipients")
					.select("campaign_id, status")
					.in("campaign_id", campaignIds)
			: { data: [], error: null };
	const recipients = expectData(
		recipientsResult.data,
		recipientsResult.error,
		"fetch campaign recipients",
	);
	const stats = new Map<
		string,
		{ sent: number; delivered: number; failed: number }
	>();

	for (const recipient of recipients) {
		const current = stats.get(recipient.campaign_id) ?? {
			sent: 0,
			delivered: 0,
			failed: 0,
		};

		if (
			recipient.status === "accepted" ||
			recipient.status === "sent" ||
			recipient.status === "delivered" ||
			recipient.status === "read"
		) {
			current.sent += 1;
		}

		if (recipient.status === "delivered" || recipient.status === "read") {
			current.delivered += 1;
		}

		if (recipient.status === "failed") {
			current.failed += 1;
		}

		stats.set(recipient.campaign_id, current);
	}

	return campaignRows.map((campaign) => {
		const counts = stats.get(campaign.id) ?? {
			sent: 0,
			delivered: 0,
			failed: 0,
		};

		return {
			id: campaign.id,
			name: campaign.name,
			audience: campaign.audience,
			status: mapCampaignStatus(campaign.status),
			sendStartAt: campaign.send_start_at ?? undefined,
			messageTemplate:
				(campaign.template_id
					? templateMap.get(campaign.template_id)
					: undefined) ?? "Unmapped template",
			sentCount: counts.sent,
			deliveredCount: counts.delivered,
			failedCount: counts.failed,
		};
	});
};


export const getCampaignByIdFromSupabase = async (
	admin: SupabaseClient<Database>,
	campaignId: string,
	workspaceId: string,
): Promise<Campaign | null> => {
	const query = admin
		.from("campaigns")
		.select("*")
		.eq("id", campaignId)
		.eq("workspace_id", workspaceId);
	const { data, error } = await query.maybeSingle();
	if (error) throw new Error(`getCampaignById: ${error.message}`);
	if (!data) return null;

	const templateName = data.template_id
		? await (async () => {
				const { data: tmpl } = await admin
					.from("templates")
					.select("name")
					.eq("id", data.template_id as string)
					.maybeSingle();
				return tmpl?.name ?? "Unmapped template";
			})()
		: "Unmapped template";

	const recipientsResult = await admin
		.from("campaign_recipients")
		.select("status")
		.eq("campaign_id", campaignId);
	const recipients = recipientsResult.data ?? [];
	let sentCount = 0;
	let deliveredCount = 0;
	let failedCount = 0;
	for (const r of recipients) {
		if (
			r.status === "accepted" ||
			r.status === "sent" ||
			r.status === "delivered" ||
			r.status === "read"
		) {
			sentCount += 1;
		}
		if (r.status === "delivered" || r.status === "read") {
			deliveredCount += 1;
		}
		if (r.status === "failed") {
			failedCount += 1;
		}
	}

	return {
		id: data.id,
		name: data.name,
		audience: data.audience,
		status: mapCampaignStatus(data.status),
		sendStartAt: data.send_start_at ?? undefined,
		messageTemplate: templateName,
		sentCount,
		deliveredCount,
		failedCount,
	};
};


export const createCampaignInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly channelId: string;
		readonly name: string;
		readonly templateId?: string | null;
		readonly audience?: string;
		readonly sendStartAt?: string | null;
		readonly metadata?: Record<string, unknown>;
	},
): Promise<Campaign> => {
	const insert: TablesInsert<"campaigns"> = {
		workspace_id: input.workspaceId,
		channel_id: input.channelId,
		name: input.name,
		template_id: input.templateId ?? null,
		audience: input.audience ?? "all",
		status: "draft",
		send_start_at: input.sendStartAt ?? null,
		metadata: (input.metadata ?? {}) as Json,
	};
	const { data, error } = await admin
		.from("campaigns")
		.insert(insert)
		.select("*")
		.single();
	if (error) throw new Error(`createCampaign: ${error.message}`);
	return {
		id: data.id,
		name: data.name,
		audience: data.audience,
		status: mapCampaignStatus(data.status),
		sendStartAt: data.send_start_at ?? undefined,
		messageTemplate: "Unmapped template",
		sentCount: 0,
		deliveredCount: 0,
		failedCount: 0,
	};
};


export const launchCampaignInSupabase = async (
	admin: SupabaseClient<Database>,
	campaignId: string,
	workspaceId: string,
): Promise<Campaign> => {
	const query = admin
		.from("campaigns")
		.update({ status: "running" })
		.eq("id", campaignId)
		.eq("workspace_id", workspaceId);
	const { data, error } = await query.select("*").single();
	if (error) throw new Error(`launchCampaign: ${error.message}`);
	return {
		id: data.id,
		name: data.name,
		audience: data.audience,
		status: mapCampaignStatus(data.status),
		sendStartAt: data.send_start_at ?? undefined,
		messageTemplate: "Unmapped template",
		sentCount: 0,
		deliveredCount: 0,
		failedCount: 0,
	};
};


export const pauseCampaignInSupabase = async (
	admin: SupabaseClient<Database>,
	campaignId: string,
	workspaceId: string,
): Promise<Campaign> => {
	const query = admin
		.from("campaigns")
		.update({ status: "paused" })
		.eq("id", campaignId)
		.eq("workspace_id", workspaceId);
	const { data, error } = await query.select("*").single();
	if (error) throw new Error(`pauseCampaign: ${error.message}`);
	return {
		id: data.id,
		name: data.name,
		audience: data.audience,
		status: mapCampaignStatus(data.status),
		sendStartAt: data.send_start_at ?? undefined,
		messageTemplate: "Unmapped template",
		sentCount: 0,
		deliveredCount: 0,
		failedCount: 0,
	};
};


// ─── BORD-88: Schedule campaign for future delivery ───

export const scheduleCampaignInSupabase = async (
	admin: SupabaseClient<Database>,
	campaignId: string,
	workspaceId: string,
	sendAt: string,
): Promise<Campaign> => {
	// Validate sendAt is a future date
	const sendDate = new Date(sendAt);
	if (Number.isNaN(sendDate.getTime())) {
		throw new Error(`scheduleCampaign: invalid sendAt date: ${sendAt}`);
	}

	// Verify campaign exists and is in a schedulable state
	const { data: existing, error: loadError } = await admin
		.from("campaigns")
		.select("id, status")
		.eq("id", campaignId)
		.eq("workspace_id", workspaceId)
		.maybeSingle();

	if (loadError) {
		throw new Error(`scheduleCampaign: load campaign: ${loadError.message}`);
	}
	if (!existing) {
		throw new Error(
			`scheduleCampaign: campaign ${campaignId} not found in workspace ${workspaceId}`,
		);
	}
	if (existing.status !== "draft" && existing.status !== "scheduled") {
		throw new Error(
			`scheduleCampaign: campaign ${campaignId} has status '${existing.status}', expected 'draft' or 'scheduled'`,
		);
	}

	const { data, error } = await admin
		.from("campaigns")
		.update({ status: "scheduled", send_start_at: sendAt })
		.eq("id", campaignId)
		.eq("workspace_id", workspaceId)
		.select("*")
		.single();

	if (error) throw new Error(`scheduleCampaign: ${error.message}`);
	return {
		id: data.id,
		name: data.name,
		audience: data.audience,
		status: mapCampaignStatus(data.status),
		sendStartAt: data.send_start_at ?? undefined,
		messageTemplate: "Unmapped template",
		sentCount: 0,
		deliveredCount: 0,
		failedCount: 0,
	};
};

export const dispatchCampaignInSupabase = async (
	admin: SupabaseClient<Database>,
	campaignId: string,
	workspaceId?: string,
): Promise<{
	readonly dispatched: number;
	readonly failed: number;
	readonly skipped: number;
	readonly total: number;
}> => {
	// 1. Load campaign
	let campaignQuery = admin.from("campaigns").select("*").eq("id", campaignId);
	if (workspaceId) {
		campaignQuery = campaignQuery.eq("workspace_id", workspaceId);
	}
	const { data: campaign, error: campaignError } =
		await campaignQuery.maybeSingle();
	if (campaignError)
		throw new Error(
			`dispatchCampaign: load campaign: ${campaignError.message}`,
		);
	if (!campaign) {
		throw new Error(
			workspaceId
				? `dispatchCampaign: campaign ${campaignId} not found in workspace ${workspaceId}`
				: `dispatchCampaign: campaign ${campaignId} not found`,
		);
	}
	if (campaign.status !== "running") {
		throw new Error(
			`dispatchCampaign: campaign ${campaignId} has status '${campaign.status}', expected 'running'`,
		);
	}

	// 2. Resolve template name if template_id is set
	let templateName: string | null = null;
	if (campaign.template_id) {
		const { data: tmpl, error: templateError } = await admin
			.from("templates")
			.select("name")
			.eq("id", campaign.template_id)
			.eq("workspace_id", campaign.workspace_id)
			.maybeSingle();
		if (templateError) {
			throw new Error(
				`dispatchCampaign: load template ${campaign.template_id}: ${templateError.message}`,
			);
		}
		templateName = tmpl?.name ?? null;
	}

	// 3. Load a bounded batch of queued recipients
	const { data: recipients, error: recipientsError } = await admin
		.from("campaign_recipients")
		.select("*")
		.eq("campaign_id", campaignId)
		.eq("workspace_id", campaign.workspace_id)
		.eq("status", "queued")
		.order("created_at", { ascending: true })
		.limit(CAMPAIGN_DISPATCH_BATCH_SIZE);
	if (recipientsError)
		throw new Error(
			`dispatchCampaign: load recipients: ${recipientsError.message}`,
		);

	const total = recipients?.length ?? 0;
	if (total === 0) {
		// No queued recipients — mark campaign as completed
		const completeResult = await admin
			.from("campaigns")
			.update({ status: "completed" })
			.eq("id", campaignId)
			.eq("workspace_id", campaign.workspace_id);
		if (completeResult.error) {
			throw new Error(
				`dispatchCampaign: mark campaign completed: ${completeResult.error.message}`,
			);
		}
		return { dispatched: 0, failed: 0, skipped: 0, total: 0 };
	}

	const timestamp = nowIso();
	let dispatched = 0;
	let failed = 0;
	let skipped = 0;

	// BORD-193: pre-fetch consent_state for all recipients so we can skip
	// opted_out contacts before enqueueing dispatch jobs.
	const contactIds = Array.from(
		new Set((recipients ?? []).map((r) => r.contact_id)),
	);
	const consentStateByContact = new Map<string, string>();
	if (contactIds.length > 0) {
		// biome-ignore lint/suspicious/noExplicitAny: consent_state column not yet in generated types
		const consentRows = await (admin as any)
			.from("contacts")
			.select("id, consent_state")
			.eq("workspace_id", campaign.workspace_id)
			.in("id", contactIds);
		if (!consentRows.error && Array.isArray(consentRows.data)) {
			for (const row of consentRows.data as Array<{
				id: string;
				consent_state: string | null;
			}>) {
				if (row.consent_state) {
					consentStateByContact.set(row.id, row.consent_state);
				}
			}
		}
	}

	// 4. Process each recipient
	for (const recipient of recipients ?? []) {
		// BORD-193: skip opted_out recipients before doing any work.
		if (consentStateByContact.get(recipient.contact_id) === "opted_out") {
			const skippedUpdate = await admin
				.from("campaign_recipients")
				.update({
					status: "failed",
					error_code: "skipped_opt_out",
					error_message: "contact has opted out via consent ledger",
					attempt_count: recipient.attempt_count + 1,
					last_attempt_at: timestamp,
				})
				.eq("id", recipient.id)
				.eq("campaign_id", campaignId)
				.eq("workspace_id", campaign.workspace_id);
			if (skippedUpdate.error) {
				throw new Error(
					`dispatchCampaign: mark opted-out recipient ${recipient.id} failed: ${skippedUpdate.error.message}`,
				);
			}
			skipped++;
			continue;
		}
		try {
			// Find or create conversation for this contact
			const existingConv = await admin
				.from("conversations")
				.select("*")
				.eq("workspace_id", campaign.workspace_id)
				.eq("channel_id", campaign.channel_id)
				.eq("contact_id", recipient.contact_id)
				.order("last_message_at", { ascending: false })
				.limit(1)
				.maybeSingle();
			if (existingConv.error) {
				throw new Error(
					`load conversation for contact ${recipient.contact_id}: ${existingConv.error.message}`,
				);
			}

			let conversationId: string;

			if (existingConv.data) {
				conversationId = existingConv.data.id;
				// Update conversation timestamp
				const updateConversationResult = await admin
					.from("conversations")
					.update({ last_message_at: timestamp })
					.eq("id", conversationId)
					.eq("workspace_id", campaign.workspace_id);
				if (updateConversationResult.error) {
					throw new Error(
						`update conversation ${conversationId}: ${updateConversationResult.error.message}`,
					);
				}
			} else {
				// Create new conversation
				const { data: newConv, error: convError } = await admin
					.from("conversations")
					.insert({
						workspace_id: campaign.workspace_id,
						channel_id: campaign.channel_id,
						contact_id: recipient.contact_id,
						subject: "",
						queue: "general",
						status: "open",
						last_message_at: timestamp,
					})
					.select("*")
					.single();
				if (convError) {
					throw new Error(
						`create conversation for contact ${recipient.contact_id}: ${convError.message}`,
					);
				}
				conversationId = newConv.id;
			}

			// Insert message record
			const clientMessageId = randomUUID();
			const { data: message, error: msgError } = await admin
				.from("messages")
				.insert({
					workspace_id: campaign.workspace_id,
					conversation_id: conversationId,
					channel_id: campaign.channel_id,
					contact_id: recipient.contact_id,
					client_message_id: clientMessageId,
					direction: "outbound",
					status: "queued",
					send_mode: "template",
					author_label: "Campaign",
					body: "",
					template_name: templateName,
					payload: {
						sendMode: "template",
						templateName,
						campaignId,
					} as unknown as Json,
				})
				.select("*")
				.single();
			if (msgError) {
				throw new Error(
					`insert message for contact ${recipient.contact_id}: ${msgError.message}`,
				);
			}

			// Queue message.dispatch outbox job
			await queueOutboxJobInSupabase(
				admin,
				{
					jobType: "message.dispatch",
					priority: 40, // template priority
					dedupeKey: `${conversationId}:${message.id}`,
					payload: {
						body: "",
						conversationId,
						messageId: message.id,
						sendMode: "template",
						templateName,
						campaignId,
					} as unknown as Json,
				},
				campaign.workspace_id,
			);

			// Update contact outbound timestamp
			const contactUpdateResult = await admin
				.from("contacts")
				.update({ last_outbound_at: timestamp })
				.eq("id", recipient.contact_id)
				.eq("workspace_id", campaign.workspace_id);
			if (contactUpdateResult.error) {
				throw new Error(
					`update contact ${recipient.contact_id}: ${contactUpdateResult.error.message}`,
				);
			}

			// Mark recipient as accepted
			const acceptedUpdate = await admin
				.from("campaign_recipients")
				.update({
					status: "accepted",
					message_id: message.id,
					attempt_count: recipient.attempt_count + 1,
					last_attempt_at: timestamp,
				})
				.eq("id", recipient.id)
				.eq("campaign_id", campaignId)
				.eq("workspace_id", campaign.workspace_id);
			if (acceptedUpdate.error) {
				throw new Error(
					`mark recipient ${recipient.id} accepted: ${acceptedUpdate.error.message}`,
				);
			}

			dispatched++;
		} catch (err) {
			const errorMessage =
				err instanceof Error ? err.message : "Unknown dispatch error";
			console.error(
				`[dispatchCampaign] failed for recipient ${recipient.id}: ${errorMessage}`,
			);

			// Mark recipient as failed
			const failedUpdate = await admin
				.from("campaign_recipients")
				.update({
					status: "failed",
					error_message: errorMessage,
					attempt_count: recipient.attempt_count + 1,
					last_attempt_at: timestamp,
					failed_at: timestamp,
				})
				.eq("id", recipient.id)
				.eq("campaign_id", campaignId)
				.eq("workspace_id", campaign.workspace_id);
			if (failedUpdate.error) {
				throw new Error(
					`dispatchCampaign: mark recipient ${recipient.id} failed: ${failedUpdate.error.message}; original error: ${errorMessage}`,
				);
			}

			failed++;
		}
	}

	// 5. Check if queued recipients remain.
	const { count: remainingQueuedCount, error: remainingQueuedError } =
		await admin
			.from("campaign_recipients")
			.select("id", { count: "exact", head: true })
			.eq("campaign_id", campaignId)
			.eq("workspace_id", campaign.workspace_id)
			.eq("status", "queued");
	if (remainingQueuedError) {
		throw new Error(
			`dispatchCampaign: count remaining queued recipients: ${remainingQueuedError.message}`,
		);
	}

	const remainingQueued = remainingQueuedCount ?? 0;
	if (remainingQueued > 0) {
		await queueOutboxJobInSupabase(
			admin,
			{
				channelId: campaign.channel_id,
				jobType: "campaign.dispatch",
				priority: 35,
				payload: {
					campaignId,
				} as unknown as Json,
			},
			campaign.workspace_id,
		);
		return { dispatched, failed, skipped, total };
	}

	const completeResult = await admin
		.from("campaigns")
		.update({ status: "completed" })
		.eq("id", campaignId)
		.eq("workspace_id", campaign.workspace_id);
	if (completeResult.error) {
		throw new Error(
			`dispatchCampaign: mark campaign completed: ${completeResult.error.message}`,
		);
	}

	return { dispatched, failed, skipped, total };
};

