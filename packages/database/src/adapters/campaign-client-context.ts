import type { Conversation, ConversationClientContext } from "@repo/domain";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Row } from "../../types";

const TRAVIO_DETAIL_ORIGIN = "https://new.travio.it";
const TRAVIO_DETAIL_PATH_PREFIX = "/pratiche/detail/";

type ConversationRowForClientContext = Pick<
	Row<"conversations">,
	"id" | "contact_id" | "workspace_id"
> & {
	readonly campaign_id?: string | null;
};

type CampaignRecipientClientContextRow = {
	readonly id: string;
	readonly workspace_id: string;
	readonly campaign_id: string;
	readonly campaign_recipient_id: string;
	readonly contact_id: string;
	readonly provider?: string | null;
	readonly travio_pratica_id?: string | null;
	readonly travio_pratica_ids?: unknown;
	readonly source?: string | null;
	readonly source_import_id?: string | null;
	readonly snapshot_at?: string | null;
};

type CampaignRecipientRow = {
	readonly id: string;
	readonly workspace_id: string;
	readonly campaign_id: string;
	readonly contact_id: string;
};

const nonEmptyString = (value: unknown): string | null => {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : null;
};

const asRecord = (value: unknown): Record<string, unknown> =>
	value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};

const travioUrlFromPraticaId = (praticaId: string): string =>
	`${TRAVIO_DETAIL_ORIGIN}${TRAVIO_DETAIL_PATH_PREFIX}${praticaId}`;

const isMissingContextTableError = (error: {
	code?: string;
	message?: string;
}) => {
	const message = (error.message ?? "").toLowerCase();
	return (
		error.code === "42P01" ||
		error.code === "PGRST205" ||
		(message.includes("campaign_recipient_client_contexts") &&
			(message.includes("does not exist") || message.includes("schema cache")))
	);
};

const normalizePracticeId = (
	value: unknown,
): ConversationClientContext["practices"][number] | null => {
	const raw = asRecord(value);
	const praticaIdRaw =
		nonEmptyString(value) ??
		nonEmptyString(raw.travioPraticaId) ??
		nonEmptyString(raw.travio_pratica_id) ??
		nonEmptyString(raw.praticaId) ??
		nonEmptyString(raw.pratica_id);
	const praticaId =
		praticaIdRaw && /^[0-9]{1,32}$/.test(praticaIdRaw) ? praticaIdRaw : null;
	if (!praticaId) return null;
	return {
		travioPraticaId: praticaId,
		travioUrl: travioUrlFromPraticaId(praticaId),
	};
};

const normalizePracticeIds = (
	value: unknown,
): ConversationClientContext["practices"] => {
	if (!Array.isArray(value)) return [];
	return value.map(normalizePracticeId).filter(Boolean).slice(0, 10) as Array<
		ConversationClientContext["practices"][number]
	>;
};

const mapClientContextRow = (
	row: CampaignRecipientClientContextRow,
): ConversationClientContext | null => {
	if (row.provider && row.provider !== "travio") return null;
	const travioPraticaIdRaw = nonEmptyString(row.travio_pratica_id);
	const travioPraticaId =
		travioPraticaIdRaw && /^[0-9]{1,32}$/.test(travioPraticaIdRaw)
			? travioPraticaIdRaw
			: null;
	const practices = [
		...(travioPraticaId
			? [
					{
						travioPraticaId,
						travioUrl: travioUrlFromPraticaId(travioPraticaId),
					},
				]
			: []),
		...normalizePracticeIds(row.travio_pratica_ids),
	].filter(
		(practice, index, all) =>
			practice.travioUrl &&
			all.findIndex(
				(candidate) => candidate.travioPraticaId === practice.travioPraticaId,
			) === index,
	);
	if (practices.length === 0) return null;
	return {
		campaignId: row.campaign_id,
		campaignRecipientId: row.campaign_recipient_id,
		contactId: row.contact_id,
		provider: "travio",
		practices,
		source: "identity_resolution",
		snapshotAt: nonEmptyString(row.snapshot_at) ?? new Date().toISOString(),
	};
};

export const fetchClientContextsForConversationRows = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	conversationRows: readonly ConversationRowForClientContext[],
): Promise<Map<string, NonNullable<Conversation["clientContext"]>>> => {
	const keyedConversationRows = conversationRows.filter(
		(row) =>
			row.workspace_id === workspaceId && typeof row.campaign_id === "string",
	);
	if (keyedConversationRows.length === 0) return new Map();

	const campaignIds = [
		...new Set(
			keyedConversationRows
				.map((row) => row.campaign_id)
				.filter((id): id is string => typeof id === "string"),
		),
	];
	const contactIds = [
		...new Set(keyedConversationRows.map((row) => row.contact_id)),
	];

	const recipientResult = await admin
		.from("campaign_recipients")
		.select("id, workspace_id, campaign_id, contact_id")
		.eq("workspace_id", workspaceId)
		.in("campaign_id", campaignIds)
		.in("contact_id", contactIds);
	if (recipientResult.error) {
		throw new Error(
			`fetch campaign recipients for client context: ${recipientResult.error.message}`,
		);
	}

	const recipients = (recipientResult.data ?? []) as CampaignRecipientRow[];
	if (recipients.length === 0) return new Map();
	const recipientByCampaignContact = new Map<string, CampaignRecipientRow>();
	for (const recipient of recipients) {
		recipientByCampaignContact.set(
			`${recipient.campaign_id}:${recipient.contact_id}`,
			recipient,
		);
	}

	const recipientIds = recipients.map((recipient) => recipient.id);
	// biome-ignore lint/suspicious/noExplicitAny: campaign_recipient_client_contexts generated types lag migration.
	const contextResult = await (admin as any)
		.from("campaign_recipient_client_contexts")
		.select(
			"id, workspace_id, campaign_id, campaign_recipient_id, contact_id, provider, travio_pratica_id, travio_pratica_ids, snapshot_at",
		)
		.eq("workspace_id", workspaceId)
		.in("campaign_recipient_id", recipientIds);
	if (contextResult.error) {
		if (isMissingContextTableError(contextResult.error)) return new Map();
		throw new Error(
			`fetch campaign recipient client contexts: ${contextResult.error.message}`,
		);
	}

	const recipientById = new Map(
		recipients.map((recipient) => [recipient.id, recipient] as const),
	);
	const contextByRecipientId = new Map<
		string,
		NonNullable<Conversation["clientContext"]>
	>();
	for (const row of (contextResult.data ??
		[]) as CampaignRecipientClientContextRow[]) {
		const recipient = recipientById.get(row.campaign_recipient_id);
		if (
			!recipient ||
			row.workspace_id !== workspaceId ||
			row.campaign_id !== recipient.campaign_id ||
			row.contact_id !== recipient.contact_id
		) {
			continue;
		}
		const mapped = mapClientContextRow(row);
		if (mapped) contextByRecipientId.set(row.campaign_recipient_id, mapped);
	}

	const contextByConversationId = new Map<
		string,
		NonNullable<Conversation["clientContext"]>
	>();
	for (const conversation of keyedConversationRows) {
		const campaignId = conversation.campaign_id;
		if (!campaignId) continue;
		const recipient = recipientByCampaignContact.get(
			`${campaignId}:${conversation.contact_id}`,
		);
		if (!recipient) continue;
		const context = contextByRecipientId.get(recipient.id);
		if (context) contextByConversationId.set(conversation.id, context);
	}
	return contextByConversationId;
};
