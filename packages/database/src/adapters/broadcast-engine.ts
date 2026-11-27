import { randomUUID } from "node:crypto";
import {
	META_API_VERSION_DEFAULT,
	resolveMarketingSendRoute,
	sendMarketingMessage,
} from "@repo/whatsapp";
import type { SupabaseClient } from "@supabase/supabase-js";
import { keys } from "../../keys";
import type { Database, TablesInsert } from "../../types";
import { resolveChannelAccessToken } from "./provider-accounts";
import { nowIso } from "./shared";
import { resolveWorkspaceContext } from "./workspaces";

/** The channel columns a broadcast send needs (MM columns lag generated types). */
const BROADCAST_CHANNEL_SELECT =
	"id, workspace_id, phone_number_id, waba_id, provider_account_id, display_name, is_active, mm_api_enabled, marketing_send_mode, mm_api_message_activity_sharing";

type BroadcastChannelRow = {
	readonly id: string;
	readonly workspace_id: string;
	readonly phone_number_id: string | null;
	readonly waba_id: string | null;
	readonly provider_account_id: string | null;
	readonly display_name: string | null;
	readonly is_active: boolean;
	readonly mm_api_enabled: boolean | null;
	readonly marketing_send_mode: string | null;
	readonly mm_api_message_activity_sharing: boolean | null;
};

const E164_PHONE_PATTERN = /^\+[1-9]\d{1,14}$/;

const isE164PhoneNumber = (value: string | null | undefined): value is string =>
	typeof value === "string" && E164_PHONE_PATTERN.test(value);

// ─── BROADCAST ENGINE domain (BORD-85) ───

/** Segment filter for selecting contacts for a broadcast. */
export interface SegmentFilter {
	readonly tags?: readonly string[];
	readonly subscriberStatus?: "subscribed" | "pending" | "unsubscribed";
}

/** Result of creating a broadcast job. */
export interface BroadcastJobResult {
	readonly contactCount: number;
	readonly jobId: string;
}

/** Result of processing one outbox batch. */
export interface OutboxBatchResult {
	readonly processed: number;
	readonly sent: number;
	readonly failed: number;
}

/**
 * createBroadcastJob — populates the broadcast_outbox with entries for every
 * contact matching the segment filter and sets the campaign to 'running'.
 */
export const createBroadcastJob = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly campaignId: string;
		readonly templateName: string;
		readonly segmentFilter?: SegmentFilter;
	},
): Promise<BroadcastJobResult> => {
	const {
		workspaceId,
		campaignId,
		templateName: _templateName,
		segmentFilter,
	} = input;

	// Validate workspace
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{ workspaceId },
	);

	// Validate campaign exists and belongs to workspace
	const { data: campaign, error: campaignError } = await admin
		.from("campaigns")
		.select("id, workspace_id, status")
		.eq("id", campaignId)
		.eq("workspace_id", resolvedWorkspaceId)
		.maybeSingle();

	if (campaignError) {
		throw new Error(
			`createBroadcastJob: load campaign: ${campaignError.message}`,
		);
	}
	if (!campaign) {
		throw new Error(
			`createBroadcastJob: campaign ${campaignId} not found in workspace ${workspaceId}`,
		);
	}

	// Build contact query with optional segment filter
	let contactQuery = admin
		.from("contacts")
		.select("id, phone_e164, wa_id")
		.eq("workspace_id", resolvedWorkspaceId);

	// Filter by subscriber status if specified
	if (segmentFilter?.subscriberStatus) {
		// biome-ignore lint/suspicious/noExplicitAny: subscriber_status filter
		contactQuery = (contactQuery as any).eq(
			"subscriber_status",
			segmentFilter.subscriberStatus,
		);
	}

	// Filter by tags if specified — resolve contacts that have ALL specified tags
	let contactRows: Array<{
		id: string;
		phone_e164: string | null;
		wa_id: string | null;
	}>;
	const contactResult = await contactQuery;

	if (contactResult.error) {
		throw new Error(
			`createBroadcastJob: load contacts: ${contactResult.error.message}`,
		);
	}
	contactRows = contactResult.data ?? [];

	// If tags filter is specified, intersect with contacts that have those tags
	if (segmentFilter?.tags && segmentFilter.tags.length > 0) {
		// Get tag IDs for the specified tag labels
		const tagsResult = await admin
			.from("tags")
			.select("id, label")
			.eq("workspace_id", resolvedWorkspaceId)
			.in("label", segmentFilter.tags as string[]);

		if (tagsResult.error) {
			throw new Error(
				`createBroadcastJob: load tags: ${tagsResult.error.message}`,
			);
		}

		const tagIds = (tagsResult.data ?? []).map((t) => t.id);
		if (tagIds.length === 0) {
			// No matching tags — no contacts to send to
			contactRows = [];
		} else {
			// Find contacts linked to these tags
			const linksResult = await admin
				.from("contact_tag_links")
				.select("contact_id, tag_id")
				.in("tag_id", tagIds);

			if (linksResult.error) {
				throw new Error(
					`createBroadcastJob: load tag links: ${linksResult.error.message}`,
				);
			}

			// A contact must have ALL specified tags (intersection)
			const tagCountByContact = new Map<string, number>();
			for (const link of linksResult.data ?? []) {
				tagCountByContact.set(
					link.contact_id,
					(tagCountByContact.get(link.contact_id) ?? 0) + 1,
				);
			}

			const requiredTagCount = tagIds.length;
			const qualifyingContactIds = new Set(
				Array.from(tagCountByContact.entries())
					.filter(([, count]) => count >= requiredTagCount)
					.map(([id]) => id),
			);

			contactRows = contactRows.filter((c) => qualifyingContactIds.has(c.id));
		}
	}

	// Filter out contacts without a canonical E.164 phone number before inserting
	// into broadcast_outbox, whose DB constraint now enforces E.164 shape.
	// wa_id can be provider-specific and must not be used as the outbound phone
	// number unless it is already canonical E.164.
	const eligibleContacts = contactRows
		.map((contact) => ({
			contact,
			phoneNumber: isE164PhoneNumber(contact.phone_e164)
				? contact.phone_e164
				: isE164PhoneNumber(contact.wa_id)
					? contact.wa_id
					: null,
		}))
		.filter(
			(
				entry,
			): entry is {
				readonly contact: (typeof contactRows)[number];
				readonly phoneNumber: string;
			} => entry.phoneNumber !== null,
		);

	if (eligibleContacts.length === 0) {
		// Still mark campaign as running even with 0 contacts
		await admin
			.from("campaigns")
			.update({ status: "running" })
			.eq("id", campaignId)
			.eq("workspace_id", resolvedWorkspaceId);

		return { contactCount: 0, jobId: randomUUID() };
	}

	// Create outbox entries for each contact
	const outboxEntries: TablesInsert<"broadcast_outbox">[] =
		eligibleContacts.map(({ contact, phoneNumber }) => ({
			workspace_id: resolvedWorkspaceId,
			campaign_id: campaignId,
			contact_id: contact.id,
			phone_number: phoneNumber,
			status: "pending",
		}));

	// Insert in batches of 500 to avoid payload size limits
	const BATCH_INSERT_SIZE = 500;
	for (let i = 0; i < outboxEntries.length; i += BATCH_INSERT_SIZE) {
		const batch = outboxEntries.slice(i, i + BATCH_INSERT_SIZE);
		const insertResult = await admin
			.from("broadcast_outbox")
			// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
			.insert(batch as any);

		if (insertResult.error) {
			throw new Error(
				`createBroadcastJob: insert outbox batch: ${insertResult.error.message}`,
			);
		}
	}

	// Update campaign status to 'running'
	const updateResult = await admin
		.from("campaigns")
		.update({ status: "running" })
		.eq("id", campaignId)
		.eq("workspace_id", resolvedWorkspaceId);

	if (updateResult.error) {
		throw new Error(
			`createBroadcastJob: update campaign status: ${updateResult.error.message}`,
		);
	}

	return { contactCount: eligibleContacts.length, jobId: randomUUID() };
};

/**
 * processOutboxBatch — fetches the next batch of pending broadcast_outbox
 * entries, sends template messages via the Meta Cloud API, and updates
 * statuses and campaign counters.
 *
 * Rate limiting: 10 messages per second (100ms delay between sends).
 */
export const processOutboxBatch = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	batchSize = 50,
): Promise<OutboxBatchResult> => {
	const env = keys();

	// Resolve workspace and channel for Meta API credentials
	const { workspaceId: resolvedWorkspaceId, channelId } =
		await resolveWorkspaceContext(admin, { workspaceId });

	// Read the channel: phone_number_id, its WABA (for the per-WABA token) and
	// the MM API settings (BORD-352/369). The MM columns lag generated types.
	// biome-ignore lint/suspicious/noExplicitAny: MM API channel columns not yet in generated types
	const channelResult = await (admin as any)
		.from("channels")
		.select(BROADCAST_CHANNEL_SELECT)
		.eq("id", channelId)
		.eq("workspace_id", resolvedWorkspaceId)
		.maybeSingle();

	if (channelResult.error) {
		throw new Error(
			`processOutboxBatch: load channel: ${channelResult.error.message}`,
		);
	}

	const channel = (channelResult.data ?? null) as BroadcastChannelRow | null;
	const phoneNumberId = channel?.phone_number_id;
	if (!phoneNumberId) {
		throw new Error(
			"processOutboxBatch: no phone_number_id configured on channel",
		);
	}

	// The token of this channel's WABA (per-provider-account slot), then the
	// workspace default, then env — the same resolver as message.dispatch.
	const accessToken = await resolveChannelAccessToken(admin, {
		workspaceId: resolvedWorkspaceId,
		channel,
	});

	if (!accessToken) {
		throw new Error("processOutboxBatch: no Meta access token configured");
	}

	// Resolve API version via imported constant (BORD-352 DRY fix).
	// META_API_VERSION_DEFAULT = "v25.0" — canonical in @repo/whatsapp.
	const apiVersion =
		env.WHATSAPP_META_API_VERSION?.trim() ||
		env.WHATSAPP_PROVIDER_API_VERSION?.trim() ||
		META_API_VERSION_DEFAULT;

	// Fetch next batch of pending outbox entries
	const { data: entries, error: fetchError } = await admin
		.from("broadcast_outbox")
		.select("*")
		.eq("workspace_id", resolvedWorkspaceId)
		.eq("status", "pending")
		.order("created_at", { ascending: true })
		.limit(batchSize);

	if (fetchError) {
		throw new Error(
			`processOutboxBatch: fetch pending entries: ${fetchError.message}`,
		);
	}

	if (!entries || entries.length === 0) {
		return { processed: 0, sent: 0, failed: 0 };
	}

	// Group entries by campaign_id for counter updates later
	const campaignIds = [...new Set(entries.map((e) => e.campaign_id))];

	// Load template names for each campaign
	const campaignTemplateMap = new Map<string, string>();
	// BORD-352: also track template category to route MARKETING to MM API
	const campaignTemplateCategoryMap = new Map<string, string>();
	// The template's own language (templates.locale), sent as language.code.
	const campaignTemplateLocaleMap = new Map<string, string>();
	// BORD-362: track per-campaign MM send TTL (seconds); undefined = no TTL
	const campaignMmSendTtlMap = new Map<string, number | undefined>();
	if (campaignIds.length > 0) {
		const campaignsResult = await admin
			.from("campaigns")
			.select("id, template_id")
			.in("id", campaignIds);

		if (campaignsResult.error) {
			throw new Error(
				`processOutboxBatch: load campaigns: ${campaignsResult.error.message}`,
			);
		}

		const templateIds = [
			...new Set(
				(campaignsResult.data ?? [])
					.map((c) => c.template_id)
					.filter((id): id is string => typeof id === "string"),
			),
		];

		const templateMap = new Map<string, string>();
		// BORD-352: track template categories for MM API routing
		const templateCategoryMap = new Map<string, string>();
		const templateLocaleMap = new Map<string, string>();
		if (templateIds.length > 0) {
			const templatesResult = await admin
				.from("templates")
				.select("id, name, category, locale")
				.in("id", templateIds);

			if (templatesResult.error) {
				throw new Error(
					`processOutboxBatch: load templates: ${templatesResult.error.message}`,
				);
			}

			for (const tmpl of templatesResult.data ?? []) {
				templateMap.set(tmpl.id, tmpl.name);
				if (tmpl.category) {
					templateCategoryMap.set(tmpl.id, tmpl.category);
				}
				if (tmpl.locale) {
					templateLocaleMap.set(tmpl.id, tmpl.locale);
				}
			}
		}

		for (const campaign of campaignsResult.data ?? []) {
			campaignTemplateMap.set(
				campaign.id,
				campaign.template_id
					? (templateMap.get(campaign.template_id) ?? "")
					: "",
			);
			campaignTemplateCategoryMap.set(
				campaign.id,
				campaign.template_id
					? (templateCategoryMap.get(campaign.template_id) ?? "")
					: "",
			);
			const templateLocale = campaign.template_id
				? templateLocaleMap.get(campaign.template_id)
				: undefined;
			if (templateLocale) {
				campaignTemplateLocaleMap.set(campaign.id, templateLocale);
			}
			// BORD-362: mm_send_ttl is not yet in generated types — cast through any
			// biome-ignore lint/suspicious/noExplicitAny: mm_send_ttl pending generated-types refresh (BORD-362)
			const mmSendTtlRaw = (campaign as any).mm_send_ttl;
			campaignMmSendTtlMap.set(
				campaign.id,
				typeof mmSendTtlRaw === "number" ? mmSendTtlRaw : undefined,
			);
		}
	}

	const endpoint = `https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`;
	const timestamp = nowIso();

	let sent = 0;
	let failed = 0;
	const RATE_LIMIT_DELAY_MS = 100; // 10 messages per second

	for (const entry of entries) {
		const templateName = campaignTemplateMap.get(entry.campaign_id);

		if (!templateName) {
			// No template — mark as failed
			await admin
				.from("broadcast_outbox")
				.update({
					status: "failed",
					error_message: "no template found for campaign",
				})
				.eq("id", entry.id);
			failed++;
			continue;
		}

		const languageCode = campaignTemplateLocaleMap.get(entry.campaign_id);
		if (!languageCode) {
			// templates.locale is NOT NULL: never guess a language for a template.
			await admin
				.from("broadcast_outbox")
				.update({
					status: "failed",
					error_message: "no template language found for campaign",
				})
				.eq("id", entry.id);
			failed++;
			continue;
		}

		// BORD-352: MARKETING templates go to the MM API per marketing_send_mode
		// and mm_api_enabled (the same routing table as message.dispatch).
		const sendRoute = resolveMarketingSendRoute({
			marketingSendMode: channel?.marketing_send_mode,
			templateCategory: campaignTemplateCategoryMap.get(entry.campaign_id),
			mmApiEnabled: channel?.mm_api_enabled,
		});

		if (sendRoute.api === "refused") {
			// mm_api_strict without MM API on the channel: never fall back to
			// Cloud API, and never retried (the entry leaves 'pending').
			await admin
				.from("broadcast_outbox")
				.update({ status: "failed", error_message: sendRoute.reason })
				.eq("id", entry.id);
			failed++;
			continue;
		}

		try {
			if (sendRoute.api === "mm_api") {
				// Send via Meta Marketing Messages API endpoint
				await sendMarketingMessage({
					phoneNumberId,
					to: entry.phone_number,
					templateName,
					languageCode,
					token: accessToken,
					messageActivitySharing:
						channel?.mm_api_message_activity_sharing ?? true,
					// BORD-362: TTL from campaign settings or message payload; undefined = no TTL (message does not expire)
					ttl: campaignMmSendTtlMap.get(entry.campaign_id),
					productPolicy: sendRoute.productPolicy,
				});
				await admin
					.from("broadcast_outbox")
					.update({
						status: "sent",
						sent_at: timestamp,
					})
					.eq("id", entry.id);
				sent++;
			} else {
				const payload = {
					messaging_product: "whatsapp",
					to: entry.phone_number,
					type: "template",
					template: {
						name: templateName,
						language: { code: languageCode },
					},
				};
				const response = await fetch(endpoint, {
					method: "POST",
					headers: {
						Authorization: `Bearer ${accessToken}`,
						"Content-Type": "application/json",
					},
					body: JSON.stringify(payload),
				});

				if (!response.ok) {
					const rawResponse = (await response
						.json()
						.catch(() => null)) as unknown;
					const errorRecord =
						typeof rawResponse === "object" &&
						rawResponse !== null &&
						!Array.isArray(rawResponse)
							? (rawResponse as Record<string, unknown>)
							: null;
					const nestedError =
						errorRecord &&
						typeof errorRecord.error === "object" &&
						errorRecord.error !== null
							? (errorRecord.error as Record<string, unknown>)
							: null;
					const errorMessage =
						typeof nestedError?.message === "string"
							? nestedError.message
							: response.statusText;

					await admin
						.from("broadcast_outbox")
						.update({
							status: "failed",
							error_message: errorMessage,
						})
						.eq("id", entry.id);
					failed++;
				} else {
					await admin
						.from("broadcast_outbox")
						.update({
							status: "sent",
							sent_at: timestamp,
						})
						.eq("id", entry.id);
					sent++;
				}
			}
		} catch (err) {
			const errorMessage =
				err instanceof Error ? err.message : "Unknown send error";

			await admin
				.from("broadcast_outbox")
				.update({
					status: "failed",
					error_message: errorMessage,
				})
				.eq("id", entry.id);
			failed++;
		}

		// Rate limiting: wait 100ms between sends
		if (sent + failed < entries.length) {
			await new Promise((resolve) => setTimeout(resolve, RATE_LIMIT_DELAY_MS));
		}
	}

	// Update campaign counters
	const counterUpdates = new Map<
		string,
		{ sentCount: number; failedCount: number }
	>();
	for (const entry of entries) {
		const current = counterUpdates.get(entry.campaign_id) ?? {
			sentCount: 0,
			failedCount: 0,
		};
		if (
			entry.status === "sent" ||
			(entries.find((e) => e.id === entry.id) &&
				(
					await admin
						.from("broadcast_outbox")
						.select("status")
						.eq("id", entry.id)
						.maybeSingle()
				).data?.status === "sent")
		) {
			// We just updated — use our local counters
		}
		counterUpdates.set(entry.campaign_id, current);
	}

	// Use our local sent/failed counts per campaign
	const _sentByCampaign = new Map<string, number>();
	const _failedByCampaign = new Map<string, number>();
	for (const _entry of entries) {
		// Re-read the status we just set
		// Actually, we already know the outcome from our loop — let's recount
	}
	// More efficient: just count from the entries we processed
	const freshEntries = entries; // We already updated these in the loop
	// Re-query to get accurate counts for the campaigns we touched
	for (const campaignId of campaignIds) {
		// Count sent and failed for this campaign in the current batch
		const _campaignSent = 0;
		const _campaignFailed = 0;
		for (const entry of freshEntries) {
			if (entry.campaign_id === campaignId) {
				// We already updated these in the loop; we track locally
			}
		}

		// Simpler approach: use our local counters from the loop
		// We'll aggregate by re-scanning what we already know
	}

	// Simplest approach: count sent/failed per campaign from the batch we processed
	for (const _entry of freshEntries) {
		// We know the outcome from our processing loop above.
		// But we lost the per-entry outcome. Let's re-query.
	}

	// Actually, let's just increment campaign counters based on our local sent/failed
	// We need per-campaign counts. Let's track them properly.
	const sentPerCampaign = new Map<string, number>();
	const failedPerCampaign = new Map<string, number>();

	// Re-query the batch we just processed to get accurate statuses
	const processedIds = entries.map((e) => e.id);
	if (processedIds.length > 0) {
		const { data: processedEntries, error: reFetchError } = await admin
			.from("broadcast_outbox")
			.select("campaign_id, status")
			.in("id", processedIds);

		if (reFetchError) {
			console.warn(
				`processOutboxBatch: re-fetch processed entries failed: ${reFetchError.message}`,
			);
		}

		if (processedEntries) {
			for (const pe of processedEntries) {
				if (pe.status === "sent") {
					sentPerCampaign.set(
						pe.campaign_id,
						(sentPerCampaign.get(pe.campaign_id) ?? 0) + 1,
					);
				} else if (pe.status === "failed") {
					failedPerCampaign.set(
						pe.campaign_id,
						(failedPerCampaign.get(pe.campaign_id) ?? 0) + 1,
					);
				}
			}
		}
	}

	// Update campaign counters using RPC or direct update
	for (const campaignId of campaignIds) {
		const sentCount = sentPerCampaign.get(campaignId) ?? 0;
		const failedCount = failedPerCampaign.get(campaignId) ?? 0;

		if (sentCount > 0 || failedCount > 0) {
			// Read current campaign counter values and increment
			// biome-ignore lint/suspicious/noExplicitAny: broadcast counters not in generated types
			const currentResult = await (admin as any)
				.from("campaigns")
				.select("sent_count, delivered_count, failed_count")
				.eq("id", campaignId)
				.maybeSingle();

			if (!currentResult.error && currentResult.data) {
				const current = currentResult.data as {
					sent_count: number | null;
					delivered_count: number | null;
					failed_count: number | null;
				};
				const newSent = (current.sent_count ?? 0) + sentCount;
				const newDelivered = (current.delivered_count ?? 0) + sentCount; // Template sends are considered delivered once accepted
				const newFailed = (current.failed_count ?? 0) + failedCount;

				// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
				await (admin as any)
					.from("campaigns")
					.update({
						sent_count: newSent,
						delivered_count: newDelivered,
						failed_count: newFailed,
					})
					.eq("id", campaignId);
			}
		}
	}

	// Check if any pending entries remain for the campaigns we processed
	for (const campaignId of campaignIds) {
		const { count: remainingPending, error: countError } = await admin
			.from("broadcast_outbox")
			.select("id", { count: "exact", head: true })
			.eq("workspace_id", resolvedWorkspaceId)
			.eq("campaign_id", campaignId)
			.eq("status", "pending");

		if (!countError && (remainingPending ?? 0) === 0) {
			// All entries processed — mark campaign as completed
			await admin
				.from("campaigns")
				.update({ status: "completed" })
				.eq("id", campaignId)
				.eq("workspace_id", resolvedWorkspaceId);
		}
	}

	return { processed: entries.length, sent, failed };
};
