import { describe, expect, it } from "vitest";
import { createFakeSupabaseAdmin } from "../meta-capi-test-utils";
import { buildTwentyCrmEventId, stableJson } from "../twenty-crm-events";
import {
	claimNextTwentyCrmSyncEventInSupabase,
	markTwentyCrmSyncEventCompletedInSupabase,
	markTwentyCrmSyncEventDryRunInSupabase,
	markTwentyCrmSyncEventFailedInSupabase,
	markTwentyCrmSyncEventInFlightInSupabase,
	markTwentyCrmSyncEventSkippedInSupabase,
	recordTwentyCrmSyncEventInSupabase,
} from "../twenty-crm-sync";

describe("Twenty CRM event id helpers", () => {
	const base = {
		workspaceId: "ws-1",
		contactId: "contact-1",
		source: "whatsapp_message" as const,
		action: "note_only" as const,
		messageId: "msg-1",
		conversationId: "conv-1",
	};

	it("returns the same hash for the same input", () => {
		const a = buildTwentyCrmEventId(base);
		const b = buildTwentyCrmEventId({ ...base });
		expect(a).toBe(b);
		expect(a).toMatch(/^twenty-crm:[0-9a-f]{64}$/);
	});

	it("is order-insensitive for dimensions keys via stableJson", () => {
		const left = buildTwentyCrmEventId({
			...base,
			dimensions: { z: 1, a: { y: 2, b: 3 } },
		});
		const right = buildTwentyCrmEventId({
			...base,
			dimensions: { a: { b: 3, y: 2 }, z: 1 },
		});
		expect(left).toBe(right);
	});

	it("returns different hashes for different inputs", () => {
		const a = buildTwentyCrmEventId(base);
		const b = buildTwentyCrmEventId({ ...base, messageId: "msg-2" });
		const c = buildTwentyCrmEventId({
			...base,
			source: "call",
			messageId: null,
		});
		expect(a).not.toBe(b);
		expect(a).not.toBe(c);
		expect(b).not.toBe(c);
	});

	it("stableJson sorts object keys", () => {
		expect(stableJson({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
		expect(stableJson([1, { b: 1, a: 2 }])).toBe('[1,{"a":2,"b":1}]');
	});
});

describe("Twenty CRM sync event ledger", () => {
	const baseInput = {
		workspaceId: "ws-1",
		contactId: "contact-1",
		eventId: "twenty-crm:abc123",
		source: "whatsapp_message" as const,
		action: "note_only" as const,
		payload: { body: "hello" },
		conversationId: "conv-1",
		messageId: "msg-1",
	};

	it("inserts a pending row and is idempotent on event_id", async () => {
		const { admin, store } = createFakeSupabaseAdmin({
			twenty_crm_sync_events: [],
		});

		const first = await recordTwentyCrmSyncEventInSupabase(
			admin as never,
			baseInput,
		);
		expect(first.inserted).toBe(true);
		expect(first.event).toMatchObject({
			workspaceId: "ws-1",
			eventId: "twenty-crm:abc123",
			status: "pending",
			source: "whatsapp_message",
		});

		const second = await recordTwentyCrmSyncEventInSupabase(
			admin as never,
			baseInput,
		);
		expect(second.inserted).toBe(false);
		expect(second.event.id).toBe(first.event.id);
		expect(store.twenty_crm_sync_events).toHaveLength(1);
	});

	it("allows call / identity sources without message or conversation", async () => {
		const { admin, store } = createFakeSupabaseAdmin({
			twenty_crm_sync_events: [],
		});
		const { event } = await recordTwentyCrmSyncEventInSupabase(admin as never, {
			workspaceId: "ws-1",
			contactId: "contact-1",
			eventId: "twenty-crm:call-1",
			source: "call",
			action: "create",
			payload: { callId: "call-9" },
		});
		expect(event.messageId).toBeNull();
		expect(event.conversationId).toBeNull();
		expect(store.twenty_crm_sync_events[0]).toMatchObject({
			source: "call",
			message_id: null,
			conversation_id: null,
		});
	});

	it("marks in_flight / completed / failed / dry_run / skipped", async () => {
		const { admin } = createFakeSupabaseAdmin({ twenty_crm_sync_events: [] });
		const { event } = await recordTwentyCrmSyncEventInSupabase(
			admin as never,
			baseInput,
		);

		const inFlight = await markTwentyCrmSyncEventInFlightInSupabase(
			admin as never,
			{ workspaceId: "ws-1", id: event.id },
		);
		expect(inFlight.status).toBe("in_flight");
		expect(inFlight.attempts).toBe(1);

		const completed = await markTwentyCrmSyncEventCompletedInSupabase(
			admin as never,
			{
				workspaceId: "ws-1",
				id: event.id,
				twentyPersonId: "person-1",
			},
		);
		expect(completed.status).toBe("completed");
		expect(completed.twentyPersonId).toBe("person-1");
		expect(completed.completedAt).toBeTruthy();

		const failed = await markTwentyCrmSyncEventFailedInSupabase(
			admin as never,
			{
				workspaceId: "ws-1",
				id: event.id,
				lastError: "boom",
			},
		);
		expect(failed.status).toBe("failed");
		expect(failed.lastError).toBe("boom");

		const dry = await markTwentyCrmSyncEventDryRunInSupabase(admin as never, {
			workspaceId: "ws-1",
			id: event.id,
		});
		expect(dry.status).toBe("dry_run");

		const skipped = await markTwentyCrmSyncEventSkippedInSupabase(
			admin as never,
			{ workspaceId: "ws-1", id: event.id, reason: "mode_disabled" },
		);
		expect(skipped.status).toBe("skipped");
		expect(skipped.lastError).toBe("mode_disabled");
	});

	it("claims the oldest pending event and leaves others", async () => {
		const { admin, store } = createFakeSupabaseAdmin({
			twenty_crm_sync_events: [],
		});
		const a = await recordTwentyCrmSyncEventInSupabase(admin as never, {
			...baseInput,
			eventId: "twenty-crm:a",
		});
		await recordTwentyCrmSyncEventInSupabase(admin as never, {
			...baseInput,
			eventId: "twenty-crm:b",
		});
		// Force ordering
		store.twenty_crm_sync_events[0].created_at = "2026-07-01T00:00:00.000Z";
		store.twenty_crm_sync_events[1].created_at = "2026-07-02T00:00:00.000Z";

		const claimed = await claimNextTwentyCrmSyncEventInSupabase(
			admin as never,
			{
				workspaceId: "ws-1",
			},
		);
		expect(claimed?.id).toBe(a.event.id);
		expect(claimed?.status).toBe("in_flight");
		expect(claimed?.attempts).toBe(1);

		const remainingPending = store.twenty_crm_sync_events.filter(
			(row) => row.status === "pending",
		);
		expect(remainingPending).toHaveLength(1);
		expect(remainingPending[0]?.event_id).toBe("twenty-crm:b");
	});
});
