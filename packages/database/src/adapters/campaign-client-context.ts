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
	readonly resort_name?: string | null;
	readonly target_start_date?: string | null;
	readonly target_end_date?: string | null;
	readonly gross_price_cents?: number | null;
	readonly currency?: string | null;
	readonly family?: unknown;
	readonly last_reservations?: unknown;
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

const finiteNonNegativeNumber = (value: unknown): number | null =>
	typeof value === "number" && Number.isFinite(value) && value >= 0
		? value
		: null;

const asRecord = (value: unknown): Record<string, unknown> =>
	value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};

const normalizeCurrency = (value: unknown): string => {
	const candidate = nonEmptyString(value)?.toUpperCase();
	return candidate && /^[A-Z]{3}$/.test(candidate) ? candidate : "EUR";
};

const normalizeChildrenAges = (value: unknown): number[] => {
	if (!Array.isArray(value)) return [];
	return value
		.map((age) =>
			typeof age === "number" && Number.isFinite(age)
				? Math.trunc(age)
				: typeof age === "string" && /^\d{1,2}$/.test(age.trim())
					? Number.parseInt(age.trim(), 10)
					: null,
		)
		.filter((age): age is number => age !== null && age >= 0 && age <= 17)
		.slice(0, 20);
};

const normalizeFamily = (
	value: unknown,
): ConversationClientContext["family"] => {
	const raw = asRecord(value);
	const adults = finiteNonNegativeNumber(raw.adults);
	const rawChildrenAges =
		raw.childrenAges ?? raw.children_ages ?? raw.childAges ?? raw.child_ages;
	const childrenAges = normalizeChildrenAges(rawChildrenAges);
	const rawChildrenCount =
		finiteNonNegativeNumber(raw.childrenCount) ??
		finiteNonNegativeNumber(raw.children_count) ??
		finiteNonNegativeNumber(raw.kidsQuantity) ??
		finiteNonNegativeNumber(raw.kids_quantity);
	const childrenCount =
		rawChildrenCount !== null
			? Math.min(Math.trunc(rawChildrenCount), 50)
			: childrenAges.length;
	return {
		...(adults !== null ? { adults: Math.min(Math.trunc(adults), 50) } : {}),
		childrenCount,
		childrenAges,
	};
};

const travioUrlFromPraticaId = (value: unknown): string | null => {
	const praticaId = nonEmptyString(value);
	if (!praticaId || !/^\d+$/.test(praticaId)) return null;
	return `${TRAVIO_DETAIL_ORIGIN}${TRAVIO_DETAIL_PATH_PREFIX}${praticaId}`;
};

const normalizeReservation = (
	value: unknown,
): ConversationClientContext["lastReservations"][number] | null => {
	const raw = asRecord(value);
	const praticaId =
		nonEmptyString(raw.travioPraticaId) ??
		nonEmptyString(raw.travio_pratica_id) ??
		nonEmptyString(raw.praticaId) ??
		nonEmptyString(raw.pratica_id);
	const resortName =
		nonEmptyString(raw.resortName) ?? nonEmptyString(raw.resort_name);
	const startDate =
		nonEmptyString(raw.startDate) ?? nonEmptyString(raw.start_date);
	const endDate = nonEmptyString(raw.endDate) ?? nonEmptyString(raw.end_date);
	const grossPriceCents =
		finiteNonNegativeNumber(raw.grossPriceCents) ??
		finiteNonNegativeNumber(raw.gross_price_cents);
	if (!praticaId && !resortName && !startDate && !endDate) return null;
	return {
		...(praticaId ? { travioPraticaId: praticaId } : {}),
		...(praticaId ? { travioUrl: travioUrlFromPraticaId(praticaId) } : {}),
		...(resortName ? { resortName } : {}),
		...(startDate ? { startDate } : {}),
		...(endDate ? { endDate } : {}),
		...(grossPriceCents !== null
			? { grossPriceCents: Math.trunc(grossPriceCents) }
			: {}),
		currency: normalizeCurrency(raw.currency),
	};
};

const normalizeReservations = (
	value: unknown,
): ConversationClientContext["lastReservations"] => {
	if (!Array.isArray(value)) return [];
	return value.map(normalizeReservation).filter(Boolean).slice(0, 3) as Array<
		ConversationClientContext["lastReservations"][number]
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
	const grossPriceCents = finiteNonNegativeNumber(row.gross_price_cents);
	return {
		campaignId: row.campaign_id,
		campaignRecipientId: row.campaign_recipient_id,
		contactId: row.contact_id,
		provider: "travio",
		...(travioPraticaId ? { travioPraticaId } : {}),
		...(travioPraticaId
			? { travioUrl: travioUrlFromPraticaId(travioPraticaId) }
			: {}),
		...(row.resort_name ? { resortName: row.resort_name } : {}),
		...(row.target_start_date
			? { targetStartDate: row.target_start_date }
			: {}),
		...(row.target_end_date ? { targetEndDate: row.target_end_date } : {}),
		...(grossPriceCents !== null
			? { grossPriceCents: Math.trunc(grossPriceCents) }
			: {}),
		currency: normalizeCurrency(row.currency),
		family: normalizeFamily(row.family),
		lastReservations: normalizeReservations(row.last_reservations),
		source: nonEmptyString(row.source) ?? "csv_import",
		...(row.source_import_id ? { sourceImportId: row.source_import_id } : {}),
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
			"id, workspace_id, campaign_id, campaign_recipient_id, contact_id, provider, travio_pratica_id, resort_name, target_start_date, target_end_date, gross_price_cents, currency, family, last_reservations, source, source_import_id, snapshot_at",
		)
		.eq("workspace_id", workspaceId)
		.in("campaign_recipient_id", recipientIds);
	if (contextResult.error) {
		throw new Error(
			`fetch campaign recipient client contexts: ${contextResult.error.message}`,
		);
	}

	const contextByRecipientId = new Map<
		string,
		NonNullable<Conversation["clientContext"]>
	>();
	for (const row of (contextResult.data ??
		[]) as CampaignRecipientClientContextRow[]) {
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
