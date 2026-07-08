// BORD-realtime: regression test for the outbound MESSAGE_RECEIVED broadcast
// payload. Before this fix, the payload only carried IDs (no `direction`,
// `body`, `createdAt`, `authorLabel`) so the client-side
// `buildMessageFromRealtimeRecord` returned null and the second operator's
// UI never optimistically rendered the message — they had to wait for the
// debounced HTTP refresh (~500-700ms), which created a window for
// double-answering the same customer.

import type { Message } from "@repo/domain";
import { beforeEach, describe, expect, it, vi } from "vitest";

const broadcastEventMock = vi.fn();
const emitMessageSentMock = vi.fn();
const appendOutboundMessageInSupabaseMock = vi.fn();
const createDraftOutboundMessageInSupabaseMock = vi.fn();

// Mock just the deps that `appendOutboundMessage` actually touches. We don't
// care about the wider impl.ts surface for this test.
vi.mock("./broadcast", () => ({
	broadcastEvent: broadcastEventMock,
}));

vi.mock("./messaging-events", () => ({
	emitMessageSent: emitMessageSentMock,
	emitMessageDispatched: vi.fn(),
	emitMessageDelivered: vi.fn(),
	emitMessageRead: vi.fn(),
	emitMessageFailed: vi.fn(),
	emitInboundMessageReceived: vi.fn(),
}));

vi.mock("./admin-client", () => ({
	createAdminClient: vi.fn().mockReturnValue({}),
}));

// Mock the supabase-adapter barrel so impl.ts pulls our stubs for the message
// writer. We re-export every adapter symbol impl.ts imports as a no-op vi.fn()
// to keep TypeScript happy at module load time; only the two we drive here
// have real behaviour.
vi.mock("./supabase-adapter", async () => {
	const actual =
		await vi.importActual<Record<string, unknown>>("./supabase-adapter");
	return {
		...actual,
		appendOutboundMessageInSupabase: appendOutboundMessageInSupabaseMock,
		createDraftOutboundMessageInSupabase:
			createDraftOutboundMessageInSupabaseMock,
	};
});

const makeMessage = (overrides: Partial<Message> = {}): Message => ({
	id: "msg-test-1",
	direction: "outbound",
	deliveryStatus: "queued",
	sendMode: "freeform",
	authorLabel: "Maria",
	body: "Ciao, eccoci a te!",
	createdAt: "2026-05-19T16:00:00.000Z",
	providerMessageId: undefined,
	templateName: undefined,
	meta: { clientMessageId: "client-abc-123" },
	...overrides,
});

const MESSAGE_RECEIVED_EVENT = "message_received";
const CONVERSATION_UPDATED_EVENT = "conversation_updated";

describe("appendOutboundMessage broadcast payload (BORD-realtime)", () => {
	beforeEach(() => {
		broadcastEventMock.mockReset();
		emitMessageSentMock.mockReset();
		appendOutboundMessageInSupabaseMock.mockReset();
		createDraftOutboundMessageInSupabaseMock.mockReset();
	});

	it("broadcasts a thick outbound payload that buildMessageFromRealtimeRecord can render", async () => {
		const message = makeMessage();
		appendOutboundMessageInSupabaseMock.mockResolvedValueOnce(message);

		const { appendOutboundMessage } = await import("./impl");
		await appendOutboundMessage(
			"conv-1",
			{ body: message.body, sendMode: "freeform" } as never,
			"ws-1",
		);

		// Collect every MESSAGE_RECEIVED broadcast emitted on this code path.
		const broadcastCalls = broadcastEventMock.mock.calls.filter(
			([, event]) => event === MESSAGE_RECEIVED_EVENT,
		);
		expect(broadcastCalls.length).toBe(1);

		const [workspaceId, , payload] = broadcastCalls[0];
		expect(workspaceId).toBe("ws-1");
		// These are exactly the fields buildMessageFromRealtimeRecord requires to
		// avoid returning null. Without them the client falls through to the
		// HTTP-refresh path and operators see the message ~500ms-700ms late.
		expect(payload).toMatchObject({
			conversationId: "conv-1",
			messageId: message.id,
			id: message.id,
			direction: "outbound",
			body: message.body,
			createdAt: message.createdAt,
			authorLabel: message.authorLabel,
			sendMode: "freeform",
		});
		// And the camelCase / snake_case parity — the client's getStringField
		// helper looks for either, so emit both.
		expect(payload).toMatchObject({
			created_at: message.createdAt,
			author_label: message.authorLabel,
			send_mode: "freeform",
			client_message_id: message.meta?.clientMessageId,
			clientMessageId: message.meta?.clientMessageId,
		});

		// And: a CONVERSATION_UPDATED broadcast is still emitted so the inbox
		// list refreshes (sort-by-last-message, badge counts, etc.).
		const convUpdated = broadcastEventMock.mock.calls.filter(
			([, event]) => event === CONVERSATION_UPDATED_EVENT,
		);
		expect(convUpdated.length).toBe(1);
		expect(convUpdated[0][2]).toEqual({ conversationId: "conv-1" });
		// 30s: passes in ~2s locally but Vercel's concurrent full-package test
		// run has starved this suite past 10s before (build dpl_B1UQnxDndfxQe9
		// July 2026); a timeout here also cascades into the next test because
		// the timed-out async broadcast completes after that test's mockReset.
	}, 30_000);

	it("falls back to a minimal payload when the DB returns null (e.g. conversation deleted mid-send)", async () => {
		appendOutboundMessageInSupabaseMock.mockResolvedValueOnce(null);

		const { appendOutboundMessage } = await import("./impl");
		await appendOutboundMessage(
			"conv-1",
			{ body: "x", sendMode: "freeform" } as never,
			"ws-1",
		);

		const broadcastCalls = broadcastEventMock.mock.calls.filter(
			([, event]) => event === MESSAGE_RECEIVED_EVENT,
		);
		expect(broadcastCalls.length).toBe(1);
		const [, , payload] = broadcastCalls[0];
		// No message → no direction/body fields. Just the conversation hint so
		// the list view can still refresh.
		expect(payload).toEqual({
			conversationId: "conv-1",
			messageId: null,
		});

		// emitMessageSent must NOT fire when the message is null.
		expect(emitMessageSentMock).not.toHaveBeenCalled();
	}, 10_000);

	it("carries templateName + providerMessageId when the outbound is a template send", async () => {
		const message = makeMessage({
			sendMode: "template",
			templateName: "gbv_estate5_loyalty_a_v1",
			providerMessageId: undefined,
			body: "",
		});
		appendOutboundMessageInSupabaseMock.mockResolvedValueOnce(message);

		const { appendOutboundMessage } = await import("./impl");
		await appendOutboundMessage(
			"conv-1",
			{
				body: "",
				sendMode: "template",
				templateName: "gbv_estate5_loyalty_a_v1",
			} as never,
			"ws-1",
		);

		const [, , payload] = broadcastEventMock.mock.calls.find(
			([, event]) => event === MESSAGE_RECEIVED_EVENT,
		);
		expect(payload).toMatchObject({
			direction: "outbound",
			sendMode: "template",
			templateName: "gbv_estate5_loyalty_a_v1",
			template_name: "gbv_estate5_loyalty_a_v1",
		});
	});
});

describe("createDraftOutboundMessage broadcast payload (BORD-realtime)", () => {
	beforeEach(() => {
		broadcastEventMock.mockReset();
		createDraftOutboundMessageInSupabaseMock.mockReset();
	});

	it("broadcasts a thick draft payload so reviewers see the draft optimistically", async () => {
		const message = makeMessage({
			deliveryStatus: "queued",
			body: "Draft preview",
		});
		createDraftOutboundMessageInSupabaseMock.mockResolvedValueOnce(message);

		const { createDraftOutboundMessage } = await import("./impl");
		await createDraftOutboundMessage("conv-2", { body: message.body }, "ws-1");

		const broadcastCalls = broadcastEventMock.mock.calls.filter(
			([, event]) => event === MESSAGE_RECEIVED_EVENT,
		);
		expect(broadcastCalls.length).toBe(1);
		const [, , payload] = broadcastCalls[0];
		expect(payload).toMatchObject({
			conversationId: "conv-2",
			messageId: message.id,
			id: message.id,
			direction: "outbound",
			body: message.body,
			createdAt: message.createdAt,
			authorLabel: message.authorLabel,
			// Full parity with appendOutboundMessage so the client can dedupe an
			// optimistic local entry against a draft broadcast.
			clientMessageId: message.meta?.clientMessageId,
			client_message_id: message.meta?.clientMessageId,
		});
	});
});
