import { beforeEach, describe, expect, it, vi } from "vitest";

const getSettingsMock = vi.hoisted(() => vi.fn());
const runConnectorDraftRunJobMock = vi.hoisted(() => vi.fn());
const acceptAutoSendMock = vi.hoisted(() => vi.fn());
const hasRecentHumanReplyMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/database", () => ({
	getGbAgentWorkspaceSettingsFromSupabase: getSettingsMock,
	acceptProactiveDraftForAutoSendInSupabase: acceptAutoSendMock,
	hasRecentHumanReplyInSupabase: hasRecentHumanReplyMock,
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
	isProactiveAutoSendEnabled,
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
			// Legacy jobs (queued before the flow-completion trigger shipped)
			// carry no triggerReason — parser defaults to all_inbound, which
			// does not auto-send unless YOLO mode is explicitly enabled.
			triggerReason: "all_inbound",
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

	it("accepts the website_widget trigger reason without downgrading it", () => {
		const job = {
			id: "job-1",
			payload: {
				conversationId: "conv",
				inboundMessageId: "msg",
				triggerReason: "website_widget",
			},
		} as unknown as OutboxJob;
		expect(parseProactiveDraftJobPayload(job)).toEqual({
			conversationId: "conv",
			inboundMessageId: "msg",
			triggerReason: "website_widget",
		});
	});

	it("downgrades unknown trigger reasons to all_inbound", () => {
		const job = {
			id: "job-1",
			payload: {
				conversationId: "conv",
				inboundMessageId: "msg",
				triggerReason: "totally_new_reason",
			},
		} as unknown as OutboxJob;
		expect(parseProactiveDraftJobPayload(job).triggerReason).toBe(
			"all_inbound",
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

	it("filters internal messages but preserves visible message bodies for Draft-with-me parity", () => {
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
		expect(messages[0]?.body).toContain("maria@example.com");
		expect(messages[0]?.body).toContain("+39 333 123 4567");
	});

	it("keeps the legacy redaction mode available for non-generate callers", () => {
		const payload = buildProactivePayload({
			...baseInput,
			redactionMode: "redacted",
			messages: [
				msg(
					"inbound-1",
					"inbound",
					"scrivimi a maria@example.com o al +39 333 123 4567",
					"2026-06-12T08:01:00Z",
				),
			],
		});
		expect(payload).not.toBeNull();
		expect(payload?.messages[0]?.body).toContain("[redacted-email]");
		expect(payload?.messages[0]?.body).toContain("[redacted-phone]");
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

	it("threads channelProvider website_widget into the connector payload", () => {
		const payload = buildProactivePayload({
			...baseInput,
			channelProvider: "website_widget",
			messages: [msg("inbound-1", "inbound", "ciao", "2026-06-12T08:00:00Z")],
		});
		expect(payload).not.toBeNull();
		expect(payload?.channelProvider).toBe("website_widget");
	});

	it("omits channelProvider for non-widget conversations (legacy whatsapp default)", () => {
		const payload = buildProactivePayload({
			...baseInput,
			channelProvider: "meta_whatsapp_cloud",
			messages: [msg("inbound-1", "inbound", "ciao", "2026-06-12T08:00:00Z")],
		});
		expect(payload).not.toBeNull();
		expect(payload?.channelProvider).toBeUndefined();
	});

	// ── Soft-end (PR B): context.automation propagation ──────────────────────

	it.each([
		["continuation", true],
		["flow_completion", false],
		["keyword", false],
		["all_inbound", false],
		["website_widget", false],
	] as const)("emits automation metadata for triggerReason %s with autonomousContinuation=%s", (triggerReason, autonomousContinuation) => {
		const payload = buildProactivePayload({
			...baseInput,
			triggerReason,
			messages: [msg("inbound-1", "inbound", "ciao", "2026-06-12T08:00:00Z")],
		});
		expect(payload).not.toBeNull();
		expect(
			(payload?.context as { automation?: unknown } | undefined)?.automation,
		).toEqual({ triggerReason, autonomousContinuation });
	});

	it("omits automation entirely when no triggerReason is supplied", () => {
		const payload = buildProactivePayload({
			...baseInput,
			messages: [msg("inbound-1", "inbound", "ciao", "2026-06-12T08:00:00Z")],
		});
		expect(payload).not.toBeNull();
		expect(
			(payload?.context as { automation?: unknown } | undefined)?.automation,
		).toBeUndefined();
	});

	it("does not derive autonomousContinuation from the auto-send depth cap", () => {
		// Depth eligibility and trigger reason are different facts: a deep chain
		// started by a Flow completion is still NOT a continuation leg.
		const payload = buildProactivePayload({
			...baseInput,
			triggerReason: "flow_completion",
			messages: [msg("inbound-1", "inbound", "ciao", "2026-06-12T08:00:00Z")],
		});
		expect(
			(
				payload?.context as
					| { automation?: { autonomousContinuation?: boolean } }
					| undefined
			)?.automation?.autonomousContinuation,
		).toBe(false);
	});
});

// ── runProactiveDraftJob (BORD-855) ───────────────────────────────────────────

type FakeTableResult = { data: unknown; error: { message: string } | null };

// Real column lists for the tables this runtime queries, mirroring the
// production schema (see supabase/migrations). Used by fakeAdmin to
// reproduce Supabase/PostgREST's actual behaviour of erroring on a
// nonexistent column instead of silently ignoring it — this is how the
// 2026-07-02 `contacts_1.display_name does not exist` production incident
// (a select clause referencing a column contacts never had) slipped past
// this test file: the old fake blindly returned fixture data regardless of
// what was selected.
const REAL_COLUMNS: Record<string, readonly string[]> = {
	contacts: [
		"id",
		"phone_e164",
		"name",
		"locale",
		"email",
		"subscriber_status",
		"consent_state",
	],
};

const validateSelectAgainstRealSchema = (clause: string) => {
	// Only validates the embedded contacts(...) columns referenced from the
	// conversations select — the one join this runtime performs against a
	// table with a known real column list above.
	const match = clause.match(/contacts\(([^)]*)\)/);
	if (!match) return null;
	const requested = match[1].split(",").map((c) => c.trim());
	const unknown = requested.filter((c) => !REAL_COLUMNS.contacts.includes(c));
	if (unknown.length > 0) {
		return `column contacts_1.${unknown[0]} does not exist`;
	}
	return null;
};

const fakeAdmin = (tables: Record<string, FakeTableResult>) =>
	({
		from: (table: string) => {
			const result = tables[table] ?? { data: null, error: null };
			let lastSelectClause = "*";
			const chain = {
				select: (clause = "*") => {
					lastSelectClause = clause;
					return chain;
				},
				eq: () => chain,
				maybeSingle: () => {
					const schemaError = validateSelectAgainstRealSchema(lastSelectClause);
					if (schemaError) {
						return Promise.resolve({
							data: null,
							error: { message: schemaError },
						});
					}
					return Promise.resolve(result);
				},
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
	proactiveDraftSuppressAfterHumanReplyMinutes: 10,
	// BORD-922: the proactive runtime reads the per-workspace generation
	// timeout from settings. Default 300s (5 min) matches
	// PROACTIVE_DRAFT_GENERATION_TIMEOUT_DEFAULT_SECONDS in @repo/domain.
	proactiveDraftGenerationTimeoutSeconds: 300,
	proactiveDraftGenerationMaxRetries: 3,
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
		hasRecentHumanReplyMock.mockReset();
		// Default: no recent human reply → suppression never fires unless a test
		// opts in. Keeps the existing happy-path/skip tests unaffected.
		hasRecentHumanReplyMock.mockResolvedValue(false);
	});

	it("skips (no generation) when a human replied within the suppression window", async () => {
		getSettingsMock.mockResolvedValue(enabledSettings());
		hasRecentHumanReplyMock.mockResolvedValue(true);
		const result = await runProactiveDraftJob({
			job: proactiveJob(),
			admin: fakeAdmin({
				workspaces: workspaceWithEndpoint(
					"https://gb-agent.example.com/api/agent/draft-run",
				),
				conversations: conversationRow(),
			}),
		});
		expect(result.summary).toContain("suppression window");
		expect(runConnectorDraftRunJobMock).not.toHaveBeenCalled();
		// The gate must run BEFORE the endpoint/conversation load work.
		expect(hasRecentHumanReplyMock).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				workspaceId: "workspace-1",
				conversationId: "conversation-1",
				windowMinutes: 10,
			}),
		);
	});

	it("skips when robot is paused indefinitely on the conversation", async () => {
		getSettingsMock.mockResolvedValue(enabledSettings());
		const conv = conversationRow();
		(conv.data as { robot_paused_until?: string }).robot_paused_until =
			"infinity";
		const result = await runProactiveDraftJob({
			job: proactiveJob(),
			admin: fakeAdmin({
				workspaces: workspaceWithEndpoint(
					"https://gb-agent.example.com/api/agent/draft-run",
				),
				conversations: conv,
			}),
		});
		expect(result.summary).toContain("robot paused");
		expect(result.summary).toContain("infinity");
		expect(runConnectorDraftRunJobMock).not.toHaveBeenCalled();
	});

	it("skips when robot is paused until a future ISO timestamp", async () => {
		getSettingsMock.mockResolvedValue(enabledSettings());
		const future = new Date(Date.now() + 30 * 60_000).toISOString();
		const conv = conversationRow();
		(conv.data as { robot_paused_until?: string }).robot_paused_until = future;
		const result = await runProactiveDraftJob({
			job: proactiveJob(),
			admin: fakeAdmin({
				workspaces: workspaceWithEndpoint(
					"https://gb-agent.example.com/api/agent/draft-run",
				),
				conversations: conv,
			}),
		});
		expect(result.summary).toContain("robot paused");
		expect(runConnectorDraftRunJobMock).not.toHaveBeenCalled();
	});

	it("does not skip for an expired robot pause timestamp", async () => {
		getSettingsMock.mockResolvedValue(enabledSettings());
		runConnectorDraftRunJobMock.mockResolvedValue({
			jobType: "connector.draft_run",
			summary: "created_draft connector=gb-customer-agent",
		});
		const past = new Date(Date.now() - 60_000).toISOString();
		const conv = conversationRow();
		(conv.data as { robot_paused_until?: string | null }).robot_paused_until =
			past;
		const result = await runProactiveDraftJob({
			job: proactiveJob(),
			admin: fakeAdmin({
				workspaces: workspaceWithEndpoint(
					"https://gb-agent.example.com/api/agent/draft-run",
				),
				conversations: conv,
			}),
		});
		expect(runConnectorDraftRunJobMock).toHaveBeenCalledTimes(1);
		expect(result.summary).not.toContain("robot paused");
	});

	it("still generates when the suppression check throws (degrades open)", async () => {
		getSettingsMock.mockResolvedValue(enabledSettings());
		hasRecentHumanReplyMock.mockRejectedValue(new Error("db down"));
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
		expect(result.summary).not.toContain("suppression window");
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
		// BORD-922: the proactive runtime passes the workspace's
		// per-call generation timeout (default 300s) to the connector runtime
		// so a stuck GBCA call can never hold the violet cell open beyond
		// (timeoutMs × (retries + 1)) + grace.
		expect(call.timeoutMs).toBe(5 * 60_000);
		expect(result.jobType).toBe("connector.proactive_draft");
		expect(result.summary).toBe(
			"connector.proactive_draft → created_draft connector=gb-customer-agent",
		);
	});

	// ── Soft-end (PR B): automation metadata reaches the connector runtime ────

	it.each([
		["continuation", true],
		["flow_completion", false],
		["keyword", false],
		["all_inbound", false],
		["website_widget", false],
	] as const)("forwards automation { %s, %s } into the synthetic connector.draft_run payload", async (triggerReason, autonomousContinuation) => {
		getSettingsMock.mockResolvedValue(enabledSettings());
		runConnectorDraftRunJobMock.mockResolvedValue({
			jobType: "connector.draft_run",
			summary: "created_draft connector=gb-customer-agent",
		});
		await runProactiveDraftJob({
			job: proactiveJob({
				payload: {
					conversationId: "conversation-1",
					inboundMessageId: "inbound-1",
					triggerReason,
				},
			}),
			admin: fakeAdmin({
				workspaces: workspaceWithEndpoint(
					"https://gb-agent.example.com/api/agent/draft-run",
				),
				conversations: conversationRow(),
			}),
		});

		const call = runConnectorDraftRunJobMock.mock.calls[0]?.[0];
		// The payload handed to the connector runtime is the parsed one — i.e.
		// this also proves parseConnectorDraftRunJobPayload/parseContext did not
		// drop the block on the way through the allowlist parser.
		expect(call.payload.context.automation).toEqual({
			triggerReason,
			autonomousContinuation,
		});
	});

	it("defaults a legacy job with no triggerReason to all_inbound automation", async () => {
		getSettingsMock.mockResolvedValue(enabledSettings());
		runConnectorDraftRunJobMock.mockResolvedValue({
			jobType: "connector.draft_run",
			summary: "created_draft connector=gb-customer-agent",
		});
		await runProactiveDraftJob({
			job: proactiveJob({
				payload: {
					conversationId: "conversation-1",
					inboundMessageId: "inbound-1",
				},
			}),
			admin: fakeAdmin({
				workspaces: workspaceWithEndpoint(
					"https://gb-agent.example.com/api/agent/draft-run",
				),
				conversations: conversationRow(),
			}),
		});

		const call = runConnectorDraftRunJobMock.mock.calls[0]?.[0];
		expect(call.payload.context.automation).toEqual({
			triggerReason: "all_inbound",
			autonomousContinuation: false,
		});
	});
});

// ── Auto-send-first gates ────────────────────────────────────────────────────

describe("isProactiveAutoSendEnabled", () => {
	it("is enabled when the env var is absent (ships active)", () => {
		expect(isProactiveAutoSendEnabled({})).toBe(true);
	});

	it("is enabled for any value other than the literal 'false'", () => {
		expect(
			isProactiveAutoSendEnabled({
				GB_AGENT_PROACTIVE_AUTO_SEND_ENABLED: "1",
			}),
		).toBe(true);
		expect(
			isProactiveAutoSendEnabled({
				GB_AGENT_PROACTIVE_AUTO_SEND_ENABLED: "",
			}),
		).toBe(true);
	});

	it("is disabled only by the literal string 'false'", () => {
		expect(
			isProactiveAutoSendEnabled({
				GB_AGENT_PROACTIVE_AUTO_SEND_ENABLED: "false",
			}),
		).toBe(false);
	});
});

describe("auto-send-first via runProactiveDraftJob", () => {
	// Richer fake admin: per-table override queues let the gate queries
	// (message_drafts / messages) return scripted rows in call order while the
	// conversation load keeps working. The chain resolves like a Supabase
	// thenable both via maybeSingle() and via await (limit-only gate queries).
	const gateAdmin = (input: {
		readonly workspaces: FakeTableResult;
		readonly conversations: FakeTableResult;
		/** Shifted per message_drafts query, in execution order. */
		readonly messageDraftResults: FakeTableResult[];
		/** Shifted per messages query. */
		readonly messageResults?: FakeTableResult[];
		/** Fresh per-widget settings read for website_widget triggers. */
		readonly websiteWidgetChannels?: FakeTableResult;
	}) => {
		const draftQueue = [...input.messageDraftResults];
		const messageQueue = [
			triggerMessageResult,
			...(input.messageResults ?? []),
		];
		const orderCalls: Array<{ table: string; column: string }> = [];
		const gteCalls: Array<{ table: string; column: string; value: string }> =
			[];
		const ltCalls: Array<{ table: string; column: string; value: string }> = [];
		return {
			orderCalls,
			gteCalls,
			ltCalls,
			from: (table: string) => {
				let result: FakeTableResult = { data: null, error: null };
				if (table === "workspaces") result = input.workspaces;
				else if (table === "conversations") result = input.conversations;
				else if (table === "website_widget_channels")
					result = input.websiteWidgetChannels ?? { data: [], error: null };
				else if (table === "message_drafts")
					result = draftQueue.shift() ?? { data: [], error: null };
				else if (table === "messages")
					result = messageQueue.shift() ?? { data: [], error: null };
				const chain = {
					select: () => chain,
					eq: () => chain,
					gte: (column: string, value: string) => {
						gteCalls.push({ table, column, value });
						return chain;
					},
					lt: (column: string, value: string) => {
						ltCalls.push({ table, column, value });
						return chain;
					},
					not: () => chain,
					limit: () => chain,
					order: (column: string) => {
						orderCalls.push({ table, column });
						// Production message_drafts has proposed_at, not created_at. Make
						// the fake reject the bad column so the live auto-send miss from
						// conversation 6c3c9e6d cannot regress silently.
						if (table === "message_drafts" && column === "created_at") {
							result = {
								data: null,
								error: {
									message: "column message_drafts.created_at does not exist",
								},
							};
						}
						return chain;
					},
					update: () => chain,
					maybeSingle: () => Promise.resolve(result),
					// biome-ignore lint/suspicious/noThenProperty: intentional thenable — mimics Supabase's awaitable query builder for limit-only gate queries
					then: (
						resolve: (value: FakeTableResult) => unknown,
						reject?: (reason: unknown) => unknown,
					) => Promise.resolve(result).then(resolve, reject),
				};
				return chain;
			},
			// biome-ignore lint/suspicious/noExplicitAny: fake admin client for tests
		} as any;
	};

	const autoSendSettings = (overrides: Record<string, unknown> = {}) =>
		enabledSettings({
			proactiveDraftTriggerMode: "flow_completion",
			proactiveDraftTriggerKeywords: ["sent"],
			proactiveDraftAutoSendFirst: true,
			proactiveDraftAutoSendAllInbound: false,
			proactiveDraftAutoSendMaxDepth: 1,
			...overrides,
		});

	const flowJob = () =>
		proactiveJob({
			payload: {
				conversationId: "conversation-1",
				inboundMessageId: "inbound-1",
				triggerReason: "flow_completion",
			},
		} as Partial<OutboxJob>);

	const happyDraftRun = () => {
		runConnectorDraftRunJobMock.mockResolvedValue({
			jobType: "connector.draft_run",
			summary: "created_draft connector=gb-customer-agent",
		});
	};

	const pendingSendableDraft: FakeTableResult = {
		data: [
			{
				id: "draft-1",
				route: "draft_reply",
				status: "pending",
				content: "Ciao, ecco il preventivo aggiornato.",
				proposed_at: "2026-07-04T12:53:23.609Z",
			},
		],
		error: null,
	};
	const triggerMessageResult: FakeTableResult = {
		data: [
			{
				id: "inbound-1",
				created_at: "2026-07-04T12:53:00.000Z",
			},
		],
		error: null,
	};
	const emptyRows: FakeTableResult = { data: [], error: null };
	const priorAutoSentRows: FakeTableResult = {
		data: [
			{
				id: "prior-auto",
				proposed_at: "2026-07-04T12:52:00.000Z",
				metadata: { autoSendReason: "flow_completion" },
			},
		],
		error: null,
	};

	beforeEach(() => {
		acceptAutoSendMock.mockReset();
		delete process.env.GB_AGENT_PROACTIVE_AUTO_SEND_ENABLED;
	});

	it("auto-sends the first flow-triggered draft when every gate passes", async () => {
		getSettingsMock.mockResolvedValue(autoSendSettings());
		happyDraftRun();
		acceptAutoSendMock.mockResolvedValue({
			accepted: true,
			messageId: "msg-out-1",
			reason: null,
		});
		const admin = gateAdmin({
			workspaces: workspaceWithEndpoint(
				"https://gb-agent.example.com/api/agent/draft-run",
			),
			conversations: conversationRow(),
			// gate order: trigger message → prior autoSent → prior accepted → human outbound → sendable draft
			messageDraftResults: [emptyRows, emptyRows, pendingSendableDraft],
			messageResults: [emptyRows],
		});
		const result = await runProactiveDraftJob({
			job: flowJob(),
			admin,
		});
		expect(admin.orderCalls).toContainEqual({
			table: "message_drafts",
			column: "proposed_at",
		});
		expect(admin.gteCalls).toEqual(
			expect.arrayContaining([
				{
					table: "message_drafts",
					column: "proposed_at",
					value: "2026-07-04T12:53:00.000Z",
				},
				{
					table: "messages",
					column: "created_at",
					value: "2026-07-04T12:53:00.000Z",
				},
			]),
		);
		expect(acceptAutoSendMock).toHaveBeenCalledTimes(1);
		expect(acceptAutoSendMock.mock.calls[0]?.[1]).toMatchObject({
			workspaceId: "workspace-1",
			conversationId: "conversation-1",
			draftId: "draft-1",
			authorLabel: "GB Agent",
			autoSendReason: "flow_completion",
		});
		expect(result.summary).toContain("[auto-sent draft=draft-1]");
	});

	it("auto-sends a continuation reply when prior autonomous depth is below the configured cap", async () => {
		getSettingsMock.mockResolvedValue(
			autoSendSettings({ proactiveDraftAutoSendMaxDepth: 2 }),
		);
		happyDraftRun();
		acceptAutoSendMock.mockResolvedValue({
			accepted: true,
			messageId: "msg-out-2",
			reason: null,
		});
		const admin = gateAdmin({
			workspaces: workspaceWithEndpoint(
				"https://gb-agent.example.com/api/agent/draft-run",
			),
			conversations: conversationRow(),
			messageDraftResults: [
				emptyRows,
				emptyRows,
				pendingSendableDraft,
				priorAutoSentRows,
				priorAutoSentRows,
			],
			messageResults: [emptyRows, emptyRows],
		});

		const result = await runProactiveDraftJob({
			job: proactiveJob({
				payload: {
					conversationId: "conversation-1",
					inboundMessageId: "inbound-1",
					triggerReason: "continuation",
				},
			}),
			admin,
		});

		expect(acceptAutoSendMock).toHaveBeenCalledTimes(1);
		expect(acceptAutoSendMock.mock.calls[0]?.[1]).toMatchObject({
			draftId: "draft-1",
			autoSendReason: "continuation",
		});
		expect(admin.ltCalls).toEqual(
			expect.arrayContaining([
				{
					table: "message_drafts",
					column: "proposed_at",
					value: "2026-07-04T12:53:00.000Z",
				},
			]),
		);
		expect(result.summary).toContain("[auto-sent draft=draft-1]");
	});

	it("keeps continuation replies draft-only once the configured autonomous depth is reached", async () => {
		getSettingsMock.mockResolvedValue(
			autoSendSettings({ proactiveDraftAutoSendMaxDepth: 1 }),
		);
		happyDraftRun();
		const result = await runProactiveDraftJob({
			job: proactiveJob({
				payload: {
					conversationId: "conversation-1",
					inboundMessageId: "inbound-1",
					triggerReason: "continuation",
				},
			}),
			admin: gateAdmin({
				workspaces: workspaceWithEndpoint(
					"https://gb-agent.example.com/api/agent/draft-run",
				),
				conversations: conversationRow(),
				messageDraftResults: [
					emptyRows,
					emptyRows,
					pendingSendableDraft,
					priorAutoSentRows,
					priorAutoSentRows,
				],
				messageResults: [emptyRows, emptyRows],
			}),
		});

		expect(acceptAutoSendMock).not.toHaveBeenCalled();
		expect(result.summary).not.toContain("auto-sent");
	});

	it("keeps all_inbound trigger reason draft-only when YOLO mode is off", async () => {
		getSettingsMock.mockResolvedValue(autoSendSettings());
		happyDraftRun();
		const result = await runProactiveDraftJob({
			job: proactiveJob(), // legacy payload — defaults to all_inbound
			admin: gateAdmin({
				workspaces: workspaceWithEndpoint(
					"https://gb-agent.example.com/api/agent/draft-run",
				),
				conversations: conversationRow(),
				messageDraftResults: [emptyRows, emptyRows, pendingSendableDraft],
			}),
		});
		expect(acceptAutoSendMock).not.toHaveBeenCalled();
		expect(result.summary).not.toContain("auto-sent");
	});

	it("auto-sends all_inbound drafts only when YOLO mode is enabled", async () => {
		getSettingsMock.mockResolvedValue(
			autoSendSettings({
				proactiveDraftTriggerMode: "all_inbound",
				proactiveDraftAutoSendAllInbound: true,
			}),
		);
		happyDraftRun();
		acceptAutoSendMock.mockResolvedValue({
			accepted: true,
			messageId: "msg-out-yolo",
			reason: null,
		});

		const result = await runProactiveDraftJob({
			job: proactiveJob(), // legacy payload defaults to all_inbound
			admin: gateAdmin({
				workspaces: workspaceWithEndpoint(
					"https://gb-agent.example.com/api/agent/draft-run",
				),
				conversations: conversationRow(),
				messageDraftResults: [emptyRows, emptyRows, pendingSendableDraft],
				messageResults: [emptyRows],
			}),
		});

		expect(acceptAutoSendMock).toHaveBeenCalledTimes(1);
		expect(acceptAutoSendMock.mock.calls[0]?.[1]).toMatchObject({
			draftId: "draft-1",
			autoSendReason: "all_inbound",
		});
		expect(result.summary).toContain("[auto-sent draft=draft-1]");
	});

	it("never auto-sends when the workspace toggle is off", async () => {
		getSettingsMock.mockResolvedValue(
			enabledSettings({
				proactiveDraftTriggerMode: "flow_completion",
				proactiveDraftAutoSendFirst: false,
			}),
		);
		happyDraftRun();
		const result = await runProactiveDraftJob({
			job: flowJob(),
			admin: gateAdmin({
				workspaces: workspaceWithEndpoint(
					"https://gb-agent.example.com/api/agent/draft-run",
				),
				conversations: conversationRow(),
				messageDraftResults: [emptyRows, emptyRows, pendingSendableDraft],
			}),
		});
		expect(acceptAutoSendMock).not.toHaveBeenCalled();
		expect(result.summary).not.toContain("auto-sent");
	});

	it("never auto-sends when the env kill switch is 'false'", async () => {
		process.env.GB_AGENT_PROACTIVE_AUTO_SEND_ENABLED = "false";
		getSettingsMock.mockResolvedValue(autoSendSettings());
		happyDraftRun();
		const result = await runProactiveDraftJob({
			job: flowJob(),
			admin: gateAdmin({
				workspaces: workspaceWithEndpoint(
					"https://gb-agent.example.com/api/agent/draft-run",
				),
				conversations: conversationRow(),
				messageDraftResults: [emptyRows, emptyRows, pendingSendableDraft],
			}),
		});
		expect(acceptAutoSendMock).not.toHaveBeenCalled();
		expect(result.summary).not.toContain("auto-sent");
	});

	it("skips when a prior autoSent draft exists (subsequent replies are draft-only)", async () => {
		getSettingsMock.mockResolvedValue(autoSendSettings());
		happyDraftRun();
		const result = await runProactiveDraftJob({
			job: flowJob(),
			admin: gateAdmin({
				workspaces: workspaceWithEndpoint(
					"https://gb-agent.example.com/api/agent/draft-run",
				),
				conversations: conversationRow(),
				messageDraftResults: [
					{ data: [{ id: "old-auto" }], error: null }, // prior autoSent
				],
			}),
		});
		expect(acceptAutoSendMock).not.toHaveBeenCalled();
		expect(result.summary).not.toContain("auto-sent");
	});

	it("skips when a human already engaged (accepted draft exists)", async () => {
		getSettingsMock.mockResolvedValue(autoSendSettings());
		happyDraftRun();
		const result = await runProactiveDraftJob({
			job: flowJob(),
			admin: gateAdmin({
				workspaces: workspaceWithEndpoint(
					"https://gb-agent.example.com/api/agent/draft-run",
				),
				conversations: conversationRow(),
				messageDraftResults: [
					emptyRows,
					{ data: [{ id: "accepted-1" }], error: null }, // prior accepted
				],
			}),
		});
		expect(acceptAutoSendMock).not.toHaveBeenCalled();
		expect(result.summary).not.toContain("auto-sent");
	});

	it("skips when a human sent an outbound message via the composer", async () => {
		getSettingsMock.mockResolvedValue(autoSendSettings());
		happyDraftRun();
		const result = await runProactiveDraftJob({
			job: flowJob(),
			admin: gateAdmin({
				workspaces: workspaceWithEndpoint(
					"https://gb-agent.example.com/api/agent/draft-run",
				),
				conversations: conversationRow(),
				messageDraftResults: [emptyRows, emptyRows],
				messageResults: [{ data: [{ id: "human-msg" }], error: null }],
			}),
		});
		expect(acceptAutoSendMock).not.toHaveBeenCalled();
		expect(result.summary).not.toContain("auto-sent");
	});

	it("delegates duplicate-race handling to the accept RPC so the draft can be settled", async () => {
		getSettingsMock.mockResolvedValue(autoSendSettings());
		happyDraftRun();
		acceptAutoSendMock.mockResolvedValue({
			accepted: false,
			messageId: null,
			reason: "send_blocked:duplicate_outbound_already_sent",
		});
		const result = await runProactiveDraftJob({
			job: flowJob(),
			admin: gateAdmin({
				workspaces: workspaceWithEndpoint(
					"https://gb-agent.example.com/api/agent/draft-run",
				),
				conversations: conversationRow(),
				messageDraftResults: [emptyRows, emptyRows, pendingSendableDraft],
				messageResults: [emptyRows],
			}),
		});
		expect(acceptAutoSendMock).toHaveBeenCalledTimes(1);
		expect(result.summary).toContain(
			"auto-send skipped: send_blocked:duplicate_outbound_already_sent",
		);
	});

	it("skips when the run produced a human_review (non-sendable) draft", async () => {
		getSettingsMock.mockResolvedValue(autoSendSettings());
		happyDraftRun();
		const result = await runProactiveDraftJob({
			job: flowJob(),
			admin: gateAdmin({
				workspaces: workspaceWithEndpoint(
					"https://gb-agent.example.com/api/agent/draft-run",
				),
				conversations: conversationRow(),
				messageDraftResults: [
					emptyRows,
					emptyRows,
					{
						data: [
							{ id: "draft-hr", route: "human_review", status: "pending" },
						],
						error: null,
					},
				],
				messageResults: [emptyRows],
			}),
		});
		expect(acceptAutoSendMock).not.toHaveBeenCalled();
		expect(result.summary).not.toContain("auto-sent");
	});

	it("degrades to draft-only when the accept RPC fails — job stays successful", async () => {
		getSettingsMock.mockResolvedValue(autoSendSettings());
		happyDraftRun();
		acceptAutoSendMock.mockRejectedValue(new Error("rpc unavailable"));
		const result = await runProactiveDraftJob({
			job: flowJob(),
			admin: gateAdmin({
				workspaces: workspaceWithEndpoint(
					"https://gb-agent.example.com/api/agent/draft-run",
				),
				conversations: conversationRow(),
				messageDraftResults: [emptyRows, emptyRows, pendingSendableDraft],
				messageResults: [emptyRows],
			}),
		});
		// Job did NOT throw; summary records the degradation.
		expect(result.summary).toContain("auto-send failed: draft left pending");
	});

	// ── website_widget trigger (per-widget aiMode gating) ─────────────────────

	const widgetJob = () =>
		proactiveJob({
			payload: {
				conversationId: "conversation-1",
				inboundMessageId: "inbound-1",
				triggerReason: "website_widget",
			},
		} as Partial<OutboxJob>);

	const widgetSettingsRow = (aiMode: unknown): FakeTableResult => ({
		data: [{ settings: { aiMode } }],
		error: null,
	});

	it("auto-sends a widget-triggered draft when the widget aiMode is auto_send", async () => {
		getSettingsMock.mockResolvedValue(autoSendSettings());
		happyDraftRun();
		acceptAutoSendMock.mockResolvedValue({
			accepted: true,
			messageId: "msg-out-widget",
			reason: null,
		});
		const widgetConv = conversationRow();
		(widgetConv.data as Record<string, unknown>).channels = {
			provider: "website_widget",
		};
		const result = await runProactiveDraftJob({
			job: widgetJob(),
			admin: gateAdmin({
				workspaces: workspaceWithEndpoint(
					"https://gb-agent.example.com/api/agent/draft-run",
				),
				conversations: widgetConv,
				websiteWidgetChannels: widgetSettingsRow("auto_send"),
				messageDraftResults: [emptyRows, emptyRows, pendingSendableDraft],
				messageResults: [emptyRows],
			}),
		});
		// The delegated connector payload carries the real channel provider so
		// buildRequest maps the conversation to channel.provider 'web'.
		expect(
			runConnectorDraftRunJobMock.mock.calls.at(-1)?.[0]?.payload,
		).toMatchObject({ channelProvider: "website_widget" });
		expect(acceptAutoSendMock).toHaveBeenCalledTimes(1);
		expect(acceptAutoSendMock.mock.calls[0]?.[1]).toMatchObject({
			workspaceId: "workspace-1",
			conversationId: "conversation-1",
			draftId: "draft-1",
			authorLabel: "GB Agent",
			autoSendReason: "website_widget",
		});
		expect(result.summary).toContain("[auto-sent draft=draft-1]");
	});

	it("auto-sends for widget triggers even when proactiveDraftAutoSendFirst is false (gate a bypass)", async () => {
		// The WhatsApp workspace toggle must NOT control the widget path — the
		// per-widget aiMode is the sole opt-in authority.
		getSettingsMock.mockResolvedValue(
			autoSendSettings({ proactiveDraftAutoSendFirst: false }),
		);
		happyDraftRun();
		acceptAutoSendMock.mockResolvedValue({
			accepted: true,
			messageId: "msg-out-widget",
			reason: null,
		});
		const result = await runProactiveDraftJob({
			job: widgetJob(),
			admin: gateAdmin({
				workspaces: workspaceWithEndpoint(
					"https://gb-agent.example.com/api/agent/draft-run",
				),
				conversations: conversationRow(),
				websiteWidgetChannels: widgetSettingsRow("auto_send"),
				messageDraftResults: [emptyRows, emptyRows, pendingSendableDraft],
				messageResults: [emptyRows],
			}),
		});
		expect(acceptAutoSendMock).toHaveBeenCalledTimes(1);
		expect(acceptAutoSendMock.mock.calls[0]?.[1]).toMatchObject({
			autoSendReason: "website_widget",
		});
		expect(result.summary).toContain("[auto-sent draft=draft-1]");
	});

	it.each([
		["draft"],
		["off"],
	])("keeps widget-triggered drafts pending when the widget aiMode is %s", async (aiMode) => {
		getSettingsMock.mockResolvedValue(autoSendSettings());
		happyDraftRun();
		const result = await runProactiveDraftJob({
			job: widgetJob(),
			admin: gateAdmin({
				workspaces: workspaceWithEndpoint(
					"https://gb-agent.example.com/api/agent/draft-run",
				),
				conversations: conversationRow(),
				websiteWidgetChannels: widgetSettingsRow(aiMode),
				messageDraftResults: [emptyRows, emptyRows, pendingSendableDraft],
				messageResults: [emptyRows],
			}),
		});
		expect(acceptAutoSendMock).not.toHaveBeenCalled();
		expect(result.summary).not.toContain("auto-sent");
	});

	it("fails closed when the widget settings row is missing", async () => {
		getSettingsMock.mockResolvedValue(autoSendSettings());
		happyDraftRun();
		const result = await runProactiveDraftJob({
			job: widgetJob(),
			admin: gateAdmin({
				workspaces: workspaceWithEndpoint(
					"https://gb-agent.example.com/api/agent/draft-run",
				),
				conversations: conversationRow(),
				// No websiteWidgetChannels fixture → the lookup returns no rows.
				messageDraftResults: [emptyRows, emptyRows, pendingSendableDraft],
				messageResults: [emptyRows],
			}),
		});
		expect(acceptAutoSendMock).not.toHaveBeenCalled();
		expect(result.summary).not.toContain("auto-sent");
	});

	it("keeps widget-triggered drafts pending when a human replied after the trigger", async () => {
		// Gate (d) humanOutbound: a human operator reply after the visitor
		// message must stop widget auto-send even with aiMode=auto_send.
		getSettingsMock.mockResolvedValue(autoSendSettings());
		happyDraftRun();
		const result = await runProactiveDraftJob({
			job: widgetJob(),
			admin: gateAdmin({
				workspaces: workspaceWithEndpoint(
					"https://gb-agent.example.com/api/agent/draft-run",
				),
				conversations: conversationRow(),
				websiteWidgetChannels: widgetSettingsRow("auto_send"),
				messageDraftResults: [emptyRows, emptyRows],
				messageResults: [{ data: [{ id: "human-msg" }], error: null }],
			}),
		});
		expect(acceptAutoSendMock).not.toHaveBeenCalled();
		expect(result.summary).not.toContain("auto-sent");
	});

	it("never auto-sends widget triggers when the env kill switch is 'false'", async () => {
		process.env.GB_AGENT_PROACTIVE_AUTO_SEND_ENABLED = "false";
		getSettingsMock.mockResolvedValue(autoSendSettings());
		happyDraftRun();
		const result = await runProactiveDraftJob({
			job: widgetJob(),
			admin: gateAdmin({
				workspaces: workspaceWithEndpoint(
					"https://gb-agent.example.com/api/agent/draft-run",
				),
				conversations: conversationRow(),
				websiteWidgetChannels: widgetSettingsRow("auto_send"),
				messageDraftResults: [emptyRows, emptyRows, pendingSendableDraft],
				messageResults: [emptyRows],
			}),
		});
		expect(acceptAutoSendMock).not.toHaveBeenCalled();
		expect(result.summary).not.toContain("auto-sent");
	});

	// ── Soft-end (PR B): a no_reply run cannot auto-send ──────────────────────

	it("never auto-sends when a successful run produced no draft (no_reply)", async () => {
		// A `no_reply` connector outcome persists as skipped_no_draft with NO
		// message_drafts row, so gate (e) finds no pending sendable draft. This is
		// the structural guarantee that a courtesy close can never be auto-sent —
		// locked here so a future "manufacture a placeholder draft for no_reply"
		// change fails loudly instead of silently sending polite goodbyes.
		getSettingsMock.mockResolvedValue(autoSendSettings());
		runConnectorDraftRunJobMock.mockResolvedValue({
			jobType: "connector.draft_run",
			summary:
				"connector.draft_run skipped_no_draft connector=gb-customer-agent inbound=inbound-1 draft=none",
		});
		const result = await runProactiveDraftJob({
			job: flowJob(),
			admin: gateAdmin({
				workspaces: workspaceWithEndpoint(
					"https://gb-agent.example.com/api/agent/draft-run",
				),
				conversations: conversationRow(),
				// prior autoSent → prior accepted → sendable draft lookup (all empty:
				// a no_reply run created nothing).
				messageDraftResults: [emptyRows, emptyRows, emptyRows],
				messageResults: [emptyRows],
			}),
		});
		expect(acceptAutoSendMock).not.toHaveBeenCalled();
		expect(result.summary).toContain("skipped_no_draft");
		expect(result.summary).not.toContain("auto-sent");
	});

	it("never auto-sends a human_review handoff row even if it is the pending draft", async () => {
		getSettingsMock.mockResolvedValue(autoSendSettings());
		happyDraftRun();
		const result = await runProactiveDraftJob({
			job: flowJob(),
			admin: gateAdmin({
				workspaces: workspaceWithEndpoint(
					"https://gb-agent.example.com/api/agent/draft-run",
				),
				conversations: conversationRow(),
				messageDraftResults: [
					emptyRows,
					emptyRows,
					{
						data: [
							{
								id: "draft-hr",
								route: "human_review",
								status: "pending",
								content: "[gb-agent:human_review] non-sendable handoff packet",
								proposed_at: "2026-07-04T12:53:23.609Z",
							},
						],
						error: null,
					},
				],
				messageResults: [emptyRows],
			}),
		});
		expect(acceptAutoSendMock).not.toHaveBeenCalled();
		expect(result.summary).not.toContain("auto-sent");
	});
});
