import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";

/**
 * BORD-852 — Billing insights read path.
 *
 * Reads the locally-ingested `whatsapp_billing_daily` +
 * `whatsapp_messaging_daily` tables (populated by the billing sync) and shapes
 * them into the matrix the /insights Billing tab renders. This NEVER hits Meta
 * live — page loads must be cheap.
 *
 * FAIL-OPEN: any DB error returns a zeroed matrix with configured=false rather
 * than throwing, so the tab degrades gracefully.
 *
 * Free vs paid split mirrors Meta WhatsApp Manager Insights: FREE_* pricing
 * types are surfaced under `freeByType`; everything else is "paid" and rolls
 * up into `paidByCategory` + `totalCharges` (charges already in WABA currency).
 */

export type BillingMatrixQueryOptions = {
	readonly channelId?: string;
	readonly fromIso?: string;
	readonly toIso?: string;
	readonly sinceDays?: number;
};

export type CategoryVolume = {
	readonly category: string;
	readonly volume: number;
};

export type TypeVolume = {
	readonly type: string;
	readonly volume: number;
};

export type PaidCategory = {
	readonly category: string;
	readonly volume: number;
	readonly charge: number;
};

export type BillingMatrix = {
	readonly currency: string;
	readonly messagesSent: number;
	readonly messagesDelivered: number;
	readonly deliveredByCategory: readonly CategoryVolume[];
	readonly freeByType: readonly TypeVolume[];
	readonly paidByCategory: readonly PaidCategory[];
	readonly totalCharges: number;
	readonly configured: boolean;
	readonly lastSyncedAt: string | null;
};

type BillingRow = {
	readonly pricing_category: string | null;
	readonly pricing_type: string | null;
	readonly currency: string | null;
	readonly message_volume: number | null;
	readonly charge_amount: number | string | null;
	readonly synced_at: string | null;
};

type MessagingRow = {
	readonly sent: number | null;
	readonly delivered: number | null;
	readonly synced_at: string | null;
};

const emptyMatrix = (configured: boolean): BillingMatrix => ({
	currency: "USD",
	messagesSent: 0,
	messagesDelivered: 0,
	deliveredByCategory: [],
	freeByType: [],
	paidByCategory: [],
	totalCharges: 0,
	configured,
	lastSyncedAt: null,
});

/** Resolve the [fromIso, toIso] window, falling back to a rolling sinceDays. */
const resolveWindow = (
	options: BillingMatrixQueryOptions,
): { from: string; to: string } => {
	const to = options.toIso ?? new Date().toISOString();
	if (options.fromIso) {
		return { from: options.fromIso, to };
	}
	const sinceDays = Math.max(1, Math.min(365, options.sinceDays ?? 30));
	const from = new Date(
		Date.now() - sinceDays * 24 * 60 * 60 * 1000,
	).toISOString();
	return { from, to };
};

// Date columns are `date` (no time). Slice the ISO window to YYYY-MM-DD so the
// gte/lte comparisons line up with the stored date values.
const toDateOnly = (iso: string): string => iso.slice(0, 10);

const toChargeNumber = (value: number | string | null): number => {
	if (typeof value === "number") return Number.isFinite(value) ? value : 0;
	if (typeof value === "string") {
		const parsed = Number.parseFloat(value);
		return Number.isFinite(parsed) ? parsed : 0;
	}
	return 0;
};

const isFreeType = (pricingType: string): boolean =>
	pricingType.toUpperCase().startsWith("FREE");

/**
 * Build the billing matrix for the operator UI from the local rollup tables.
 */
export const getBillingMatrix = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	options: BillingMatrixQueryOptions = {},
): Promise<BillingMatrix> => {
	const { from, to } = resolveWindow(options);
	const fromDate = toDateOnly(from);
	const toDate = toDateOnly(to);

	// ── Billing rows (pricing_analytics) ──
	// biome-ignore lint/suspicious/noExplicitAny: new table lags generated types.
	let billingQuery = (admin as any)
		.from("whatsapp_billing_daily")
		.select(
			"pricing_category, pricing_type, currency, message_volume, charge_amount, synced_at",
		)
		.eq("workspace_id", workspaceId)
		.gte("date", fromDate)
		.lte("date", toDate);
	if (options.channelId) {
		billingQuery = billingQuery.eq("channel_id", options.channelId);
	}
	const billingResult = await billingQuery;
	if (billingResult.error) {
		console.warn(
			`[billing-insights] billing read failed ws=${workspaceId}: ${billingResult.error.message}`,
		);
		return emptyMatrix(false);
	}
	const billingRows = (billingResult.data ?? []) as BillingRow[];

	// ── Messaging rows (legacy analytics) ──
	// biome-ignore lint/suspicious/noExplicitAny: new table lags generated types.
	let messagingQuery = (admin as any)
		.from("whatsapp_messaging_daily")
		.select("sent, delivered, synced_at")
		.eq("workspace_id", workspaceId)
		.gte("date", fromDate)
		.lte("date", toDate);
	if (options.channelId) {
		messagingQuery = messagingQuery.eq("channel_id", options.channelId);
	}
	const messagingResult = await messagingQuery;
	if (messagingResult.error) {
		console.warn(
			`[billing-insights] messaging read failed ws=${workspaceId}: ${messagingResult.error.message}`,
		);
		// Fail-open: keep billing data, zero out messaging.
	}
	const messagingRows = (
		messagingResult.error ? [] : (messagingResult.data ?? [])
	) as MessagingRow[];

	const configured = billingRows.length > 0 || messagingRows.length > 0;

	// ── Aggregate ──
	let currency = "USD";
	let lastSyncedAt: string | null = null;
	const trackSync = (synced: string | null) => {
		if (synced && (!lastSyncedAt || synced > lastSyncedAt)) {
			lastSyncedAt = synced;
		}
	};

	let messagesSent = 0;
	let messagesDelivered = 0;
	for (const row of messagingRows) {
		messagesSent += row.sent ?? 0;
		messagesDelivered += row.delivered ?? 0;
		trackSync(row.synced_at);
	}

	const deliveredByCategoryMap = new Map<string, number>();
	const freeByTypeMap = new Map<string, number>();
	const paidByCategoryMap = new Map<
		string,
		{ volume: number; charge: number }
	>();
	let totalCharges = 0;

	for (const row of billingRows) {
		if (row.currency?.trim()) currency = row.currency.trim();
		trackSync(row.synced_at);
		const category = row.pricing_category ?? "UNKNOWN";
		const type = row.pricing_type ?? "UNKNOWN";
		const volume = row.message_volume ?? 0;
		const charge = toChargeNumber(row.charge_amount);

		// "Delivered by category" mirrors Meta Manager: all billable + free
		// volume rolled up by pricing category.
		deliveredByCategoryMap.set(
			category,
			(deliveredByCategoryMap.get(category) ?? 0) + volume,
		);

		if (isFreeType(type)) {
			freeByTypeMap.set(type, (freeByTypeMap.get(type) ?? 0) + volume);
		} else {
			const existing = paidByCategoryMap.get(category) ?? {
				volume: 0,
				charge: 0,
			};
			paidByCategoryMap.set(category, {
				volume: existing.volume + volume,
				charge: existing.charge + charge,
			});
			totalCharges += charge;
		}
	}

	const deliveredByCategory: CategoryVolume[] = Array.from(
		deliveredByCategoryMap.entries(),
	)
		.map(([category, volume]) => ({ category, volume }))
		.sort((a, b) => b.volume - a.volume);

	const freeByType: TypeVolume[] = Array.from(freeByTypeMap.entries())
		.map(([type, volume]) => ({ type, volume }))
		.sort((a, b) => b.volume - a.volume);

	const paidByCategory: PaidCategory[] = Array.from(paidByCategoryMap.entries())
		.map(([category, agg]) => ({
			category,
			volume: agg.volume,
			charge: agg.charge,
		}))
		.sort((a, b) => b.charge - a.charge);

	return {
		currency,
		messagesSent,
		messagesDelivered,
		deliveredByCategory,
		freeByType,
		paidByCategory,
		totalCharges,
		configured,
		lastSyncedAt,
	};
};
