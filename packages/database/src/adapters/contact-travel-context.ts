import type { CustomerTravelContext, TravelContextTrip } from "@repo/domain";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";

// Reads server-only contact-level GB travel/customer context snapshots
// (gb_travel_context_v1). Mirrors the tolerant style of
// campaign-client-context.ts: a missing table in early environments must not
// throw, only the selected-conversation hydration ever calls this, and every
// value is clamped here rather than trusted from the JSONB blob. Never returns
// names, document numbers, tax codes, addresses, or unmasked phone numbers to
// the domain DTO — those must never have been written to the table either.

const MAX_DESTINATIONS = 12;
const MAX_SERVICES = 12;
const MAX_RECENT_QUOTES = 5;
const MAX_FAMILY_MEMBERS = 16;
const MAX_CHILDREN_AGES = 16;
const MAX_HIGHLIGHTS = 5;
const MAX_BUDGET_SIGNALS = 8;
const MAX_SEASONALITY = 8;
const MAX_PROMPT_SUMMARY = 1500;
const MAX_HIGHLIGHT = 240;
const MAX_NOTES = 1000;
const MAX_STRING = 120;

type ContactTravelContextRow = {
	readonly id: string;
	readonly workspace_id: string;
	readonly contact_id: string;
	readonly client_master_data_id?: string | null;
	readonly version?: string | null;
	readonly context?: unknown;
	readonly snapshot_at?: string | null;
};

const asRecord = (value: unknown): Record<string, unknown> =>
	value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};

const cleanString = (value: unknown, max = MAX_STRING): string | undefined => {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed.slice(0, max) : undefined;
};

const cleanFiniteNumber = (
	value: unknown,
	{ min, max, integer }: { min: number; max: number; integer?: boolean },
): number | undefined => {
	const num = typeof value === "number" ? value : Number(value);
	if (!Number.isFinite(num)) return undefined;
	if (num < min || num > max) return undefined;
	return integer ? Math.trunc(num) : num;
};

const isIsoCalendarDate = (date: string) => {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
	const [year, month, day] = date.split("-").map(Number);
	if (!year || !month || !day) return false;
	const parsed = new Date(Date.UTC(year, month - 1, day));
	return (
		parsed.getUTCFullYear() === year &&
		parsed.getUTCMonth() === month - 1 &&
		parsed.getUTCDate() === day
	);
};

const cleanIsoDate = (value: unknown): string | undefined => {
	const date = cleanString(value, 40);
	return date && isIsoCalendarDate(date) ? date : undefined;
};

const cleanStringArray = (
	value: unknown,
	{ max, maxLen = MAX_STRING }: { max: number; maxLen?: number },
): readonly string[] | undefined => {
	if (!Array.isArray(value)) return undefined;
	const out: string[] = [];
	for (const item of value) {
		const cleaned = cleanString(item, maxLen);
		if (cleaned && !out.includes(cleaned)) out.push(cleaned);
		if (out.length >= max) break;
	}
	return out.length > 0 ? out : undefined;
};

const cleanNumberArray = (
	value: unknown,
	{
		max,
		min,
		maxVal,
		integer,
	}: {
		max: number;
		min: number;
		maxVal: number;
		integer?: boolean;
	},
): readonly number[] | undefined => {
	if (!Array.isArray(value)) return undefined;
	const out: number[] = [];
	for (const item of value) {
		const num = cleanFiniteNumber(item, { min, max: maxVal, integer });
		if (num !== undefined) out.push(num);
		if (out.length >= max) break;
	}
	return out.length > 0 ? out : undefined;
};

const dropUndefined = <T extends Record<string, unknown>>(
	obj: T,
): Partial<T> | undefined => {
	const entries = Object.entries(obj).filter(
		([, value]) => value !== undefined,
	);
	return entries.length > 0
		? (Object.fromEntries(entries) as Partial<T>)
		: undefined;
};

const normalizeTrip = (value: unknown): TravelContextTrip | undefined => {
	const raw = asRecord(value);
	const trip = dropUndefined({
		reservationId: cleanString(raw.reservationId, 64),
		destination: cleanString(raw.destination),
		departureDate: cleanIsoDate(raw.departureDate),
		returnDate: cleanIsoDate(raw.returnDate),
		month: cleanFiniteNumber(raw.month, { min: 1, max: 12, integer: true }),
		season: cleanString(raw.season, 40),
		paxCount: cleanFiniteNumber(raw.paxCount, {
			min: 0,
			max: 64,
			integer: true,
		}),
		priceGross: cleanFiniteNumber(raw.priceGross, { min: 0, max: 1_000_000 }),
		priceNet: cleanFiniteNumber(raw.priceNet, { min: 0, max: 1_000_000 }),
		pricePerPax: cleanFiniteNumber(raw.pricePerPax, {
			min: 0,
			max: 1_000_000,
		}),
		statusName: cleanString(raw.statusName, 80),
		services: cleanStringArray(raw.services, { max: MAX_SERVICES }),
	});
	return trip as TravelContextTrip | undefined;
};

const normalizeRole = (
	value: unknown,
): "adult" | "child" | "unknown" | undefined => {
	if (value === "adult" || value === "child" || value === "unknown") {
		return value;
	}
	return undefined;
};

const normalizeConfidence = (
	value: unknown,
): "high" | "medium" | "low" | undefined => {
	if (value === "high" || value === "medium" || value === "low") return value;
	return undefined;
};

const normalizeParty = (value: unknown): CustomerTravelContext["party"] => {
	const raw = asRecord(value);
	const familyMembersRaw = Array.isArray(raw.familyMembers)
		? raw.familyMembers
		: [];
	const familyMembers = familyMembersRaw
		.slice(0, MAX_FAMILY_MEMBERS)
		.map((member) => {
			const m = asRecord(member);
			const age = cleanFiniteNumber(m.age, { min: 0, max: 120, integer: true });
			return dropUndefined({
				// First names only — surnames must never reach the DTO.
				firstName: cleanString(m.firstName, 60),
				role: normalizeRole(m.role),
				age: age ?? null,
			});
		})
		.filter((m): m is NonNullable<typeof m> => Boolean(m));
	const party = dropUndefined({
		typicalPaxCount: cleanFiniteNumber(raw.typicalPaxCount, {
			min: 0,
			max: 64,
			integer: true,
		}),
		adultsCount: cleanFiniteNumber(raw.adultsCount, {
			min: 0,
			max: 64,
			integer: true,
		}),
		childrenCount: cleanFiniteNumber(raw.childrenCount, {
			min: 0,
			max: 64,
			integer: true,
		}),
		childrenAges: cleanNumberArray(raw.childrenAges, {
			max: MAX_CHILDREN_AGES,
			min: 0,
			maxVal: 120,
			integer: true,
		}),
		familyMembers: familyMembers.length > 0 ? familyMembers : undefined,
		confidence: normalizeConfidence(raw.confidence),
	});
	return party as CustomerTravelContext["party"];
};

const normalizePreferences = (
	value: unknown,
): CustomerTravelContext["preferences"] => {
	const raw = asRecord(value);
	const prefs = dropUndefined({
		historicalDestinations: cleanStringArray(raw.historicalDestinations, {
			max: MAX_DESTINATIONS,
		}),
		confirmedDestinations: cleanStringArray(raw.confirmedDestinations, {
			max: MAX_DESTINATIONS,
		}),
		quotedDestinations: cleanStringArray(raw.quotedDestinations, {
			max: MAX_DESTINATIONS,
		}),
		flowDestinations: cleanStringArray(raw.flowDestinations, {
			max: MAX_DESTINATIONS,
		}),
		flowNotes: cleanString(raw.flowNotes, MAX_NOTES),
		preferredMonths: cleanNumberArray(raw.preferredMonths, {
			max: 12,
			min: 1,
			maxVal: 12,
			integer: true,
		}),
		seasonality: cleanStringArray(raw.seasonality, {
			max: MAX_SEASONALITY,
			maxLen: 40,
		}),
	});
	return prefs as CustomerTravelContext["preferences"];
};

const normalizeHistory = (value: unknown): CustomerTravelContext["history"] => {
	const raw = asRecord(value);
	const recentQuotesRaw = Array.isArray(raw.recentQuotes)
		? raw.recentQuotes
		: [];
	const recentQuotes = recentQuotesRaw
		.slice(0, MAX_RECENT_QUOTES)
		.map(normalizeTrip)
		.filter((trip): trip is TravelContextTrip => Boolean(trip));
	const history = dropUndefined({
		reservationsCount: cleanFiniteNumber(raw.reservationsCount, {
			min: 0,
			max: 100_000,
			integer: true,
		}),
		confirmedCount: cleanFiniteNumber(raw.confirmedCount, {
			min: 0,
			max: 100_000,
			integer: true,
		}),
		quotedCount: cleanFiniteNumber(raw.quotedCount, {
			min: 0,
			max: 100_000,
			integer: true,
		}),
		cancelledCount: cleanFiniteNumber(raw.cancelledCount, {
			min: 0,
			max: 100_000,
			integer: true,
		}),
		lastConfirmedTrip: normalizeTrip(raw.lastConfirmedTrip),
		recentQuotes: recentQuotes.length > 0 ? recentQuotes : undefined,
	});
	return history as CustomerTravelContext["history"];
};

const normalizeCommercial = (
	value: unknown,
): CustomerTravelContext["commercial"] => {
	const raw = asRecord(value);
	const commercial = dropUndefined({
		ltvNet: cleanFiniteNumber(raw.ltvNet, { min: 0, max: 100_000_000 }),
		avgConfirmedGross: cleanFiniteNumber(raw.avgConfirmedGross, {
			min: 0,
			max: 1_000_000,
		}),
		avgConfirmedNet: cleanFiniteNumber(raw.avgConfirmedNet, {
			min: 0,
			max: 1_000_000,
		}),
		avgConfirmedPerPax: cleanFiniteNumber(raw.avgConfirmedPerPax, {
			min: 0,
			max: 1_000_000,
		}),
		lastGross: cleanFiniteNumber(raw.lastGross, { min: 0, max: 1_000_000 }),
		lastPerPax: cleanFiniteNumber(raw.lastPerPax, { min: 0, max: 1_000_000 }),
		budgetSignals: cleanStringArray(raw.budgetSignals, {
			max: MAX_BUDGET_SIGNALS,
			maxLen: 80,
		}),
	});
	return commercial as CustomerTravelContext["commercial"];
};

const mapTravelContext = (
	row: ContactTravelContextRow,
): CustomerTravelContext | null => {
	const ctx = asRecord(row.context);
	const party = normalizeParty(ctx.party);
	const preferences = normalizePreferences(ctx.preferences);
	const history = normalizeHistory(ctx.history);
	const commercial = normalizeCommercial(ctx.commercial);
	const operatorHighlights = cleanStringArray(ctx.operatorHighlights, {
		max: MAX_HIGHLIGHTS,
		maxLen: MAX_HIGHLIGHT,
	});
	const promptSummary = cleanString(ctx.promptSummary, MAX_PROMPT_SUMMARY);
	const clientMasterDataId =
		cleanString(row.client_master_data_id, 128) ??
		cleanString(ctx.clientMasterDataId, 128);

	const travel = dropUndefined({
		party,
		preferences,
		history,
		commercial,
		operatorHighlights,
		promptSummary,
		clientMasterDataId,
	});
	// Don't attach an empty travel object — nothing useful to show or inject.
	if (!travel) return null;
	return {
		version: "gb_travel_context_v1",
		...travel,
	};
};

const isMissingTravelContextTableError = (error: {
	code?: string;
	message?: string;
}) => {
	const message = (error.message ?? "").toLowerCase();
	return (
		error.code === "42P01" ||
		error.code === "PGRST205" ||
		(message.includes("contact_travel_context_snapshots") &&
			(message.includes("does not exist") || message.includes("schema cache")))
	);
};

/**
 * Fetch the latest GB travel-context snapshot per contact for a workspace.
 * Returns a Map keyed by contact_id. Tolerant: a missing table returns an
 * empty map, and rows whose workspace_id does not match are ignored.
 */
export const fetchTravelContextsByContactIds = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	contactIds: readonly string[],
): Promise<
	Map<string, { travel: CustomerTravelContext; snapshotAt: string }>
> => {
	const uniqueContactIds = [...new Set(contactIds)].filter(Boolean);
	if (uniqueContactIds.length === 0) return new Map();

	// biome-ignore lint/suspicious/noExplicitAny: contact_travel_context_snapshots generated types lag migration.
	const result = await (admin as any)
		.from("contact_travel_context_snapshots")
		.select(
			"id, workspace_id, contact_id, client_master_data_id, version, context, snapshot_at",
		)
		.eq("workspace_id", workspaceId)
		.in("contact_id", uniqueContactIds)
		.order("snapshot_at", { ascending: false });

	if (result.error) {
		if (isMissingTravelContextTableError(result.error)) return new Map();
		throw new Error(
			`fetch contact travel context snapshots: ${result.error.message}`,
		);
	}

	const out = new Map<
		string,
		{ travel: CustomerTravelContext; snapshotAt: string }
	>();
	for (const row of (result.data ?? []) as ContactTravelContextRow[]) {
		if (row.workspace_id !== workspaceId) continue;
		// snapshot_at desc means the first row per contact is the freshest; skip
		// any later (staler) rows for a contact we already mapped.
		if (out.has(row.contact_id)) continue;
		const travel = mapTravelContext(row);
		if (!travel) continue;
		out.set(row.contact_id, {
			travel,
			snapshotAt: cleanString(row.snapshot_at, 40) ?? new Date().toISOString(),
		});
	}
	return out;
};
