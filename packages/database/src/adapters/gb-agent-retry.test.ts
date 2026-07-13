import { describe, expect, it, vi } from "vitest";
import {
	buildRetryRegenerationDedupeKey,
	enumerateGbAgentRetryTargetsInSupabase,
	isSafetyBlockedRun,
	runGbAgentBulkRetryInSupabase,
} from "./gb-agent-retry";

// Part C: coverage for the workspace-wide bulk "Retry failed GBCA responses"
// adapter. In-memory Supabase fake following the FakeDb pattern used by
// proactive-draft-queue.test.ts / gb-agent-settings.test.ts, extended with the
// query chains this adapter exercises: responder_runs enumeration
// (.eq().is().neq().order().limit(), awaited as an array), message_drafts
// pending enumeration, an rpc("accept_message_draft_for_dispatch") stub whose
// result is programmable per draft, and the post-RPC message_drafts
// select/update the accept wrapper performs.

type Row = Record<string, unknown>;

type FakeDb = {
	responder_runs: Row[];
	message_drafts: Row[];
};

const createDb = (overrides: Partial<FakeDb> = {}): FakeDb => ({
	responder_runs: [],
	message_drafts: [],
	...overrides,
});

// Per-draft RPC outcomes keyed by draft id. Default action is "accepted".
type RpcOutcome = { action: string; reason?: string; message_id?: string };

const createFakeAdmin = (
	db: FakeDb,
	rpcOutcomes: Record<string, RpcOutcome> = {},
) => {
	const rpcCalls: Array<Record<string, unknown>> = [];

	class Query {
		private filters: Array<(row: Row) => boolean> = [];
		private pendingUpdate: Row | null = null;
		private orderBy: { column: string; ascending: boolean } | null = null;
		private limitCount: number | null = null;

		constructor(private readonly table: keyof FakeDb) {}

		select(_clause = "*") {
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

		is(column: string, value: unknown) {
			// Only null is used by this adapter (.is("draft_id", null)). Treat
			// undefined as null too, matching PostgREST IS NULL semantics.
			if (value === null) {
				this.filters.push(
					(row) => row[column] === null || row[column] === undefined,
				);
			}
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

		update(patch: Row) {
			this.pendingUpdate = patch;
			return this;
		}

		maybeSingle() {
			const rows = db[this.table].filter((row) =>
				this.filters.every((filter) => filter(row)),
			);
			return Promise.resolve({ data: rows[0] ?? null, error: null });
		}

		private resolveArray() {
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
			return matching;
		}

		// biome-ignore lint/suspicious/noThenProperty: fake Supabase builder supports awaitable chains.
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
			const matching = this.resolveArray();
			return Promise.resolve({
				data: matching,
				error: null,
				count: matching.length,
			}).then(onfulfilled, onrejected);
		}
	}

	const admin = {
		from: (table: keyof FakeDb) => new Query(table),
		rpc: (name: string, args: Record<string, unknown>) => {
			rpcCalls.push({ name, args });
			const draftId = String(args.p_draft_id ?? "");
			const outcome = rpcOutcomes[draftId] ?? { action: "accepted" };
			const data: Record<string, unknown> = { action: outcome.action };
			if (outcome.reason !== undefined) data.reason = outcome.reason;
			if (outcome.action === "accepted") {
				data.message_id = outcome.message_id ?? `msg-${draftId}`;
			}
			return Promise.resolve({ data, error: null });
		},
		// biome-ignore lint/suspicious/noExplicitAny: fake admin client for tests
	} as any;

	return { admin, rpcCalls };
};

const gbcaMeta = () => ({ connector: { id: "gb-customer-agent" } });

const redRow = (overrides: Row = {}): Row => ({
	id: "run-1",
	workspace_id: "ws-1",
	conversation_id: "conv-1",
	inbound_message_id: "in-1",
	draft_id: null,
	run_status: "failed",
	trigger_source: "connector:gb-customer-agent",
	route: "no_reply",
	blocked_reasons: ["connector_run_failed"],
	safety_reasons: [],
	started_at: "2026-07-01T00:00:00.000Z",
	...overrides,
});

const amberRow = (overrides: Row = {}): Row => ({
	id: "draft-1",
	workspace_id: "ws-1",
	conversation_id: "conv-1",
	status: "pending",
	route: "draft_reply",
	proposed_at: "2026-07-01T00:00:00.000Z",
	metadata: gbcaMeta(),
	...overrides,
});

describe("isSafetyBlockedRun", () => {
	it("treats ordinary connector failure markers as NOT safety-blocked", () => {
		expect(
			isSafetyBlockedRun({
				blocked_reasons: ["connector_run_failed"],
				safety_reasons: [],
			}),
		).toBe(false);
		expect(
			isSafetyBlockedRun({ blocked_reasons: ["connector_run_timeout"] }),
		).toBe(false);
	});

	it("flags injection/unsafe blocked_reasons and any safety_reasons", () => {
		expect(isSafetyBlockedRun({ blocked_reasons: ["prompt_injection"] })).toBe(
			true,
		);
		expect(isSafetyBlockedRun({ blocked_reasons: ["unsafe_content"] })).toBe(
			true,
		);
		expect(
			isSafetyBlockedRun({ blocked_reasons: [], safety_reasons: ["anything"] }),
		).toBe(true);
	});
});

describe("buildRetryRegenerationDedupeKey", () => {
	it("differs from the original per-conversation draft-run key (retry prefix + nonce)", () => {
		const key = buildRetryRegenerationDedupeKey({
			workspaceId: "ws-1",
			conversationId: "conv-1",
			inboundMessageId: "in-1",
			retryNonce: "nonce-a",
		});
		expect(key.startsWith("connector-draft-run:retry:")).toBe(true);
		// A different nonce yields a different key — so a retry never collides
		// with the original failed run's (nonce-free) key or a prior batch.
		const other = buildRetryRegenerationDedupeKey({
			workspaceId: "ws-1",
			conversationId: "conv-1",
			inboundMessageId: "in-1",
			retryNonce: "nonce-b",
		});
		expect(key).not.toBe(other);
	});

	it("is deterministic within one nonce (stable across targets in a batch)", () => {
		const a = buildRetryRegenerationDedupeKey({
			workspaceId: "ws-1",
			conversationId: "conv-1",
			inboundMessageId: "in-1",
			retryNonce: "nonce-a",
		});
		const b = buildRetryRegenerationDedupeKey({
			workspaceId: "ws-1",
			conversationId: "conv-1",
			inboundMessageId: "in-1",
			retryNonce: "nonce-a",
		});
		expect(a).toBe(b);
	});
});

describe("enumerateGbAgentRetryTargetsInSupabase", () => {
	it("enumerates REDs (failed, connector, no-draft) and AMBERs (pending GBCA draft_reply)", async () => {
		const db = createDb({
			responder_runs: [redRow()],
			message_drafts: [amberRow()],
		});
		const { admin } = createFakeAdmin(db);
		const targets = await enumerateGbAgentRetryTargetsInSupabase(admin, {
			workspaceId: "ws-1",
		});
		expect(targets.reds).toEqual([
			{ runId: "run-1", conversationId: "conv-1", inboundMessageId: "in-1" },
		]);
		expect(targets.ambers).toEqual([
			{ draftId: "draft-1", conversationId: "conv-1" },
		]);
	});

	it("excludes safety-blocked failed runs from the RED set", async () => {
		const db = createDb({
			responder_runs: [
				redRow({ id: "run-ok" }),
				redRow({ id: "run-injection", blocked_reasons: ["prompt_injection"] }),
				redRow({ id: "run-safety", safety_reasons: ["policy_flag"] }),
			],
		});
		const { admin } = createFakeAdmin(db);
		const targets = await enumerateGbAgentRetryTargetsInSupabase(admin, {
			workspaceId: "ws-1",
		});
		expect(targets.reds.map((r) => r.runId)).toEqual(["run-ok"]);
	});

	it("excludes non-GBCA-owned pending drafts from the AMBER set", async () => {
		const db = createDb({
			message_drafts: [
				amberRow({ id: "draft-gbca" }),
				amberRow({
					id: "draft-other",
					metadata: { connector: { id: "other" } },
				}),
				amberRow({ id: "draft-nometa", metadata: null }),
			],
		});
		const { admin } = createFakeAdmin(db);
		const targets = await enumerateGbAgentRetryTargetsInSupabase(admin, {
			workspaceId: "ws-1",
		});
		expect(targets.ambers.map((a) => a.draftId)).toEqual(["draft-gbca"]);
	});

	it("does not enumerate human_review or opt_out routes, or runs with a draft", async () => {
		const db = createDb({
			responder_runs: [
				redRow({ id: "run-human", route: "human_review" }),
				redRow({ id: "run-optout", route: "opt_out" }),
				redRow({ id: "run-hasdraft", draft_id: "draft-x" }),
			],
			message_drafts: [
				// route is not draft_reply → excluded by the SQL .eq("route","draft_reply")
				amberRow({ id: "draft-human", route: "human_review" }),
			],
		});
		const { admin } = createFakeAdmin(db);
		const targets = await enumerateGbAgentRetryTargetsInSupabase(admin, {
			workspaceId: "ws-1",
		});
		expect(targets.reds).toHaveLength(0);
		expect(targets.ambers).toHaveLength(0);
	});
});

describe("runGbAgentBulkRetryInSupabase", () => {
	it("regenerates REDs with a UNIQUE dedupe key (no collision) and accepts AMBERs", async () => {
		const db = createDb({
			responder_runs: [redRow()],
			message_drafts: [amberRow()],
		});
		const { admin, rpcCalls } = createFakeAdmin(db);
		const regenerateRun = vi.fn(async () => ({
			enqueued: true,
			dedupeKey: "connector-draft-run:retry:abc",
		}));

		const counts = await runGbAgentBulkRetryInSupabase(admin, {
			workspaceId: "ws-1",
			regenerateRun,
		});

		// RED was regenerated via the injected callback.
		expect(regenerateRun).toHaveBeenCalledTimes(1);
		expect(regenerateRun).toHaveBeenCalledWith({
			runId: "run-1",
			conversationId: "conv-1",
			inboundMessageId: "in-1",
		});
		// AMBER was accepted via the accept RPC.
		expect(rpcCalls).toHaveLength(1);
		expect(rpcCalls[0]).toMatchObject({
			name: "accept_message_draft_for_dispatch",
			args: {
				p_workspace_id: "ws-1",
				p_conversation_id: "conv-1",
				p_draft_id: "draft-1",
			},
		});
		expect(counts).toEqual({
			redsRegenerated: 1,
			ambersAccepted: 1,
			blocked: { opted_out: 0, human_review: 0, other: 0 },
			skipped: 0,
		});
	});

	it("counts a RED as skipped (not regenerated) when the callback reports no enqueue", async () => {
		const db = createDb({ responder_runs: [redRow()] });
		const { admin } = createFakeAdmin(db);
		const regenerateRun = vi.fn(async () => ({ enqueued: false }));

		const counts = await runGbAgentBulkRetryInSupabase(admin, {
			workspaceId: "ws-1",
			regenerateRun,
		});

		expect(counts.redsRegenerated).toBe(0);
		expect(counts.skipped).toBe(1);
	});

	it("maps the accept RPC's opted-out / human-review refusals into the blocked counters", async () => {
		const db = createDb({
			message_drafts: [
				amberRow({ id: "draft-ok" }),
				amberRow({ id: "draft-optout" }),
				amberRow({ id: "draft-human" }),
				amberRow({ id: "draft-other" }),
			],
		});
		const { admin } = createFakeAdmin(db, {
			"draft-optout": { action: "send_blocked", reason: "contact_opted_out" },
			"draft-human": { action: "send_blocked", reason: "human_review" },
			"draft-other": { action: "not_pending" },
		});
		const regenerateRun = vi.fn(async () => ({ enqueued: true }));

		const counts = await runGbAgentBulkRetryInSupabase(admin, {
			workspaceId: "ws-1",
			regenerateRun,
		});

		expect(counts.ambersAccepted).toBe(1);
		expect(counts.blocked).toEqual({
			opted_out: 1,
			human_review: 1,
			other: 1,
		});
	});
});
