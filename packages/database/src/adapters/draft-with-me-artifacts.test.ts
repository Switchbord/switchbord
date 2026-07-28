import { describe, expect, it } from "vitest";
import { recordDraftWithMeArtifactsInSupabase } from "./connector-draft-runs";

type Row = Record<string, unknown>;
type FakeDb = { responder_runs: Row[] };

// Minimal Supabase query double mirroring the connector-draft-runs test fake:
// supports insert (with idempotency-key duplicate detection) + select/eq/single.
const createFakeAdmin = (db: FakeDb) => {
	class Query {
		private filters: Array<(row: Row) => boolean> = [];
		private pendingInsert: Row | null = null;
		private selectedColumns: readonly string[] | null = null;
		constructor(private readonly table: keyof FakeDb) {}
		select(clause = "*") {
			if (clause !== "*") {
				this.selectedColumns = clause
					.split(",")
					.map((column) => column.trim())
					.filter(Boolean);
			}
			return this;
		}
		eq(column: string, value: unknown) {
			this.filters.push((row) => row[column] === value);
			return this;
		}
		insert(row: Row) {
			const duplicate = db[this.table].find(
				(existing) =>
					existing.workspace_id === row.workspace_id &&
					existing.idempotency_key === row.idempotency_key,
			);
			if (duplicate) {
				return {
					select: () => ({
						single: () =>
							Promise.resolve({
								data: null,
								error: { code: "23505", message: "duplicate" },
							}),
					}),
				};
			}
			this.pendingInsert = row;
			return this;
		}
		// Mirrors the real Postgres ON CONFLICT DO NOTHING semantics used by
		// recordDraftWithMeArtifactsInSupabase: on a (workspace_id,
		// idempotency_key) conflict, ignoreDuplicates makes the write a no-op
		// and PostgREST returns an EMPTY array (no error) instead of raising
		// 23505 — the whole point of the upsert fix.
		upsert(
			row: Row,
			_options?: { onConflict?: string; ignoreDuplicates?: boolean },
		) {
			const duplicate = db[this.table].find(
				(existing) =>
					existing.workspace_id === row.workspace_id &&
					existing.idempotency_key === row.idempotency_key,
			);
			if (duplicate) {
				return {
					select: () => Promise.resolve({ data: [], error: null }),
				};
			}
			this.pendingInsert = row;
			return {
				select: () => {
					const inserted = {
						id:
							this.pendingInsert?.id ??
							`${String(this.table)}-${db[this.table].length + 1}`,
						...this.pendingInsert,
					};
					db[this.table].push(inserted);
					this.pendingInsert = null;
					return Promise.resolve({
						data: [this.project([inserted])[0]],
						error: null,
					});
				},
			};
		}
		maybeSingle() {
			return Promise.resolve({
				data: this.project(this.rows())[0] ?? null,
				error: null,
			});
		}
		single() {
			if (this.pendingInsert) {
				const row = {
					id:
						this.pendingInsert.id ??
						`${String(this.table)}-${db[this.table].length + 1}`,
					...this.pendingInsert,
				};
				db[this.table].push(row);
				this.pendingInsert = null;
				return Promise.resolve({ data: this.project([row])[0], error: null });
			}
			return Promise.resolve({
				data: this.project(this.rows())[0] ?? null,
				error: null,
			});
		}
		private rows() {
			return db[this.table].filter((row) => this.filters.every((f) => f(row)));
		}
		private project(rows: readonly Row[]) {
			if (!this.selectedColumns) return rows.map((row) => ({ ...row }));
			return rows.map((row) =>
				Object.fromEntries(
					this.selectedColumns?.map((column) => [column, row[column]]) ?? [],
				),
			);
		}
	}
	return { from: (table: keyof FakeDb) => new Query(table) };
};

const baseInput = {
	workspaceId: "ws-1",
	conversationId: "conv-1",
	inboundMessageId: "msg-1",
	operatorUserId: "user-1",
	sessionId: "session-1",
	status: "final" as const,
	trace: [
		{ label: "Reading the conversation", detailType: "event" as const },
		{
			label: "Checked pricing",
			detailType: "decision" as const,
			status: "ok" as const,
		},
	],
	finalDraft: "Ciao Marco, ecco il preventivo.",
};

describe("recordDraftWithMeArtifactsInSupabase", () => {
	it("persists trace + final draft as a workspace-scoped, operator-private responder_runs row", async () => {
		const db: FakeDb = { responder_runs: [] };
		const result = await recordDraftWithMeArtifactsInSupabase(
			createFakeAdmin(db) as never,
			baseInput,
		);

		expect(result.action).toBe("created");
		expect(db.responder_runs).toHaveLength(1);
		const row = db.responder_runs[0] as Row;
		// Workspace-scoped + operator-private.
		expect(row.workspace_id).toBe("ws-1");
		expect(row.conversation_id).toBe("conv-1");
		expect(row.inbound_message_id).toBe("msg-1");
		expect(row.reviewed_by).toBe("user-1");
		// Mode B never creates a customer-visible draft row.
		expect(row.finalizer_action).toBe("skipped_no_draft");
		// Soft-end (PR B): operator-assist artifacts must NOT be stamped
		// route='no_reply' — that metric now means "the responder decided to stay
		// silent". A Mode B row keeps its identity via trigger_source/intent.
		expect(row.route).toBeNull();
		expect(row.trigger_source).toBe("draft_with_me");
		expect(row.intent).toBe("draft_with_me.final");
		// Reasoning + final draft live in metadata.draftWithMe.
		const metadata = row.metadata as {
			draftWithMe: {
				trace: unknown[];
				finalDraft: string;
				operatorUserId: string;
			};
		};
		expect(metadata.draftWithMe.operatorUserId).toBe("user-1");
		expect(metadata.draftWithMe.trace).toHaveLength(2);
		expect(metadata.draftWithMe.finalDraft).toBe(
			"Ciao Marco, ecco il preventivo.",
		);
	});

	it("is idempotent on the per-session key (double submit is a soft no-op)", async () => {
		const db: FakeDb = { responder_runs: [] };
		const first = await recordDraftWithMeArtifactsInSupabase(
			createFakeAdmin(db) as never,
			baseInput,
		);
		const second = await recordDraftWithMeArtifactsInSupabase(
			createFakeAdmin(db) as never,
			baseInput,
		);

		expect(first.action).toBe("created");
		expect(second.action).toBe("duplicate_skipped");
		expect(second.idempotencyKey).toBe(first.idempotencyKey);
		expect(db.responder_runs).toHaveLength(1);
	});

	it("records an error run without a final draft", async () => {
		const db: FakeDb = { responder_runs: [] };
		const result = await recordDraftWithMeArtifactsInSupabase(
			createFakeAdmin(db) as never,
			{
				...baseInput,
				sessionId: "session-err",
				status: "error",
				finalDraft: undefined,
			},
		);

		expect(result.action).toBe("created");
		const row = db.responder_runs[0] as Row;
		expect(row.run_status).toBe("failed");
		const metadata = row.metadata as {
			draftWithMe: { finalDraft: string | null; status: string };
		};
		expect(metadata.draftWithMe.finalDraft).toBeNull();
		expect(metadata.draftWithMe.status).toBe("error");
	});
});
