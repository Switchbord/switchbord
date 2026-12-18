import { createAdminClient } from "@repo/database";
import {
	checkOptOut,
	detectConsentKeyword,
	providerConstraints,
} from "@repo/whatsapp";
import { z } from "zod";

const PAGE_SIZE = 25;
const time = z.iso.datetime({ offset: true });
const providerId = z.string().regex(/^\S+$/);
const scope = {
	workspace_id: z.uuid(),
	channel_id: z.uuid(),
	contact_id: z.uuid(),
};
const message = { ...scope, conversation_id: z.uuid(), created_at: time };
const inbound = z.object({
	...message,
	id: z.uuid(),
	provider_message_id: providerId,
	kind: z.string().nullable(),
	title: z.string().nullable(),
	deleted: z.string().nullable(),
});
const evidence = z.object({
	workspace_id: z.uuid(),
	campaign_id: z.uuid(),
	id: z.uuid(),
	contact_id: z.uuid(),
	message_id: z.uuid(),
	response_inbound_message_id: z.uuid(),
	response_button_id: z.string().min(1),
	contact: z.object({
		workspace_id: z.uuid(),
		id: z.uuid(),
		name: z.string().nullable(),
		deleted_at: z.null(),
		consent_state: z.enum(["unknown", "opted_in", "opted_out"]),
		subscriber_status: z.enum([
			"subscribed",
			"unsubscribed",
			"blocked",
			"pending",
		]),
	}),
	outbound: z.object({
		...message,
		id: z.uuid(),
		provider_message_id: providerId,
		campaign: z.uuid(),
		recipient: z.uuid(),
	}),
	reply: inbound.extend({
		replyKind: z.string().nullish(),
		quote: providerId,
		normalized: providerId.nullable(),
		deleted: z.null(),
		thread: z.object({
			...scope,
			id: z.uuid(),
			service_window_closes_at: time.nullable(),
			service_window_state: z.enum(["open", "template_only"]),
			latest: z.tuple([inbound.extend({ body: z.string() })]),
			staff: z
				.array(
					z.object({
						...message,
						provider_message_id: providerId.nullable(),
						status: z.enum([
							"draft",
							"failed",
							"queued",
							"accepted",
							"sent",
							"delivered",
							"read",
						]),
					}),
				)
				.max(1),
			drafts: z
				.array(
					z.object({
						workspace_id: z.uuid(),
						conversation_id: z.uuid(),
						proposed_at: time,
					}),
				)
				.max(1),
		}),
	}),
});

// The first routed response is an index, not proof: require the actual WhatsApp
// quote and the dispatch's reverse links too. Never infer from conversation.campaign_id.
const project = (
	raw: unknown,
	workspaceId: string,
	campaignId: string,
	channelId: string,
	now: number,
) => {
	const parsed = evidence.safeParse(raw);
	if (!parsed.success) return null;
	const row = parsed.data;
	const { contact, outbound, reply } = row;
	const { thread } = reply;
	const [latest] = thread.latest;
	const [staff] = thread.staff;
	const [draft] = thread.drafts;
	const latestAt = Date.parse(latest.created_at);
	// List selections also carry a button ID/title. Only the normalized subtype
	// distinguishes a true button for interactive messages.
	const buttonReply =
		reply.kind === "button"
			? reply.replyKind == null || reply.replyKind === "template_button"
			: reply.kind === "interactive" &&
				reply.replyKind === "interactive_button";
	if (
		row.campaign_id !== campaignId ||
		outbound.campaign !== campaignId ||
		outbound.recipient !== row.id ||
		row.message_id !== outbound.id ||
		row.response_inbound_message_id !== reply.id ||
		outbound.provider_message_id !== reply.quote ||
		(reply.normalized !== null && reply.normalized !== reply.quote) ||
		!buttonReply ||
		reply.provider_message_id === outbound.provider_message_id ||
		row.workspace_id !== workspaceId ||
		contact.workspace_id !== workspaceId ||
		contact.id !== row.contact_id ||
		thread.workspace_id !== workspaceId ||
		thread.channel_id !== channelId ||
		thread.contact_id !== contact.id ||
		[reply, outbound, latest, staff].some(
			(m) =>
				m &&
				(m.workspace_id !== workspaceId ||
					m.channel_id !== channelId ||
					m.contact_id !== contact.id ||
					m.conversation_id !== thread.id),
		) ||
		(draft &&
			(draft.workspace_id !== workspaceId ||
				draft.conversation_id !== thread.id)) ||
		Date.parse(outbound.created_at) > Date.parse(reply.created_at) ||
		Date.parse(reply.created_at) > latestAt ||
		latestAt > now
	)
		return null;

	const suppressed =
		contact.consent_state === "opted_out" ||
		!checkOptOut(contact.subscriber_status).eligible ||
		row.response_button_id === "marketing_opt_out" ||
		(latest.kind === "text" && detectConsentKeyword(latest.body) === "stop");
	const expires =
		thread.service_window_closes_at && latest.kind !== "reaction"
			? Math.min(
					Date.parse(thread.service_window_closes_at),
					latestAt + providerConstraints.serviceWindowHours * 3_600_000,
				)
			: null;
	const staffAt = staff ? Date.parse(staff.created_at) : null;
	const waiting =
		latest.kind !== "reaction" &&
		latest.deleted === null &&
		(staffAt === null || staffAt < latestAt);
	const sent =
		staffAt !== null &&
		staffAt > latestAt &&
		staffAt <= now &&
		staff?.provider_message_id &&
		["sent", "delivered", "read"].includes(staff.status);
	const preview = latest.kind === "text" ? latest.body : latest.title;
	return {
		conversationId: thread.id,
		name: contact.name?.trim().slice(0, 80) || "Unnamed contact",
		replyAt: reply.created_at,
		latestAt: latest.created_at,
		replyTitle:
			reply.id !== latest.id ? reply.title?.trim().slice(0, 80) : null,
		preview: latest.deleted === null ? preview?.trim().slice(0, 160) : null,
		staffAt: staff?.created_at,
		staffStatus: staff?.status,
		waiting,
		sent: Boolean(sent),
		pendingDraft: draft
			? Date.parse(draft.proposed_at) < latestAt
				? "stale"
				: "pending"
			: null,
		suppressed,
		consentUnknown:
			contact.consent_state !== "opted_in" ||
			contact.subscriber_status !== "subscribed",
		expires: expires === null ? null : new Date(expires).toISOString(),
		expired: expires !== null && expires <= now,
		templateOnly: thread.service_window_state === "template_only",
	};
};

const fields =
	"workspace_id,channel_id,contact_id,conversation_id,created_at,provider_message_id";
const inboundFields = `${fields},id,title:payload->>buttonTitle,kind:payload->>messageType,deleted:payload->>deletedAt`;
// Left embeds retain broken claims so they are reported rather than silently
// removed. Only project the exact JSON keys needed; no provider IDs in URLs.
const selection = `workspace_id,campaign_id,id,contact_id,message_id,response_inbound_message_id,response_button_id,
	contact:contacts!campaign_recipients_contact_id_fkey(workspace_id,id,name,deleted_at,consent_state,subscriber_status),
	outbound:messages!campaign_recipients_message_id_fkey(${fields},id,campaign:payload->>campaignId,recipient:payload->>campaignRecipientId),
	reply:messages!campaign_recipients_response_inbound_message_id_fkey(${inboundFields},replyKind:payload->>replyKind,quote:payload->context->>id,normalized:payload->>quotedProviderMessageId,
		thread:conversations!messages_conversation_id_fkey(workspace_id,channel_id,contact_id,id,service_window_closes_at,service_window_state,
			latest:messages!messages_conversation_id_fkey(${inboundFields},body),
			staff:messages!messages_conversation_id_fkey(${fields},status),
			drafts:message_drafts!message_drafts_conversation_id_fkey(workspace_id,conversation_id,proposed_at)))`;

export const loadReplyWorklist = async (
	workspaceId: string,
	campaignId: string,
	page: number,
) => {
	const db = createAdminClient();
	const { data: campaign, error } = await db
		.from("campaigns")
		.select(
			"id,workspace_id,channel_id,name,sender:channels!campaigns_channel_id_fkey!inner(id,workspace_id,provider)",
		)
		.eq("workspace_id", workspaceId)
		.eq("id", campaignId)
		.eq("sender.workspace_id", workspaceId)
		.eq("sender.provider", "meta_whatsapp_cloud")
		.maybeSingle();
	if (
		error ||
		!campaign ||
		campaign.workspace_id !== workspaceId ||
		campaign.id !== campaignId ||
		typeof campaign.name !== "string" ||
		!z.uuid().safeParse(campaign.channel_id).success ||
		campaign.sender?.workspace_id !== workspaceId ||
		campaign.sender.id !== campaign.channel_id ||
		campaign.sender.provider !== "meta_whatsapp_cloud"
	)
		return null;

	const offset = (page - 1) * PAGE_SIZE;
	const query = db
		.from("campaign_recipients")
		.select(selection)
		.eq("workspace_id", workspaceId)
		.eq("campaign_id", campaignId)
		.or(
			"responded_at.not.is.null,response_inbound_message_id.not.is.null,response_button_id.not.is.null",
		)
		.eq("contact.workspace_id", workspaceId)
		.eq("reply.thread.drafts.workspace_id", workspaceId)
		.eq("outbound.direction", "outbound")
		.eq("outbound.send_mode", "template")
		.eq("reply.direction", "inbound")
		.eq("reply.thread.latest.direction", "inbound")
		.eq("reply.thread.staff.direction", "outbound")
		.not("reply.thread.staff.created_by", "is", null)
		.neq("reply.thread.staff.send_mode", "reaction")
		.eq("reply.thread.drafts.status", "pending")
		.order("responded_at", { ascending: false, nullsFirst: false })
		.order("id")
		.range(offset, offset + PAGE_SIZE);
	for (const name of [
		"outbound",
		"reply",
		"reply.thread",
		"reply.thread.latest",
		"reply.thread.staff",
	]) {
		query
			.eq(`${name}.workspace_id`, workspaceId)
			.eq(`${name}.channel_id`, campaign.channel_id);
	}
	for (const referencedTable of [
		"reply.thread.latest",
		"reply.thread.staff",
		"reply.thread.drafts",
	]) {
		query
			.order(
				referencedTable.endsWith("drafts") ? "proposed_at" : "created_at",
				{ referencedTable, ascending: false },
			)
			.order("id", { referencedTable, ascending: false })
			.limit(1, { referencedTable });
	}
	const result = await query;
	if (
		result.error ||
		!Array.isArray(result.data) ||
		result.data.length > PAGE_SIZE + 1
	)
		return null;
	const checked = result.data.slice(0, PAGE_SIZE);
	const now = Date.now();
	const rows = checked
		.map((row) =>
			project(row, workspaceId, campaignId, campaign.channel_id, now),
		)
		.filter((row) => row !== null);
	rows.sort(
		(a, b) =>
			Number(a.suppressed) - Number(b.suppressed) ||
			Number(b.waiting) - Number(a.waiting) ||
			Date.parse(b.latestAt) - Date.parse(a.latestAt),
	);
	return {
		name: campaign.name,
		checkedAt: new Date(now).toISOString(),
		rows,
		withheld: checked.length - rows.length,
		more: result.data.length > PAGE_SIZE,
	};
};
