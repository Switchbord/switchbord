// BORD-349: verify the conversation adapter exposes the pin/mute/close
// columns added by the BORD-346 migration, and that mapContactRow
// exposes the BORD-347 last_seen_at column.

import { describe, expect, it } from "vitest";
import {
	mapConversationStatus,
	mapMessageRow,
	readConversationActionColumns,
} from "../conversations";
import { mapContactRow } from "../shared";

// Minimal fixture builder — use loose cast since we are intentionally
// exercising columns the generated Database types may not yet know about.
const buildRow = (overrides: Record<string, unknown> = {}) =>
	({
		id: "row-1",
		workspace_id: "ws-1",
		contact_id: "c-1",
		queue: "default",
		subject: "Test",
		status: "open",
		service_window_state: "open",
		service_window_closes_at: null,
		assignee_user_id: null,
		last_message_at: "2026-04-22T18:00:00Z",
		unread_count: 0,
		tags: [],
		...overrides,
		// biome-ignore lint/suspicious/noExplicitAny: test fixture bypasses generated Row typing
	}) as any;

describe("mapConversationStatus", () => {
	it("treats stale template_only rows as open when the close timestamp is still future", () => {
		const result = mapConversationStatus(
			buildRow({
				service_window_state: "template_only",
				service_window_closes_at: new Date(
					Date.now() + 24 * 60 * 60 * 1000,
				).toISOString(),
			}),
			"meta_whatsapp_cloud",
		);

		expect(result).toBe("open");
	});

	it("keeps template_only when no future close timestamp exists", () => {
		const result = mapConversationStatus(
			buildRow({
				service_window_state: "template_only",
				service_window_closes_at: null,
			}),
			"meta_whatsapp_cloud",
		);

		expect(result).toBe("needs_template");
	});
});

describe("readConversationActionColumns", () => {
	it("returns all nulls when the underlying row has no columns set", () => {
		const result = readConversationActionColumns(buildRow());
		expect(result).toEqual({
			pinnedAt: null,
			mutedUntil: null,
			robotPausedUntil: null,
			inboundBlockedAt: null,
			closedAt: null,
			archivedAt: null,
			campaignId: null,
		});
	});

	it("maps snake_case columns to camelCase", () => {
		const result = readConversationActionColumns(
			buildRow({
				pinned_at: "2026-04-22T17:00:00Z",
				muted_until: "infinity",
				robot_paused_until: "2026-07-19T12:10:00Z",
				inbound_blocked_at: "2026-08-09T12:00:00Z",
				closed_at: "2026-04-22T10:00:00Z",
			}),
		);
		expect(result).toEqual({
			pinnedAt: "2026-04-22T17:00:00Z",
			mutedUntil: "infinity",
			robotPausedUntil: "2026-07-19T12:10:00Z",
			inboundBlockedAt: "2026-08-09T12:00:00Z",
			closedAt: "2026-04-22T10:00:00Z",
			archivedAt: null,
			campaignId: null,
		});
	});

	it("maps robot_paused_until infinity and null", () => {
		expect(
			readConversationActionColumns(
				buildRow({ robot_paused_until: "infinity" }),
			).robotPausedUntil,
		).toBe("infinity");
		expect(
			readConversationActionColumns(buildRow({ robot_paused_until: null }))
				.robotPausedUntil,
		).toBeNull();
	});

	it("maps inbound_blocked_at timestamp and null", () => {
		expect(
			readConversationActionColumns(
				buildRow({ inbound_blocked_at: "2026-08-09T12:00:00Z" }),
			).inboundBlockedAt,
		).toBe("2026-08-09T12:00:00Z");
		expect(
			readConversationActionColumns(buildRow({ inbound_blocked_at: null }))
				.inboundBlockedAt,
		).toBeNull();
	});

	it("coalesces undefined and null to null", () => {
		const result = readConversationActionColumns(
			buildRow({ pinned_at: undefined, muted_until: null }),
		);
		expect(result.pinnedAt).toBeNull();
		expect(result.mutedUntil).toBeNull();
		expect(result.robotPausedUntil).toBeNull();
		expect(result.inboundBlockedAt).toBeNull();
	});
});

describe("mapMessageRow unsupported subtype", () => {
	it("hydrates the provider-reported subtype into message metadata", () => {
		const message = mapMessageRow({
			id: "message-1",
			workspace_id: "ws-1",
			conversation_id: "conv-1",
			channel_id: "channel-1",
			contact_id: "contact-1",
			provider_message_id: "wamid.unsupported.1",
			direction: "inbound",
			status: "delivered",
			send_mode: "freeform",
			author_label: "Customer",
			body: "[unsupported] Message type is currently not supported.",
			template_name: null,
			payload: {
				messageType: "unsupported",
				unsupported: {
					type: "video_note",
					code: 131051,
					details: "Message type is currently not supported.",
				},
			},
			created_at: "2026-07-28T15:00:53.000Z",
			updated_at: "2026-07-28T15:00:54.000Z",
			client_message_id: null,
			created_by: null,
			error_code: null,
			error_message: null,
			// biome-ignore lint/suspicious/noExplicitAny: intentionally minimal mapper fixture
		} as any);

		expect(message.meta?.unsupported).toEqual({
			type: "video_note",
			code: 131051,
			details: "Message type is currently not supported.",
		});
	});
});

describe("mapContactRow.lastSeenAt (BORD-347 exposure)", () => {
	const base = {
		id: "c-1",
		external_reference_id: null,
		phone_e164: "+15550000001",
		name: "Alex",
		email: null,
		locale: "en-US",
		subscriber_status: "subscribed" as const,
		wa_id: null,
		total_orders: 0,
		lifetime_value_cents: 0,
		last_inbound_at: null,
		last_outbound_at: null,
	};

	it("maps null when last_seen_at is absent", () => {
		// biome-ignore lint/suspicious/noExplicitAny: fixture cast
		const contact = mapContactRow(base as any, []);
		expect(contact.lastSeenAt).toBeNull();
	});

	it("maps a timestamp when last_seen_at is set", () => {
		const contact = mapContactRow(
			// biome-ignore lint/suspicious/noExplicitAny: fixture cast
			{ ...base, last_seen_at: "2026-04-22T17:30:00Z" } as any,
			[],
		);
		expect(contact.lastSeenAt).toBe("2026-04-22T17:30:00Z");
	});

	it("maps consent_state for opt-out-aware consumers", () => {
		const contact = mapContactRow(
			// biome-ignore lint/suspicious/noExplicitAny: fixture cast
			{ ...base, consent_state: "opted_out" } as any,
			[],
		);
		expect(contact.consentState).toBe("opted_out");
	});
});
