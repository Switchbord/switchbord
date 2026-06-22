import { beforeEach, describe, expect, it, vi } from "vitest";

const getSettingsMock = vi.hoisted(() => vi.fn());
const runConnectorDraftRunJobMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/database", () => ({
	getGbAgentWorkspaceSettingsFromSupabase: getSettingsMock,
}));

vi.mock("./connector-draft-run-runtime", () => ({
	runConnectorDraftRunJob: runConnectorDraftRunJobMock,
	// runProactiveDraftJob re-parses the synthetic payload before delegating;
	// identity passthrough keeps the test focused on the proactive runtime.
	parseConnectorDraftRunJobPayload: vi.fn((payload: unknown) => payload),
}));

import type { OutboxJob } from "@repo/domain";
import {
	buildProactivePayload,
	parseProactiveDraftJobPayload,
	runProactiveDraftJob,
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
		// BORD-853: shared @repo/domain redactor uses type-specific tokens
		// (richer than the prior single "[redacted]"); assert both kinds caught.
		expect(messages[0]?.body).toContain("[redacted-email]");
		expect(messages[0]?.body).toContain("[redacted-phone]");
	});

<<<<<<< HEAD
	it("bounds the thread to 30 newest visible messages in chronological order", () => {
		const many = Array.from({ length: 80 }, (_, i) =>
=======
	it("bounds the thread to 200 newest visible messages in chronological order", () => {
		const many = Array.from({ length: 250 }, (_, i) =>
>>>>>>> bord-818-proactive-draft
			msg(
				`m${i}`,
				i % 2 === 0 ? "inbound" : "outbound",
				`messaggio ${i}`,
<<<<<<< HEAD
				new Date(Date.UTC(2026, 5, 12, 8, 0, i)).toISOString(),
=======
				new Date(Date.UTC(2026, 5, 12, 0, i)).toISOString(),
>>>>>>> bord-818-proactive-draft
			),
		);
		// Shuffle to prove we re-sort (nested selects carry no order guarantee).
		const shuffled = [...many].reverse();
		const payload = buildProactivePayload({
			...baseInput,
<<<<<<< HEAD
			inboundMessageId: "m79",
=======
			inboundMessageId: "m249",
>>>>>>> bord-818-proactive-draft
			messages: shuffled,
		});
		expect(payload).not.toBeNull();
		const messages = payload?.messages ?? [];
<<<<<<< HEAD
		expect(messages).toHaveLength(30);
		expect(messages[0]?.id).toBe("m50");
		expect(messages[29]?.id).toBe("m79");
	});

	it("keeps the target inbound message even when it falls outside the tail", () => {
		const many = Array.from({ length: 60 }, (_, i) =>
=======
		expect(messages).toHaveLength(200);
		expect(messages[0]?.id).toBe("m50");
		expect(messages[199]?.id).toBe("m249");
	});

	it("keeps the target inbound message even when it falls outside the tail", () => {
		const many = Array.from({ length: 250 }, (_, i) =>
>>>>>>> bord-818-proactive-draft
			msg(
				`m${i}`,
				"inbound",
				`messaggio ${i}`,
<<<<<<< HEAD
				new Date(Date.UTC(2026, 5, 12, 8, 0, i)).toISOString(),
=======
				new Date(Date.UTC(2026, 5, 12, 0, i)).toISOString(),
>>>>>>> bord-818-proactive-draft
			),
		);
		const payload = buildProactivePayload({
			...baseInput,
			inboundMessageId: "m0",
			messages: many,
		});
		expect(payload).not.toBeNull();
		const messages = payload?.messages ?? [];
<<<<<<< HEAD
		expect(messages.length).toBeLessThanOrEqual(30);
=======
		expect(messages.length).toBeLessThanOrEqual(200);
>>>>>>> bord-818-proactive-draft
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
<<<<<<< HEAD
				msg("inbound-1", "inbound", "x".repeat(9000), "2026-06-12T08:00:00Z"),
=======
				msg("inbound-1", "inbound", "msg ".repeat(13000), "2026-06-12T08:00:00Z"),
>>>>>>> bord-818-proactive-draft
			],
		});
		expect(payload).not.toBeNull();
		const messages = payload?.messages ?? [];
<<<<<<< HEAD
		expect(messages[0]?.body.length).toBeLessThanOrEqual(4096);
=======
		expect(messages[0]?.body.length).toBeLessThanOrEqual(50000);
>>>>>>> bord-818-proactive-draft
	});
});

// ── runProactiveDraftJob (BORD-855) ───────────────────────────────────────────

type FakeTableResult = { data: unknown; error: { message: string } | null };

const fakeAdmin = (tables: Record<string, FakeTableResult>) =>
	({
		from: (table: string) => {
			const result = tables[table] ?? { data: null, error: null };
			const chain = {
				select: () => chain,
				eq: () => chain,
				maybeSingle: () => Promise.resolve(result),
			};
			return chain;
		},
		// biome-ignore lint/suspicious/noExplicitAny: fake admin client for tests
	}) as any;

const proactiveJob = (overrides: Partial<OutboxJob> = {}): OutboxJob =>
	({
		id: "job-1",
		workspaceId: "workspace-1",
		jobType: "connector.proactive_draft",
		priority: 55,
		status: "running",
		createdAt: "2026-06-12T08:00:00Z",
		scheduledAt: "2026-06-12T08:00:10Z",
		attemptCount: 1,
		maxAttempts: 3,
		payload: {
			conversationId: "conversation-1",
			inboundMessageId: "inbound-1",
		},
		...overrides,
	}) as OutboxJob;

const enabledSettings = (overrides: Record<string, unknown> = {}) => ({
	workspaceId: "workspace-1",
	enabled: true,
	proactiveDraftEnabled: true,
	proactiveDraftDelaySeconds: 10,
	proactiveDraftLabelFilters: [],
	...overrides,
});

const workspaceWithEndpoint = (endpointUrl: string): FakeTableResult => ({
	data: {
		metadata: {
			integrations: [{ id: "gb-customer-agent", enabled: true, endpointUrl }],
		},
	},
	error: null,
});

const conversationRow = (): FakeTableResult => ({
	data: {
		id: "conversation-1",
		workspace_id: "workspace-1",
		channel_id: "channel-1",
		contacts: {
			id: "contact-1",
			phone_e164: "+393331234567",
			display_name: "Maria",
			locale: "it",
		},
		messages: [
			{
				id: "inbound-1",
				direction: "inbound",
				body: "ciao",
				created_at: "2026-06-12T08:00:00Z",
			},
		],
	},
	error: null,
});

describe("runProactiveDraftJob", () => {
	beforeEach(() => {
		getSettingsMock.mockReset();
		runConnectorDraftRunJobMock.mockReset();
	});

	it("skips when proactive draft is disabled in workspace settings", async () => {
		getSettingsMock.mockResolvedValue(
			enabledSettings({ proactiveDraftEnabled: false }),
		);
		const result = await runProactiveDraftJob({
			job: proactiveJob(),
			admin: fakeAdmin({}),
		});
		expect(result.summary).toContain("proactive draft disabled");
		expect(runConnectorDraftRunJobMock).not.toHaveBeenCalled();
	});

	it("skips when GB-Agent itself is disabled even if proactive flag is on", async () => {
		getSettingsMock.mockResolvedValue(enabledSettings({ enabled: false }));
		const result = await runProactiveDraftJob({
			job: proactiveJob(),
			admin: fakeAdmin({}),
		});
		expect(result.summary).toContain("proactive draft disabled");
		expect(runConnectorDraftRunJobMock).not.toHaveBeenCalled();
	});

	it("skips when no enabled GB-Agent endpoint is configured", async () => {
		getSettingsMock.mockResolvedValue(enabledSettings());
		const result = await runProactiveDraftJob({
			job: proactiveJob(),
			admin: fakeAdmin({
				workspaces: { data: { metadata: { integrations: [] } }, error: null },
			}),
		});
		expect(result.summary).toContain("no configured GB-Agent endpoint");
		expect(runConnectorDraftRunJobMock).not.toHaveBeenCalled();
	});

	it("skips when the conversation cannot be loaded", async () => {
		getSettingsMock.mockResolvedValue(enabledSettings());
		const result = await runProactiveDraftJob({
			job: proactiveJob(),
			admin: fakeAdmin({
				workspaces: workspaceWithEndpoint(
					"https://gb-agent.example.com/api/agent/draft-run",
				),
				conversations: { data: null, error: { message: "boom" } },
			}),
		});
		expect(result.summary).toContain("conversation conversation-1 not found");
		expect(runConnectorDraftRunJobMock).not.toHaveBeenCalled();
	});

	it("skips when the inbound message is no longer in the conversation", async () => {
		getSettingsMock.mockResolvedValue(enabledSettings());
		const conv = conversationRow();
		(conv.data as { messages: unknown[] }).messages = [];
		const result = await runProactiveDraftJob({
			job: proactiveJob(),
			admin: fakeAdmin({
				workspaces: workspaceWithEndpoint(
					"https://gb-agent.example.com/api/agent/draft-run",
				),
				conversations: conv,
			}),
		});
		expect(result.summary).toContain("inbound message inbound-1 not found");
		expect(runConnectorDraftRunJobMock).not.toHaveBeenCalled();
	});

	it("skips gracefully when the stored endpoint URL is invalid", async () => {
		getSettingsMock.mockResolvedValue(enabledSettings());
		const result = await runProactiveDraftJob({
			job: proactiveJob(),
			admin: fakeAdmin({
				workspaces: workspaceWithEndpoint("not a url"),
				conversations: conversationRow(),
			}),
		});
		expect(result.summary).toContain("invalid GB-Agent endpoint URL");
		expect(runConnectorDraftRunJobMock).not.toHaveBeenCalled();
	});

	it("delegates to runConnectorDraftRunJob with a synthetic draft_run job on the happy path", async () => {
		getSettingsMock.mockResolvedValue(enabledSettings());
		runConnectorDraftRunJobMock.mockResolvedValue({
			jobType: "connector.draft_run",
			summary: "created_draft connector=gb-customer-agent",
		});
		const result = await runProactiveDraftJob({
			job: proactiveJob(),
			admin: fakeAdmin({
				workspaces: workspaceWithEndpoint(
					"https://gb-agent.example.com/api/agent/draft-run",
				),
				conversations: conversationRow(),
			}),
		});

		expect(runConnectorDraftRunJobMock).toHaveBeenCalledTimes(1);
		const call = runConnectorDraftRunJobMock.mock.calls[0]?.[0];
		expect(call.job.jobType).toBe("connector.draft_run");
		expect(call.job.workspaceId).toBe("workspace-1");
		expect(call.job.payloadSummary).toBe("proactive:conversation-1:inbound-1");
		expect(call.payload).toMatchObject({
			connectorId: "gb-customer-agent",
			// proactive drafts run GBCA's playground-style generation (parity with the
			// streaming "Draft with me" path), selected by actionId "draft.generate".
			actionId: "draft.generate",
			conversationId: "conversation-1",
			inboundMessageId: "inbound-1",
			endpointUrl: "https://gb-agent.example.com/api/agent/draft-run",
		});
		expect(result.jobType).toBe("connector.proactive_draft");
		expect(result.summary).toBe(
			"connector.proactive_draft → created_draft connector=gb-customer-agent",
		);
	});
});
