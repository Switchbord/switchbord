import { describe, expect, it, vi } from "vitest";

vi.mock("@repo/database", () => ({
	getGbAgentWorkspaceSettingsFromSupabase: vi.fn(),
}));

import type { OutboxJob } from "@repo/domain";
import {
	buildProactivePayload,
	parseProactiveDraftJobPayload,
} from "./proactive-draft-runtime";

const baseInput = {
	workspaceId: "workspace-1",
	conversationId: "conversation-1",
	inboundMessageId: "inbound-1",
	endpointUrl: "https://gb-agent.example.com/api/agent/draft-run",
	contact: {
		id: "contact-1",
		phone_e164: "+393****4567",
		display_name: "Maria",
		locale: "it",
	},
	channelId: "channel-1",
} as const;

const msg = (
	id: string,
	direction: "inbound" | "outbound" | "internal",
	body: string,
	createdAt: string,
) => ({ id, direction, body, created_at: createdAt });

describe("parseProactiveDraftJobPayload", () => {
	it("trims and returns both ids", () => {
		const job = {
			id: "job-1",
			payload: { conversationId: " conv ", inboundMessageId: " msg " },
		} as unknown as OutboxJob;
		expect(parseProactiveDraftJobPayload(job)).toEqual({
			conversationId: "conv",
			inboundMessageId: "msg",
		});
	});

	it("throws when an id is missing", () => {
		const job = {
			id: "job-1",
			payload: { conversationId: "conv" },
		} as unknown as OutboxJob;
		expect(() => parseProactiveDraftJobPayload(job)).toThrow(
			/missing conversationId or inboundMessageId/,
		);
	});
});

describe("buildProactivePayload", () => {
	it("returns null for an invalid endpoint URL instead of throwing", () => {
		const payload = buildProactivePayload({
			...baseInput,
			endpointUrl: "not a url",
			messages: [msg("inbound-1", "inbound", "ciao", "2026-06-12T08:00:00Z")],
		});
		expect(payload).toBeNull();
	});

	it("filters internal messages and redacts emails/phones in bodies", () => {
		const payload = buildProactivePayload({
			...baseInput,
			messages: [
				msg("m1", "internal", "operator note", "2026-06-12T08:00:00Z"),
				msg(
					"inbound-1",
					"inbound",
					"scrivimi a maria@example.com o al +39 333 123 4567",
					"2026-06-12T08:01:00Z",
				),
			],
		});
		expect(payload).not.toBeNull();
		const messages = payload?.messages ?? [];
		expect(messages.map((m) => m.id)).toEqual(["inbound-1"]);
		expect(messages[0]?.body).not.toContain("maria@example.com");
		expect(messages[0]?.body).not.toContain("4567");
		expect(messages[0]?.body).toContain("[redacted]");
	});

	it("bounds the thread to 30 newest visible messages in chronological order", () => {
		const many = Array.from({ length: 80 }, (_, i) =>
			msg(
				`m${i}`,
				i % 2 === 0 ? "inbound" : "outbound",
				`messaggio ${i}`,
				new Date(Date.UTC(2026, 5, 12, 8, 0, i)).toISOString(),
			),
		);
		// Shuffle to prove we re-sort (nested selects carry no order guarantee).
		const shuffled = [...many].reverse();
		const payload = buildProactivePayload({
			...baseInput,
			inboundMessageId: "m79",
			messages: shuffled,
		});
		expect(payload).not.toBeNull();
		const messages = payload?.messages ?? [];
		expect(messages).toHaveLength(30);
		expect(messages[0]?.id).toBe("m50");
		expect(messages[29]?.id).toBe("m79");
	});

	it("keeps the target inbound message even when it falls outside the tail", () => {
		const many = Array.from({ length: 60 }, (_, i) =>
			msg(
				`m${i}`,
				"inbound",
				`messaggio ${i}`,
				new Date(Date.UTC(2026, 5, 12, 8, 0, i)).toISOString(),
			),
		);
		const payload = buildProactivePayload({
			...baseInput,
			inboundMessageId: "m0",
			messages: many,
		});
		expect(payload).not.toBeNull();
		const messages = payload?.messages ?? [];
		expect(messages.length).toBeLessThanOrEqual(30);
		expect(messages.some((m) => m.id === "m0")).toBe(true);
	});

	it("masks the contact phone and computes it once", () => {
		const payload = buildProactivePayload({
			...baseInput,
			messages: [msg("inbound-1", "inbound", "ciao", "2026-06-12T08:00:00Z")],
		});
		expect(payload).not.toBeNull();
		const contact = payload?.contact;
		expect(contact?.phoneE164Redacted).toBeDefined();
		expect(contact?.phoneE164Redacted).not.toContain("3331234");
	});

	it("truncates oversized bodies to the connector limit", () => {
		const payload = buildProactivePayload({
			...baseInput,
			messages: [
				msg("inbound-1", "inbound", "x".repeat(9000), "2026-06-12T08:00:00Z"),
			],
		});
		expect(payload).not.toBeNull();
		const messages = payload?.messages ?? [];
		expect(messages[0]?.body.length).toBeLessThanOrEqual(4096);
	});
});
