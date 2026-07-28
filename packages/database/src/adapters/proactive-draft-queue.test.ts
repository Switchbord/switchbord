import { matchesProactiveTriggerKeyword } from "@repo/domain";
import { describe, expect, it } from "vitest";
import {
	cancelPendingProactiveDraftsInSupabase,
	expirePendingConversationDraftsInSupabase,
	getGbAgentWorkspaceSettingsFromSupabase,
	hasRecentHumanReplyInSupabase,
	queueProactiveDraftInSupabase,
	replaceProactiveDraftInSupabase,
	resolveProactiveContinuationTriggerReason,
	resolveProactiveTriggerReason,
} from "./gb-agent-settings";

// BORD-855: coverage for the proactive-draft queue/replace adapters.
// Minimal in-memory Supabase fake following the FakeDb pattern used by
// __tests__/webhook-button-consent.test.ts and gb-agent-settings.test.ts,
// extended with the bits these adapters exercise: upsert with
// onConflict+ignoreDuplicates, update().eq().like().neq() chains with a
// count result, and the conversation_label_links nested select.

type Row = Record<string, unknown>;

type FakeDb = {
	outbox_jobs: Row[];
	conversation_label_links: Row[];
	gb_agent_workspace_settings: Row[];
	gb_agent_user_access: Row[];
	message_drafts: Row[];
	messages: Row[];
	responder_runs: Row[];
};

const createDb = (overrides: Partial<FakeDb> = {}): FakeDb => ({
	outbox_jobs: [],
	conversation_label_links: [],
	gb_agent_workspace_settings: [],
	gb_agent_user_access: [],
	message_drafts: [],
	messages: [],
	responder_runs: [],
	...overrides,
});

const createFakeAdmin = (
	db: FakeDb,
	options: { readonly failTables?: readonly (keyof FakeDb)[] } = {},
) => {
	const failTables = new Set(options.failTables ?? []);
	class Query {
		private filters: Array<(row: Row) => boolean> = [];
		private pendingUpsert: {
			row: Row;
			options?: { onConflict?: string; ignoreDuplicates?: boolean };
		} | null = null;
		private pendingUpdate: Row | null = null;
		private orderBy: { column: string; ascending: boolean } | null = null;
		private limitCount: number | null = null;

		private selectClause = "*";

		constructor(private readonly table: keyof FakeDb) {}

		select(clause = "*") {
			this.selectClause = clause;
			return this;
		}

		eq(column: string, value: unknown) {
			this.filters.push((row) => row[column] === value);
			return this;
		}

		neq(column: string, value: unknown) {
			this.filters.push((row) => row[column] !== value);
			return this;
		}

		gte(column: string, value: unknown) {
			this.filters.push((row) => String(row[column] ?? "") >= String(value));
			return this;
		}

		not(column: string, operator: string, value: unknown) {
			if (operator === "is" && value === null) {
				this.filters.push(
					(row) => row[column] !== null && row[column] !== undefined,
				);
			}
			return this;
		}

		like(column: string, pattern: string) {
			const regex = new RegExp(
				`^${pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*")}$`,
			);
			this.filters.push((row) => regex.test(String(row[column] ?? "")));
			return this;
		}

		order(column: string, options?: { ascending?: boolean }) {
			this.orderBy = { column, ascending: options?.ascending ?? true };
			return this;
		}

		limit(count: number) {
			this.limitCount = count;
			return this;
		}

		maybeSingle() {
			const rows = db[this.table].filter((row) =>
				this.filters.every((filter) => filter(row)),
			);
			return Promise.resolve({ data: rows[0] ?? null, error: null });
		}

		upsert(
			row: Row,
			options?: { onConflict?: string; ignoreDuplicates?: boolean },
		) {
			this.pendingUpsert = { row, options };
			return this;
		}

		update(patch: Row) {
			this.pendingUpdate = patch;
			return this;
		}

		single() {
			if (this.pendingUpsert) {
				const { row, options } = this.pendingUpsert;
				const conflictColumns = (options?.onConflict ?? "")
					.split(",")
					.map((c) => c.trim())
					.filter(Boolean);
				const conflicting =
					conflictColumns.length > 0 &&
					db[this.table].some((existing) =>
						conflictColumns.every((c) => existing[c] === row[c]),
					);
				if (conflicting && options?.ignoreDuplicates) {
					// PostgREST: ignoreDuplicates inserts nothing on conflict, so
					// .select().single() sees zero rows and errors out.
					return Promise.resolve({
						data: null,
						error: { message: "JSON object requested, No rows returned" },
					});
				}
				const inserted = { id: `job-${db[this.table].length + 1}`, ...row };
				db[this.table].push(inserted);
				return Promise.resolve({ data: inserted, error: null });
			}
			const rows = db[this.table].filter((row) =>
				this.filters.every((filter) => filter(row)),
			);
			return Promise.resolve({ data: rows[0] ?? null, error: null });
		}

		// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builder intentionally supports awaitable chains.
		then<TResult1, TResult2 = never>(
			onfulfilled?:
				| ((value: {
						data: Row[];
						error: null;
						count: number;
				  }) => TResult1 | PromiseLike<TResult1>)
				| null,
			onrejected?:
				| ((reason: unknown) => TResult2 | PromiseLike<TResult2>)
				| null,
		): Promise<TResult1 | TResult2> {
			// PostgREST embedding realism: conversation_label_links has TWO
			// foreign keys into conversation_labels (label_id -> id, and a
			// compound (workspace_id, label_id) -> (workspace_id, id) match).
			// A bare `conversation_labels(name)` embed is genuinely ambiguous
			// against the real schema and PostgREST returns PGRST201 ("more
			// than one relationship was found") instead of picking one. Only
			// an explicit `conversation_labels!<constraint_name>(...)` hint
			// resolves it. Reproduce that here so a regression to the bare
			// (ambiguous) form fails this test suite instead of only failing
			// silently in production (see the 2026-07-02 incident where this
			// exact ambiguity swallowed every proactive-draft label check).
			if (
				this.table === "conversation_label_links" &&
				/^conversation_labels\(/.test(this.selectClause)
			) {
				return Promise.resolve({
					data: null,
					error: {
						message:
							"Could not embed because more than one relationship was found for 'conversation_label_links' and 'conversation_labels'",
					},
					count: 0,
					// biome-ignore lint/suspicious/noExplicitAny: matches the shape onrejected expects
				} as any).then(onfulfilled, onrejected);
			}
			// Deliberate per-table failure injection (soft-end barrier fail-closed
			// tests): a PostgREST error surface, not a thrown exception.
			if (failTables.has(this.table)) {
				return Promise.resolve({
					data: null,
					error: { message: `injected ${String(this.table)} failure` },
					count: 0,
					// biome-ignore lint/suspicious/noExplicitAny: matches the shape onrejected expects
				} as any).then(onfulfilled, onrejected);
			}
			let matching = db[this.table].filter((row) =>
				this.filters.every((filter) => filter(row)),
			);
			if (this.orderBy) {
				const { column, ascending } = this.orderBy;
				matching = [...matching].sort((left, right) => {
					const a = String(left[column] ?? "");
					const b = String(right[column] ?? "");
					return ascending ? a.localeCompare(b) : b.localeCompare(a);
				});
			}
			if (this.limitCount !== null) {
				matching = matching.slice(0, this.limitCount);
			}
			if (this.pendingUpdate) {
				for (const row of matching) Object.assign(row, this.pendingUpdate);
				this.pendingUpdate = null;
			}
			return Promise.resolve({
				data: matching,
				error: null,
				count: matching.length,
			}).then(onfulfilled, onrejected);
		}
	}

	return {
		from: (table: keyof FakeDb) => new Query(table),
		// biome-ignore lint/suspicious/noExplicitAny: fake admin client for tests
	} as any;
};

const settings = (overrides: Record<string, unknown> = {}) =>
	({
		workspaceId: "ws-1",
		enabled: true,
		draftReplyEnabled: true,
		draftWithMeEnabled: false,
		humanReviewPreviewEnabled: false,
		accessMode: "all_members",
		allowedUserIds: [],
		proactiveDraftEnabled: true,
		proactiveDraftDelaySeconds: 10,
		proactiveDraftLabelFilters: [],
		...overrides,
		// biome-ignore lint/suspicious/noExplicitAny: shaped like GbAgentWorkspaceSettings
	}) as any;

const baseInput = {
	workspaceId: "ws-1",
	conversationId: "conv-1",
	inboundMessageId: "msg-1",
};

const labelLink = (conversationId: string, name: string): Row => ({
	conversation_id: conversationId,
	conversation_labels: { name },
});

describe("queueProactiveDraftInSupabase", () => {
	it("returns null without touching the db when proactive draft is disabled", async () => {
		const db = createDb();
		const result = await queueProactiveDraftInSupabase(createFakeAdmin(db), {
			...baseInput,
			settings: settings({ proactiveDraftEnabled: false }),
		});
		expect(result).toBeNull();
		expect(db.outbox_jobs).toHaveLength(0);
	});

	it("queues for any conversation when the label filter is empty", async () => {
		const db = createDb();
		const result = await queueProactiveDraftInSupabase(createFakeAdmin(db), {
			...baseInput,
			settings: settings(),
		});
		expect(result?.jobId).toBe("job-1");
		expect(db.outbox_jobs).toHaveLength(1);
		expect(db.outbox_jobs[0]).toMatchObject({
			workspace_id: "ws-1",
			job_type: "connector.proactive_draft",
			status: "pending",
			dedupe_key: "gb-agent-proactive:conv-1:msg-1",
			payload: {
				conversationId: "conv-1",
				inboundMessageId: "msg-1",
				// Flow-completion trigger + auto-send-first: defaults to
				// "all_inbound" when the caller passes no triggerReason.
				triggerReason: "all_inbound",
			},
		});
	});

	// Flow-completion trigger + auto-send-first (BORD-818 follow-up)
	it("carries the caller-provided triggerReason in the job payload", async () => {
		const db = createDb();
		await queueProactiveDraftInSupabase(createFakeAdmin(db), {
			...baseInput,
			settings: settings(),
			triggerReason: "flow_completion",
		});
		expect(db.outbox_jobs[0]?.payload).toMatchObject({
			conversationId: "conv-1",
			inboundMessageId: "msg-1",
			triggerReason: "flow_completion",
		});
		// The dedupe key format is unchanged by the new payload field.
		expect(db.outbox_jobs[0]?.dedupe_key).toBe(
			"gb-agent-proactive:conv-1:msg-1",
		);
	});

	it("queues when an attached label matches the filter (case-insensitive)", async () => {
		const db = createDb({
			conversation_label_links: [labelLink("conv-1", "VIP")],
		});
		const result = await queueProactiveDraftInSupabase(createFakeAdmin(db), {
			...baseInput,
			settings: settings({ proactiveDraftLabelFilters: ["vip"] }),
		});
		expect(result?.jobId).toBe("job-1");
		expect(db.outbox_jobs).toHaveLength(1);
	});

	it("returns null without queueing when no attached label matches", async () => {
		const db = createDb({
			conversation_label_links: [labelLink("conv-1", "support")],
		});
		const result = await queueProactiveDraftInSupabase(createFakeAdmin(db), {
			...baseInput,
			settings: settings({ proactiveDraftLabelFilters: ["vip"] }),
		});
		expect(result).toBeNull();
		expect(db.outbox_jobs).toHaveLength(0);
	});

	it("encodes the configured delay into scheduled_at", async () => {
		const db = createDb();
		const before = Date.now();
		await queueProactiveDraftInSupabase(createFakeAdmin(db), {
			...baseInput,
			settings: settings({ proactiveDraftDelaySeconds: 120 }),
		});
		const after = Date.now();
		const scheduledAt = new Date(
			String(db.outbox_jobs[0]?.scheduled_at),
		).getTime();
		expect(scheduledAt).toBeGreaterThanOrEqual(before + 120_000);
		expect(scheduledAt).toBeLessThanOrEqual(after + 120_000);
	});

	it("returns null on a dedupe conflict instead of double-queueing", async () => {
		const db = createDb({
			outbox_jobs: [
				{
					id: "existing",
					workspace_id: "ws-1",
					dedupe_key: "gb-agent-proactive:conv-1:msg-1",
					status: "pending",
				},
			],
		});
		const result = await queueProactiveDraftInSupabase(createFakeAdmin(db), {
			...baseInput,
			settings: settings(),
		});
		expect(result).toBeNull();
		expect(db.outbox_jobs).toHaveLength(1);
	});

	// ── BORD-922: outbox max_attempts honors the per-workspace setting ──────
	it("uses settings.proactiveDraftGenerationMaxRetries + 1 for max_attempts", async () => {
		const db = createDb();
		await queueProactiveDraftInSupabase(createFakeAdmin(db), {
			...baseInput,
			settings: settings({ proactiveDraftGenerationMaxRetries: 3 }),
		});
		expect(db.outbox_jobs[0]?.max_attempts).toBe(4);
	});

	it("treats 0 retries as 1 wall-clock attempt (outbox must always allow at least one)", async () => {
		const db = createDb();
		await queueProactiveDraftInSupabase(createFakeAdmin(db), {
			...baseInput,
			settings: settings({ proactiveDraftGenerationMaxRetries: 0 }),
		});
		expect(db.outbox_jobs[0]?.max_attempts).toBe(1);
	});

	it("forwards the per-workspace generation timeout into the job payload", async () => {
		const db = createDb();
		await queueProactiveDraftInSupabase(createFakeAdmin(db), {
			...baseInput,
			settings: settings({ proactiveDraftGenerationTimeoutSeconds: 120 }),
		});
		expect(db.outbox_jobs[0]?.payload).toMatchObject({
			generationTimeoutSeconds: 120,
		});
	});
});

describe("replaceProactiveDraftInSupabase", () => {
	const pendingJob = (dedupeKey: string, overrides: Row = {}): Row => ({
		id: `seed-${dedupeKey}`,
		workspace_id: "ws-1",
		job_type: "connector.proactive_draft",
		status: "pending",
		dedupe_key: dedupeKey,
		...overrides,
	});

	it("cancels pending jobs for the conversation and queues the new message", async () => {
		const db = createDb({
			outbox_jobs: [
				pendingJob("gb-agent-proactive:conv-1:msg-old"),
				pendingJob("gb-agent-proactive:conv-1:msg-older"),
				// Different conversation — must stay pending.
				pendingJob("gb-agent-proactive:conv-2:msg-x"),
				// Already running — must not be cancelled.
				pendingJob("gb-agent-proactive:conv-1:msg-running", {
					status: "running",
				}),
			],
		});
		const result = await replaceProactiveDraftInSupabase(createFakeAdmin(db), {
			...baseInput,
			inboundMessageId: "msg-new",
			supersededMessageId: "msg-old",
			settings: settings(),
		});
		expect(result?.supersededCount).toBe(2);
		expect(result?.jobId).toBeTruthy();

		const byKey = Object.fromEntries(
			db.outbox_jobs.map((j) => [j.dedupe_key, j.status]),
		);
		expect(byKey["gb-agent-proactive:conv-1:msg-old"]).toBe("cancelled");
		expect(byKey["gb-agent-proactive:conv-1:msg-older"]).toBe("cancelled");
		expect(byKey["gb-agent-proactive:conv-2:msg-x"]).toBe("pending");
		expect(byKey["gb-agent-proactive:conv-1:msg-running"]).toBe("running");
		expect(byKey["gb-agent-proactive:conv-1:msg-new"]).toBe("pending");
	});

	it("excludes the new dedupe key from cancellation so a replay cannot cancel its own job", async () => {
		const db = createDb({
			outbox_jobs: [pendingJob("gb-agent-proactive:conv-1:msg-new")],
		});
		const result = await replaceProactiveDraftInSupabase(createFakeAdmin(db), {
			...baseInput,
			inboundMessageId: "msg-new",
			supersededMessageId: "msg-old",
			settings: settings(),
		});
		// The pre-existing job for the same message survives untouched and the
		// re-queue dedupes against it, so the replace reports nothing new.
		expect(result).toBeNull();
		expect(db.outbox_jobs).toHaveLength(1);
		expect(db.outbox_jobs[0]?.status).toBe("pending");
	});

	it("returns null when the new message does not pass the label filter", async () => {
		const db = createDb({
			outbox_jobs: [pendingJob("gb-agent-proactive:conv-1:msg-old")],
		});
		const result = await replaceProactiveDraftInSupabase(createFakeAdmin(db), {
			...baseInput,
			inboundMessageId: "msg-new",
			supersededMessageId: "msg-old",
			settings: settings({ proactiveDraftLabelFilters: ["vip"] }),
		});
		expect(result).toBeNull();
		// The stale job is still cancelled (replace is cancel-then-queue).
		expect(db.outbox_jobs[0]?.status).toBe("cancelled");
		expect(db.outbox_jobs).toHaveLength(1);
	});

	// Flow-completion trigger + auto-send-first (BORD-818 follow-up)
	it("forwards triggerReason into the replacement job payload", async () => {
		const db = createDb({
			outbox_jobs: [pendingJob("gb-agent-proactive:conv-1:msg-old")],
		});
		const result = await replaceProactiveDraftInSupabase(createFakeAdmin(db), {
			...baseInput,
			inboundMessageId: "msg-new",
			supersededMessageId: "msg-old",
			settings: settings(),
			triggerReason: "keyword",
		});
		expect(result?.jobId).toBeTruthy();
		const newJob = db.outbox_jobs.find(
			(j) => j.dedupe_key === "gb-agent-proactive:conv-1:msg-new",
		);
		expect(newJob?.payload).toMatchObject({ triggerReason: "keyword" });
	});
});

// ─── Flow-completion trigger + auto-send-first (BORD-818 follow-up) ─────────

describe("gb-agent workspace settings trigger-mode round-trip", () => {
	const settingsRow = (overrides: Row = {}): Row => ({
		workspace_id: "ws-1",
		enabled: true,
		mode_draft_reply_enabled: true,
		mode_draft_with_me_enabled: false,
		mode_human_review_preview_enabled: false,
		access_mode: "all_members",
		proactive_draft_enabled: true,
		proactive_draft_delay_seconds: 10,
		proactive_draft_label_filters: [],
		...overrides,
	});

	it("maps the new trigger columns through rowToSettings", async () => {
		const db = createDb({
			gb_agent_workspace_settings: [
				settingsRow({
					proactive_draft_trigger_mode: "flow_completion",
					proactive_draft_trigger_keywords: ["Sent", "  CONFIRMED  ", ""],
					proactive_draft_auto_send_first: true,
					proactive_draft_auto_send_max_depth: 2,
				}),
			],
		});
		const loaded = await getGbAgentWorkspaceSettingsFromSupabase(
			createFakeAdmin(db),
			"ws-1",
		);
		expect(loaded.proactiveDraftTriggerMode).toBe("flow_completion");
		// Keywords are trimmed, lowercased, and empties dropped.
		expect(loaded.proactiveDraftTriggerKeywords).toEqual(["sent", "confirmed"]);
		expect(loaded.proactiveDraftAutoSendFirst).toBe(true);
		expect(loaded.proactiveDraftAutoSendMaxDepth).toBe(2);
	});

	it("falls back to all_inbound defaults for legacy rows without the new columns", async () => {
		const db = createDb({
			gb_agent_workspace_settings: [settingsRow()],
		});
		const loaded = await getGbAgentWorkspaceSettingsFromSupabase(
			createFakeAdmin(db),
			"ws-1",
		);
		expect(loaded.proactiveDraftTriggerMode).toBe("all_inbound");
		expect(loaded.proactiveDraftTriggerKeywords).toEqual([]);
		expect(loaded.proactiveDraftAutoSendFirst).toBe(false);
		expect(loaded.proactiveDraftAutoSendMaxDepth).toBe(1);
	});

	it("rejects an unknown trigger mode value by falling back to all_inbound", async () => {
		const db = createDb({
			gb_agent_workspace_settings: [
				settingsRow({ proactive_draft_trigger_mode: "bogus" }),
			],
		});
		const loaded = await getGbAgentWorkspaceSettingsFromSupabase(
			createFakeAdmin(db),
			"ws-1",
		);
		expect(loaded.proactiveDraftTriggerMode).toBe("all_inbound");
	});
});

describe("matchesProactiveTriggerKeyword", () => {
	it("matches case-insensitively and ignores surrounding whitespace", () => {
		expect(matchesProactiveTriggerKeyword("Sent", ["sent"])).toBe(true);
		expect(matchesProactiveTriggerKeyword("sent ", ["sent"])).toBe(true);
		expect(matchesProactiveTriggerKeyword("SENT", ["sent"])).toBe(true);
	});

	it("requires an exact match — multi-word bodies do not match", () => {
		expect(matchesProactiveTriggerKeyword("sent it already", ["sent"])).toBe(
			false,
		);
	});

	it("never matches with empty keywords or an empty/absent body", () => {
		expect(matchesProactiveTriggerKeyword("sent", [])).toBe(false);
		expect(matchesProactiveTriggerKeyword("", ["sent"])).toBe(false);
		expect(matchesProactiveTriggerKeyword("   ", ["sent"])).toBe(false);
		expect(matchesProactiveTriggerKeyword(null, ["sent"])).toBe(false);
		expect(matchesProactiveTriggerKeyword(undefined, ["sent"])).toBe(false);
	});
});

describe("resolveProactiveTriggerReason", () => {
	const triggerSettings = (
		mode: "all_inbound" | "flow_completion",
		keywords: readonly string[] = [],
	) => ({
		proactiveDraftTriggerMode: mode,
		proactiveDraftTriggerKeywords: keywords,
	});

	it("always fires in all_inbound mode (BORD-818 behaviour preserved)", () => {
		expect(
			resolveProactiveTriggerReason({
				settings: triggerSettings("all_inbound"),
				replyKind: null,
				body: "hello",
			}),
		).toBe("all_inbound");
	});

	it("classifies a Flow completion as flow_completion even in all_inbound mode (auto-send regression 2026-07-07)", () => {
		// Switching the workspace to all_inbound must be a SUPERSET of
		// flow_completion mode: genuine Flow completions keep their
		// classification so the worker's auto-send gate (which only permits
		// flow_completion/keyword/continuation) still fires. Before this fix,
		// the blanket "all_inbound" label silently killed auto-send on mode switch.
		expect(
			resolveProactiveTriggerReason({
				settings: triggerSettings("all_inbound"),
				replyKind: "interactive_flow",
				body: "Sent",
			}),
		).toBe("flow_completion");
	});

	it("classifies a keyword match as keyword even in all_inbound mode", () => {
		expect(
			resolveProactiveTriggerReason({
				settings: triggerSettings("all_inbound", ["sent"]),
				replyKind: null,
				body: "Sent",
			}),
		).toBe("keyword");
	});

	it("labels non-flow non-keyword inbounds all_inbound in all_inbound mode (draft-only)", () => {
		expect(
			resolveProactiveTriggerReason({
				settings: triggerSettings("all_inbound", ["sent"]),
				replyKind: "interactive_list",
				body: "Option A",
			}),
		).toBe("all_inbound");
	});

	it("skips plain text in flow_completion mode", () => {
		expect(
			resolveProactiveTriggerReason({
				settings: triggerSettings("flow_completion"),
				replyKind: null,
				body: "hello there",
			}),
		).toBeNull();
	});

	it("fires for a WhatsApp Flow completion (replyKind interactive_flow)", () => {
		// Live GB campaign Flow replies persist exactly this way: Meta sends an
		// interactive nfm_reply whose body is the placeholder "Sent", while
		// normalization stores payload.replyKind = "interactive_flow" and
		// flowResponseRedacted. The normalized replyKind is the primary trigger;
		// the keyword is only a fallback for degraded payloads.
		expect(
			resolveProactiveTriggerReason({
				settings: triggerSettings("flow_completion"),
				replyKind: "interactive_flow",
				body: "Sent",
			}),
		).toBe("flow_completion");
	});

	it("fires for a keyword match when not a flow completion", () => {
		expect(
			resolveProactiveTriggerReason({
				settings: triggerSettings("flow_completion", ["sent"]),
				replyKind: null,
				body: "Sent",
			}),
		).toBe("keyword");
	});

	it("does not fire for other interactive reply kinds", () => {
		expect(
			resolveProactiveTriggerReason({
				settings: triggerSettings("flow_completion", ["sent"]),
				replyKind: "interactive_list",
				body: "Option A",
			}),
		).toBeNull();
	});
});

describe("resolveProactiveContinuationTriggerReason", () => {
	const continuationSettings = (overrides: Record<string, unknown> = {}) =>
		settings({
			proactiveDraftTriggerMode: "flow_completion",
			proactiveDraftAutoSendFirst: true,
			proactiveDraftAutoSendMaxDepth: 2,
			...overrides,
		});

	it("fires for a plain-text follow-up after a prior GB-Agent auto-send", async () => {
		const db = createDb({
			message_drafts: [
				{
					workspace_id: "ws-1",
					conversation_id: "conv-1",
					id: "prior-auto",
					metadata: { autoSent: true, autoSendReason: "flow_completion" },
					"metadata->>autoSent": "true",
					proposed_at: "2026-07-05T10:00:00.000Z",
				},
			],
		});

		await expect(
			resolveProactiveContinuationTriggerReason(createFakeAdmin(db), {
				workspaceId: "ws-1",
				conversationId: "conv-1",
				messageType: "text",
				replyKind: null,
				settings: continuationSettings(),
			}),
		).resolves.toBe("continuation");
	});

	it("also fires in all_inbound mode so autonomous chains survive a mode switch (2026-07-07 regression)", async () => {
		const db = createDb({
			message_drafts: [
				{
					workspace_id: "ws-1",
					conversation_id: "conv-1",
					id: "prior-auto",
					metadata: { autoSent: true, autoSendReason: "keyword" },
					"metadata->>autoSent": "true",
					proposed_at: "2026-07-05T10:00:00.000Z",
				},
			],
		});

		await expect(
			resolveProactiveContinuationTriggerReason(createFakeAdmin(db), {
				workspaceId: "ws-1",
				conversationId: "conv-1",
				messageType: "text",
				replyKind: null,
				settings: continuationSettings({
					proactiveDraftTriggerMode: "all_inbound",
				}),
			}),
		).resolves.toBe("continuation");
	});

	it("does not fire after a human operator outbound resets the chain", async () => {
		const db = createDb({
			messages: [
				{
					workspace_id: "ws-1",
					conversation_id: "conv-1",
					direction: "outbound",
					created_by: "operator-1",
					created_at: "2026-07-05T10:10:00.000Z",
				},
			],
			message_drafts: [
				{
					workspace_id: "ws-1",
					conversation_id: "conv-1",
					id: "prior-auto",
					"metadata->>autoSent": "true",
					proposed_at: "2026-07-05T10:00:00.000Z",
				},
			],
		});

		await expect(
			resolveProactiveContinuationTriggerReason(createFakeAdmin(db), {
				workspaceId: "ws-1",
				conversationId: "conv-1",
				messageType: "text",
				replyKind: null,
				settings: continuationSettings(),
			}),
		).resolves.toBeNull();
	});

	it("does not fire once the configured autonomous depth is already reached", async () => {
		const db = createDb({
			message_drafts: [
				{
					workspace_id: "ws-1",
					conversation_id: "conv-1",
					id: "auto-1",
					metadata: { autoSendReason: "flow_completion" },
					"metadata->>autoSent": "true",
					proposed_at: "2026-07-05T10:00:00.000Z",
				},
				{
					workspace_id: "ws-1",
					conversation_id: "conv-1",
					id: "auto-2",
					metadata: { autoSendReason: "continuation" },
					"metadata->>autoSent": "true",
					proposed_at: "2026-07-05T10:05:00.000Z",
				},
			],
		});

		await expect(
			resolveProactiveContinuationTriggerReason(createFakeAdmin(db), {
				workspaceId: "ws-1",
				conversationId: "conv-1",
				messageType: "text",
				replyKind: null,
				settings: continuationSettings({ proactiveDraftAutoSendMaxDepth: 2 }),
			}),
		).resolves.toBeNull();
	});

	it("does not fire for interactive replies or media even when autonomous depth allows it", async () => {
		const db = createDb({
			message_drafts: [
				{
					workspace_id: "ws-1",
					conversation_id: "conv-1",
					id: "prior-auto",
					metadata: { autoSendReason: "flow_completion" },
					"metadata->>autoSent": "true",
					proposed_at: "2026-07-05T10:00:00.000Z",
				},
			],
		});

		for (const input of [
			{ messageType: "interactive", replyKind: "interactive_list" },
			{ messageType: "button", replyKind: "template_button" },
			{ messageType: "image", replyKind: null },
			{ messageType: "audio", replyKind: null },
		]) {
			await expect(
				resolveProactiveContinuationTriggerReason(createFakeAdmin(db), {
					workspaceId: "ws-1",
					conversationId: "conv-1",
					messageType: input.messageType,
					replyKind: input.replyKind,
					settings: continuationSettings(),
				}),
			).resolves.toBeNull();
		}
	});

	// ── Soft-end barrier (PR B) ───────────────────────────────────────────────
	// A no_reply terminal outcome ends the CURRENT autonomous chain even when the
	// depth cap would still allow another leg. It must not pause the robot or
	// block a brand-new chain later.

	const chainStarterDraft = (overrides: Row = {}): Row => ({
		workspace_id: "ws-1",
		conversation_id: "conv-1",
		id: "prior-auto",
		metadata: { autoSent: true, autoSendReason: "flow_completion" },
		"metadata->>autoSent": "true",
		proposed_at: "2026-07-05T10:00:00.000Z",
		...overrides,
	});

	const connectorRun = (overrides: Row = {}): Row => ({
		id: "run-1",
		workspace_id: "ws-1",
		conversation_id: "conv-1",
		run_status: "completed",
		trigger_source: "connector:gb-customer-agent",
		route: "draft_reply",
		metadata: {},
		started_at: "2026-07-05T10:01:00.000Z",
		...overrides,
	});

	it("refuses the continuation upgrade after a no_reply connector outcome", async () => {
		const db = createDb({
			message_drafts: [chainStarterDraft()],
			responder_runs: [connectorRun({ route: "no_reply" })],
		});

		await expect(
			resolveProactiveContinuationTriggerReason(createFakeAdmin(db), {
				workspaceId: "ws-1",
				conversationId: "conv-1",
				messageType: "text",
				replyKind: null,
				settings: continuationSettings({
					// Depth would still allow another leg — the soft ending is what stops it.
					proactiveDraftAutoSendMaxDepth: 5,
				}),
			}),
		).resolves.toBeNull();
	});

	it("refuses the continuation upgrade on an explicit stopAutonomousContinuation flag", async () => {
		const db = createDb({
			message_drafts: [chainStarterDraft()],
			responder_runs: [
				connectorRun({
					// Not a no_reply route: GBCA asked us to stop anyway.
					route: "draft_reply",
					metadata: {
						softEnd: {
							connectorStatus: "draft_created",
							stopAutonomousContinuation: true,
							suppressFollowups: true,
						},
					},
				}),
			],
		});

		await expect(
			resolveProactiveContinuationTriggerReason(createFakeAdmin(db), {
				workspaceId: "ws-1",
				conversationId: "conv-1",
				messageType: "text",
				replyKind: null,
				settings: continuationSettings({ proactiveDraftAutoSendMaxDepth: 5 }),
			}),
		).resolves.toBeNull();
	});

	it("still allows the continuation after an ordinary draft_reply outcome", async () => {
		const db = createDb({
			message_drafts: [chainStarterDraft()],
			responder_runs: [connectorRun()],
		});

		await expect(
			resolveProactiveContinuationTriggerReason(createFakeAdmin(db), {
				workspaceId: "ws-1",
				conversationId: "conv-1",
				messageType: "text",
				replyKind: null,
				settings: continuationSettings(),
			}),
		).resolves.toBe("continuation");
	});

	it("ignores a Draft-with-me operator-assist row when deciding the barrier", async () => {
		const db = createDb({
			message_drafts: [chainStarterDraft()],
			responder_runs: [
				// Mode B artifact: null route, operator trigger source. Even a legacy
				// row still stamped route='no_reply' must not end a chain, because the
				// barrier only looks at connector-owned runs.
				connectorRun({
					id: "run-dwm",
					trigger_source: "draft_with_me",
					route: "no_reply",
					started_at: "2026-07-05T10:02:00.000Z",
				}),
			],
		});

		await expect(
			resolveProactiveContinuationTriggerReason(createFakeAdmin(db), {
				workspaceId: "ws-1",
				conversationId: "conv-1",
				messageType: "text",
				replyKind: null,
				settings: continuationSettings(),
			}),
		).resolves.toBe("continuation");
	});

	it("ignores a no_reply outcome that predates the current chain starter", async () => {
		const db = createDb({
			message_drafts: [chainStarterDraft()],
			responder_runs: [
				// Yesterday's courtesy close: a NEW Flow/keyword-started chain is
				// eligible again, so this must not suppress today's continuation.
				connectorRun({
					id: "run-old",
					route: "no_reply",
					started_at: "2026-07-04T09:00:00.000Z",
				}),
			],
		});

		await expect(
			resolveProactiveContinuationTriggerReason(createFakeAdmin(db), {
				workspaceId: "ws-1",
				conversationId: "conv-1",
				messageType: "text",
				replyKind: null,
				settings: continuationSettings(),
			}),
		).resolves.toBe("continuation");
	});

	it("ignores a FAILED connector run (worker failure is not a soft ending)", async () => {
		const db = createDb({
			message_drafts: [chainStarterDraft()],
			responder_runs: [
				// recordConnectorDraftRunFailureInSupabase writes route='no_reply' with
				// run_status='failed' so the retry enumerator can still find it. That
				// must NOT read as "the responder decided to stay silent".
				connectorRun({
					id: "run-failed",
					run_status: "failed",
					route: "no_reply",
				}),
			],
		});

		await expect(
			resolveProactiveContinuationTriggerReason(createFakeAdmin(db), {
				workspaceId: "ws-1",
				conversationId: "conv-1",
				messageType: "text",
				replyKind: null,
				settings: continuationSettings(),
			}),
		).resolves.toBe("continuation");
	});

	it("fails CLOSED when the barrier lookup errors", async () => {
		const db = createDb({
			message_drafts: [chainStarterDraft()],
			responder_runs: [connectorRun()],
		});

		await expect(
			resolveProactiveContinuationTriggerReason(
				createFakeAdmin(db, { failTables: ["responder_runs"] }),
				{
					workspaceId: "ws-1",
					conversationId: "conv-1",
					messageType: "text",
					replyKind: null,
					settings: continuationSettings(),
				},
			),
		).resolves.toBeNull();
	});
});

// ── Split-brain guard: cancel-on-human-reply + suppression-window ────────────

const proactiveJob = (
	conversationId: string,
	messageId: string,
	status = "pending",
): Row => ({
	id: `job-${messageId}`,
	workspace_id: "ws-1",
	job_type: "connector.proactive_draft",
	status,
	dedupe_key: `gb-agent-proactive:${conversationId}:${messageId}`,
	payload: { conversationId, inboundMessageId: messageId },
});

describe("cancelPendingProactiveDraftsInSupabase", () => {
	it("cancels every pending proactive job for the conversation", async () => {
		const db = createDb({
			outbox_jobs: [proactiveJob("conv-1", "m1"), proactiveJob("conv-1", "m2")],
		});
		const result = await cancelPendingProactiveDraftsInSupabase(
			createFakeAdmin(db),
			{ workspaceId: "ws-1", conversationId: "conv-1" },
		);
		expect(result.cancelledCount).toBe(2);
		expect(db.outbox_jobs.every((j) => j.status === "cancelled")).toBe(true);
	});

	it("leaves other conversations' jobs untouched", async () => {
		const db = createDb({
			outbox_jobs: [proactiveJob("conv-1", "m1"), proactiveJob("conv-2", "m9")],
		});
		const result = await cancelPendingProactiveDraftsInSupabase(
			createFakeAdmin(db),
			{ workspaceId: "ws-1", conversationId: "conv-1" },
		);
		expect(result.cancelledCount).toBe(1);
		const other = db.outbox_jobs.find(
			(j) => j.dedupe_key === "gb-agent-proactive:conv-2:m9",
		);
		expect(other?.status).toBe("pending");
	});

	it("does not touch already-running/cancelled jobs (idempotent)", async () => {
		const db = createDb({
			outbox_jobs: [proactiveJob("conv-1", "m1", "running")],
		});
		const result = await cancelPendingProactiveDraftsInSupabase(
			createFakeAdmin(db),
			{ workspaceId: "ws-1", conversationId: "conv-1" },
		);
		expect(result.cancelledCount).toBe(0);
		expect(db.outbox_jobs[0]?.status).toBe("running");
	});
});

describe("hasRecentHumanReplyInSupabase", () => {
	const now = "2026-07-06T12:00:00.000Z";
	const humanReply = (createdAt: string, createdBy: string | null): Row => ({
		id: `msg-${createdAt}`,
		workspace_id: "ws-1",
		conversation_id: "conv-1",
		direction: "outbound",
		created_by: createdBy,
		created_at: createdAt,
	});

	it("returns false when the window is 0 (disabled) without querying", async () => {
		const db = createDb({
			messages: [humanReply("2026-07-06T11:59:00.000Z", "user-1")],
		});
		const result = await hasRecentHumanReplyInSupabase(createFakeAdmin(db), {
			workspaceId: "ws-1",
			conversationId: "conv-1",
			windowMinutes: 0,
			nowIso: now,
		});
		expect(result).toBe(false);
	});

	it("returns true for a human outbound within the window", async () => {
		const db = createDb({
			messages: [humanReply("2026-07-06T11:55:00.000Z", "user-1")],
		});
		const result = await hasRecentHumanReplyInSupabase(createFakeAdmin(db), {
			workspaceId: "ws-1",
			conversationId: "conv-1",
			windowMinutes: 10,
			nowIso: now,
		});
		expect(result).toBe(true);
	});

	it("returns false when the human outbound is older than the window", async () => {
		const db = createDb({
			messages: [humanReply("2026-07-06T11:40:00.000Z", "user-1")],
		});
		const result = await hasRecentHumanReplyInSupabase(createFakeAdmin(db), {
			workspaceId: "ws-1",
			conversationId: "conv-1",
			windowMinutes: 10,
			nowIso: now,
		});
		expect(result).toBe(false);
	});

	it("ignores template/campaign sends (created_by NULL) within the window", async () => {
		const db = createDb({
			messages: [humanReply("2026-07-06T11:59:00.000Z", null)],
		});
		const result = await hasRecentHumanReplyInSupabase(createFakeAdmin(db), {
			workspaceId: "ws-1",
			conversationId: "conv-1",
			windowMinutes: 10,
			nowIso: now,
		});
		expect(result).toBe(false);
	});

	it("scopes to the conversation", async () => {
		const db = createDb({
			messages: [
				{
					...humanReply("2026-07-06T11:59:00.000Z", "user-1"),
					conversation_id: "conv-other",
				},
			],
		});
		const result = await hasRecentHumanReplyInSupabase(createFakeAdmin(db), {
			workspaceId: "ws-1",
			conversationId: "conv-1",
			windowMinutes: 10,
			nowIso: now,
		});
		expect(result).toBe(false);
	});
});

describe("expirePendingConversationDraftsInSupabase", () => {
	const draft = (
		id: string,
		conversationId: string,
		status = "pending",
		metadata: Record<string, unknown> = {},
	): Row => ({
		id,
		workspace_id: "ws-1",
		conversation_id: conversationId,
		status,
		route: "draft_reply",
		metadata,
	});

	it("expires all pending drafts for the conversation and stamps metadata", async () => {
		const db = createDb({
			message_drafts: [
				draft("d1", "conv-1", "pending", { escalation: "keep-me" }),
				draft("d2", "conv-1"),
			],
		});
		const result = await expirePendingConversationDraftsInSupabase(
			createFakeAdmin(db),
			{
				workspaceId: "ws-1",
				conversationId: "conv-1",
				reason: "human_reply_takeover",
			},
		);
		expect(result.expiredCount).toBe(2);
		expect(db.message_drafts.every((d) => d.status === "expired")).toBe(true);
		for (const d of db.message_drafts) {
			expect((d.metadata as Record<string, unknown>).expiredReason).toBe(
				"human_reply_takeover",
			);
			expect(typeof (d.metadata as Record<string, unknown>).expiredAt).toBe(
				"string",
			);
		}
		// Existing metadata is merged, not clobbered.
		const d1 = db.message_drafts.find((d) => d.id === "d1");
		expect((d1?.metadata as Record<string, unknown>).escalation).toBe(
			"keep-me",
		);
	});

	it("respects exceptDraftId (leaves that draft pending)", async () => {
		const db = createDb({
			message_drafts: [draft("keep", "conv-1"), draft("gone", "conv-1")],
		});
		const result = await expirePendingConversationDraftsInSupabase(
			createFakeAdmin(db),
			{
				workspaceId: "ws-1",
				conversationId: "conv-1",
				reason: "superseded_by_newer_draft",
				exceptDraftId: "keep",
			},
		);
		expect(result.expiredCount).toBe(1);
		expect(db.message_drafts.find((d) => d.id === "keep")?.status).toBe(
			"pending",
		);
		expect(db.message_drafts.find((d) => d.id === "gone")?.status).toBe(
			"expired",
		);
	});

	it("leaves other conversations untouched", async () => {
		const db = createDb({
			message_drafts: [draft("d1", "conv-1"), draft("d2", "conv-2")],
		});
		const result = await expirePendingConversationDraftsInSupabase(
			createFakeAdmin(db),
			{
				workspaceId: "ws-1",
				conversationId: "conv-1",
				reason: "human_reply_takeover",
			},
		);
		expect(result.expiredCount).toBe(1);
		expect(db.message_drafts.find((d) => d.id === "d1")?.status).toBe(
			"expired",
		);
		expect(db.message_drafts.find((d) => d.id === "d2")?.status).toBe(
			"pending",
		);
	});

	it("is a no-op when nothing is pending (already accepted/expired)", async () => {
		const db = createDb({
			message_drafts: [
				draft("d1", "conv-1", "accepted"),
				draft("d2", "conv-1", "expired"),
			],
		});
		const result = await expirePendingConversationDraftsInSupabase(
			createFakeAdmin(db),
			{
				workspaceId: "ws-1",
				conversationId: "conv-1",
				reason: "human_reply_takeover",
			},
		);
		expect(result.expiredCount).toBe(0);
		expect(db.message_drafts.find((d) => d.id === "d1")?.status).toBe(
			"accepted",
		);
		expect(db.message_drafts.find((d) => d.id === "d2")?.status).toBe(
			"expired",
		);
	});
});
