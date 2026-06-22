import { describe, expect, it } from "vitest";
import {
	queueProactiveDraftInSupabase,
	replaceProactiveDraftInSupabase,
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
};

const createDb = (overrides: Partial<FakeDb> = {}): FakeDb => ({
	outbox_jobs: [],
	conversation_label_links: [],
	...overrides,
});

const createFakeAdmin = (db: FakeDb) => {
	class Query {
		private filters: Array<(row: Row) => boolean> = [];
		private pendingUpsert: {
			row: Row;
			options?: { onConflict?: string; ignoreDuplicates?: boolean };
		} | null = null;
		private pendingUpdate: Row | null = null;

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

		like(column: string, pattern: string) {
			const regex = new RegExp(
				`^${pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*")}$`,
			);
			this.filters.push((row) => regex.test(String(row[column] ?? "")));
			return this;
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
			const matching = db[this.table].filter((row) =>
				this.filters.every((filter) => filter(row)),
			);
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
			payload: { conversationId: "conv-1", inboundMessageId: "msg-1" },
		});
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
});
