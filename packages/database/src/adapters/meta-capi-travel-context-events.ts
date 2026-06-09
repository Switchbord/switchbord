import type { CustomerTravelContext, TravelContextTrip } from "@repo/domain";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";
import {
	type CapiQueueResult,
	queuePurchaseCapiEvent,
	queueQuoteRequestedCapiEvent,
} from "./meta-capi-reservation-events";

export type TravelContextCapiQueueResult = {
	readonly quoteEvents: readonly CapiQueueResult[];
	readonly purchaseEvents: readonly CapiQueueResult[];
};

const nonEmpty = (value: string | null | undefined): string | undefined => {
	const trimmed = value?.trim();
	return trimmed && trimmed.length > 0 ? trimmed : undefined;
};

const finiteNumber = (value: number | null | undefined): number | undefined =>
	typeof value === "number" && Number.isFinite(value) ? value : undefined;

const tripTimestamp = (trip: TravelContextTrip, fallback: string): string =>
	nonEmpty(trip.departureDate)
		? new Date(`${trip.departureDate}T00:00:00.000Z`).toISOString()
		: fallback;

const queueQuoteTrip = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly contactId: string;
		readonly conversationId: string;
		readonly attributionId?: string | null;
		readonly snapshotAt: string;
		readonly trip: TravelContextTrip;
	},
): Promise<CapiQueueResult | null> => {
	const reservationId = nonEmpty(input.trip.reservationId);
	if (!reservationId || input.trip.status !== 0) return null;
	return queueQuoteRequestedCapiEvent(admin, {
		workspaceId: input.workspaceId,
		contactId: input.contactId,
		conversationId: input.conversationId,
		attributionId: input.attributionId,
		reservationTravioId: reservationId,
		occurredAt: tripTimestamp(input.trip, input.snapshotAt),
		priceGross: finiteNumber(input.trip.priceGross),
		destination: nonEmpty(input.trip.destination),
	});
};

const queuePurchaseTrip = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly contactId: string;
		readonly conversationId: string;
		readonly attributionId?: string | null;
		readonly snapshotAt: string;
		readonly trip: TravelContextTrip;
	},
): Promise<CapiQueueResult | null> => {
	const reservationId = nonEmpty(input.trip.reservationId);
	if (!reservationId || input.trip.status !== 3) return null;
	return queuePurchaseCapiEvent(admin, {
		workspaceId: input.workspaceId,
		contactId: input.contactId,
		conversationId: input.conversationId,
		attributionId: input.attributionId,
		reservationTravioId: reservationId,
		status: input.trip.status,
		confirmationTimestamp: tripTimestamp(input.trip, input.snapshotAt),
		occurredAt: input.snapshotAt,
		priceGross: finiteNumber(input.trip.priceGross),
		destination: nonEmpty(input.trip.destination),
		paxCount: finiteNumber(input.trip.paxCount),
	});
};

export async function queueTravelContextCapiEventsForConversation(
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly contactId: string;
		readonly conversationId: string;
		readonly travel: CustomerTravelContext;
		readonly snapshotAt: string;
		readonly attributionId?: string | null;
	},
): Promise<TravelContextCapiQueueResult> {
	const recentQuotes = input.travel.history?.recentQuotes ?? [];
	const quoteEvents: CapiQueueResult[] = [];
	for (const trip of recentQuotes) {
		const result = await queueQuoteTrip(admin, { ...input, trip });
		if (result) quoteEvents.push(result);
	}
	const purchaseEvents: CapiQueueResult[] = [];
	const lastConfirmedTrip = input.travel.history?.lastConfirmedTrip;
	if (lastConfirmedTrip) {
		const result = await queuePurchaseTrip(admin, {
			...input,
			trip: lastConfirmedTrip,
		});
		if (result) purchaseEvents.push(result);
	}
	return { quoteEvents, purchaseEvents };
}
