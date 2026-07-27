import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import type { Database } from "../../../types";
import {
	CONTACT_TOUCHPOINT_BODY_PREVIEW_MAX,
	type ContactTouchpointCursor,
	listContactTouchpoints,
	type RecordContactTouchpointInput,
	recordContactTouchpoint,
} from "../contact-touchpoints";

type Row = Record<string, unknown>;

type QueryResult = {
	data: Row[] | Row | null;
	error: { message: string } | null;
};

/**
 * In-memory fake that models:
 * - upsert(..., { onConflict: "workspace_id,channel,external_id", ignoreDuplicates })
 * - insert().select().single()
 * - select with eq / or / order / limit / maybeSingle
 *
 * Mirrors the partial unique index: only rows with non-null external_id are
 * deduped on (workspace_id, channel, external_id).
 */
class FakeTouchpointsQuery {
	private filters: Array<{ col: string; val: unknown }> = [];
	private before: ContactTouchpointCursor | null = null;
	private orderSpecs: Array<{ col: string; ascending: boolean }> = [];
	private limitN: number | null = null;
	private mode: "select" | "insert" | "upsert" = "select";
	private pendingRows: Row[] = [];
	private ignoreDuplicates = false;
	private wantSingle = false;
	private wantMaybeSingle = false;

	constructor(
		private readonly store: Row[],
		private readonly nextId: () => string,
	) {}

	select(_cols?: string) {
		return this;
	}

	insert(payload: Row | Row[]) {
		this.mode = "insert";
		this.pendingRows = Array.isArray(payload) ? payload : [payload];
		return this;
	}

	upsert(
		payload: Row | Row[],
		options?: { onConflict?: string; ignoreDuplicates?: boolean },
	) {
		this.mode = "upsert";
		this.pendingRows = Array.isArray(payload) ? payload : [payload];
		this.ignoreDuplicates = options?.ignoreDuplicates === true;
		return this;
	}

	eq(col: string, val: unknown) {
		this.filters.push({ col, val });
		return this;
	}

	or(expression: string) {
		// Expected: occurred_at.lt.<ts>,and(occurred_at.eq.<ts>,id.lt.<id>)
		const ltMatch = expression.match(
			/^occurred_at\.lt\.([^,]+),and\(occurred_at\.eq\.\1,id\.lt\.([^)]+)\)$/,
		);
		if (!ltMatch) {
			throw new Error(`unsupported or() expression: ${expression}`);
		}
		this.before = { occurredAt: ltMatch[1], id: ltMatch[2] };
		return this;
	}

	order(col: string, opts?: { ascending?: boolean }) {
		this.orderSpecs.push({
			col,
			ascending: opts?.ascending !== false,
		});
		return this;
	}

	limit(n: number) {
		this.limitN = n;
		return this;
	}

	single() {
		this.wantSingle = true;
		return this.execute();
	}

	maybeSingle() {
		this.wantMaybeSingle = true;
		return this.execute();
	}

	// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builders are awaitable in adapter tests.
	then<TResult1 = QueryResult, TResult2 = never>(
		onfulfilled?:
			| ((value: QueryResult) => TResult1 | PromiseLike<TResult1>)
			| null,
		onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
	): Promise<TResult1 | TResult2> {
		return this.execute().then(onfulfilled, onrejected);
	}

	private dedupeKey(row: Row): string | null {
		const externalId = row.external_id;
		if (typeof externalId !== "string" || externalId.length === 0) return null;
		return `${row.workspace_id}|${row.channel}|${externalId}`;
	}

	private matchesKeysetBefore(
		row: Row,
		before: ContactTouchpointCursor,
	): boolean {
		const occurredAt = String(row.occurred_at);
		const id = String(row.id);
		if (occurredAt < before.occurredAt) return true;
		if (occurredAt === before.occurredAt && id < before.id) return true;
		return false;
	}

	private materialize(pending: Row): Row {
		return {
			id: this.nextId(),
			created_at: "2026-07-22T12:00:00.000Z",
			metadata: {},
			summary: null,
			body_preview: null,
			conversation_id: null,
			message_id: null,
			call_event_id: null,
			external_id: null,
			...pending,
		};
	}

	private runSelect(): QueryResult {
		let matched = this.store.filter((row) =>
			this.filters.every((f) => row[f.col] === f.val),
		);
		if (this.before) {
			matched = matched.filter((row) =>
				this.matchesKeysetBefore(row, this.before as ContactTouchpointCursor),
			);
		}

		const specs = this.orderSpecs.length
			? this.orderSpecs
			: [
					{ col: "occurred_at", ascending: false },
					{ col: "id", ascending: false },
				];

		matched = [...matched].sort((a, b) => {
			for (const spec of specs) {
				const av = String(a[spec.col] ?? "");
				const bv = String(b[spec.col] ?? "");
				if (av === bv) continue;
				const cmp = av < bv ? -1 : 1;
				return spec.ascending ? cmp : -cmp;
			}
			return 0;
		});

		if (this.limitN != null) {
			matched = matched.slice(0, this.limitN);
		}

		if (this.wantSingle || this.wantMaybeSingle) {
			return { data: matched[0] ?? null, error: null };
		}
		return { data: matched, error: null };
	}

	private execute(): Promise<QueryResult> {
		if (this.mode === "insert") {
			const inserted: Row[] = [];
			for (const pending of this.pendingRows) {
				const material = this.materialize(pending);
				this.store.push(material);
				inserted.push(material);
			}
			if (this.wantSingle) {
				return Promise.resolve({ data: inserted[0] ?? null, error: null });
			}
			return Promise.resolve({ data: inserted, error: null });
		}

		if (this.mode === "upsert") {
			const out: Row[] = [];
			for (const pending of this.pendingRows) {
				const key = this.dedupeKey(pending);
				if (key && this.ignoreDuplicates) {
					const existing = this.store.find((r) => this.dedupeKey(r) === key);
					if (existing) {
						// ignoreDuplicates → empty result set for the conflicted row
						continue;
					}
				}
				const material = this.materialize(pending);
				this.store.push(material);
				out.push(material);
			}
			return Promise.resolve({ data: out, error: null });
		}

		return Promise.resolve(this.runSelect());
	}
}

const createFakeAdmin = () => {
	const rows: Row[] = [];
	let seq = 0;
	const nextId = () => {
		seq += 1;
		return `tp-${String(seq).padStart(3, "0")}`;
	};

	const from = vi.fn(
		(_table: string) => new FakeTouchpointsQuery(rows, nextId),
	);
	const admin = { from } as unknown as SupabaseClient<Database>;
	return { admin, rows, from };
};

const baseInput = (
	overrides: Partial<RecordContactTouchpointInput> = {},
): RecordContactTouchpointInput => ({
	workspaceId: "ws-1",
	contactId: "ct-1",
	channel: "whatsapp",
	direction: "inbound",
	occurredAt: "2026-07-22T10:00:00.000Z",
	summary: "Customer said hi",
	bodyPreview: "hi there",
	externalId: "wamid.ABC",
	...overrides,
});

describe("recordContactTouchpoint", () => {
	it("inserts a new row and returns inserted: true", async () => {
		const { admin, rows } = createFakeAdmin();
		const result = await recordContactTouchpoint(admin, baseInput());

		expect(result.inserted).toBe(true);
		expect(result.touchpoint).toMatchObject({
			workspaceId: "ws-1",
			contactId: "ct-1",
			channel: "whatsapp",
			direction: "inbound",
			occurredAt: "2026-07-22T10:00:00.000Z",
			summary: "Customer said hi",
			bodyPreview: "hi there",
			externalId: "wamid.ABC",
		});
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			workspace_id: "ws-1",
			contact_id: "ct-1",
			channel: "whatsapp",
			external_id: "wamid.ABC",
			occurred_at: "2026-07-22T10:00:00.000Z",
		});
	});

	it("is idempotent on the same (workspace, channel, external_id)", async () => {
		const { admin, rows } = createFakeAdmin();
		const first = await recordContactTouchpoint(admin, baseInput());
		const second = await recordContactTouchpoint(
			admin,
			baseInput({
				summary: "replayed webhook",
				bodyPreview: "should not replace",
				occurredAt: "2026-07-22T11:00:00.000Z",
			}),
		);

		expect(first.inserted).toBe(true);
		expect(second.inserted).toBe(false);
		expect(second.touchpoint?.id).toBe(first.touchpoint?.id);
		expect(second.touchpoint?.summary).toBe("Customer said hi");
		expect(rows).toHaveLength(1);
	});

	it("allows multiple rows when external_id is absent", async () => {
		const { admin, rows } = createFakeAdmin();
		const a = await recordContactTouchpoint(
			admin,
			baseInput({ externalId: null, summary: "note 1" }),
		);
		const b = await recordContactTouchpoint(
			admin,
			baseInput({ externalId: null, summary: "note 2" }),
		);

		expect(a.inserted).toBe(true);
		expect(b.inserted).toBe(true);
		expect(a.touchpoint?.id).not.toBe(b.touchpoint?.id);
		expect(rows).toHaveLength(2);
	});

	it("truncates body_preview to CONTACT_TOUCHPOINT_BODY_PREVIEW_MAX", async () => {
		const { admin, rows } = createFakeAdmin();
		const long = "x".repeat(CONTACT_TOUCHPOINT_BODY_PREVIEW_MAX + 40);
		await recordContactTouchpoint(
			admin,
			baseInput({ bodyPreview: long, externalId: "wamid.long" }),
		);
		expect(String(rows[0].body_preview)).toHaveLength(
			CONTACT_TOUCHPOINT_BODY_PREVIEW_MAX,
		);
	});

	it("rejects invalid channel", async () => {
		const { admin } = createFakeAdmin();
		await expect(
			recordContactTouchpoint(
				admin,
				baseInput({
					// @ts-expect-error intentional invalid channel
					channel: "carrier-pigeon",
				}),
			),
		).rejects.toThrow(/invalid channel/);
	});
});

describe("listContactTouchpoints", () => {
	const seed = async (
		admin: SupabaseClient<Database>,
		items: Array<{ occurredAt: string; externalId: string; summary: string }>,
	) => {
		for (const item of items) {
			await recordContactTouchpoint(
				admin,
				baseInput({
					occurredAt: item.occurredAt,
					externalId: item.externalId,
					summary: item.summary,
				}),
			);
		}
	};

	it("returns newest first by occurred_at", async () => {
		const { admin } = createFakeAdmin();
		await seed(admin, [
			{
				occurredAt: "2026-07-22T08:00:00.000Z",
				externalId: "old",
				summary: "old",
			},
			{
				occurredAt: "2026-07-22T12:00:00.000Z",
				externalId: "new",
				summary: "new",
			},
			{
				occurredAt: "2026-07-22T10:00:00.000Z",
				externalId: "mid",
				summary: "mid",
			},
		]);

		const page = await listContactTouchpoints(admin, {
			workspaceId: "ws-1",
			contactId: "ct-1",
			limit: 10,
		});

		expect(page.touchpoints.map((t) => t.summary)).toEqual([
			"new",
			"mid",
			"old",
		]);
		expect(page.nextBefore).toBeNull();
	});

	it("keyset-paginates with before cursor (no offset)", async () => {
		const { admin } = createFakeAdmin();
		await seed(admin, [
			{
				occurredAt: "2026-07-22T15:00:00.000Z",
				externalId: "t5",
				summary: "t5",
			},
			{
				occurredAt: "2026-07-22T14:00:00.000Z",
				externalId: "t4",
				summary: "t4",
			},
			{
				occurredAt: "2026-07-22T13:00:00.000Z",
				externalId: "t3",
				summary: "t3",
			},
			{
				occurredAt: "2026-07-22T12:00:00.000Z",
				externalId: "t2",
				summary: "t2",
			},
			{
				occurredAt: "2026-07-22T11:00:00.000Z",
				externalId: "t1",
				summary: "t1",
			},
		]);

		const page1 = await listContactTouchpoints(admin, {
			workspaceId: "ws-1",
			contactId: "ct-1",
			limit: 2,
		});
		expect(page1.touchpoints.map((t) => t.summary)).toEqual(["t5", "t4"]);
		expect(page1.nextBefore).toEqual({
			occurredAt: page1.touchpoints[1].occurredAt,
			id: page1.touchpoints[1].id,
		});

		const page2 = await listContactTouchpoints(admin, {
			workspaceId: "ws-1",
			contactId: "ct-1",
			limit: 2,
			before: page1.nextBefore,
		});
		expect(page2.touchpoints.map((t) => t.summary)).toEqual(["t3", "t2"]);
		expect(page2.nextBefore).not.toBeNull();

		const page3 = await listContactTouchpoints(admin, {
			workspaceId: "ws-1",
			contactId: "ct-1",
			limit: 2,
			before: page2.nextBefore,
		});
		expect(page3.touchpoints.map((t) => t.summary)).toEqual(["t1"]);
		expect(page3.nextBefore).toBeNull();
	});

	it("scopes listing to workspace + contact", async () => {
		const { admin } = createFakeAdmin();
		await recordContactTouchpoint(
			admin,
			baseInput({ contactId: "ct-1", externalId: "a", summary: "mine" }),
		);
		await recordContactTouchpoint(
			admin,
			baseInput({ contactId: "ct-2", externalId: "b", summary: "other" }),
		);
		await recordContactTouchpoint(
			admin,
			baseInput({
				workspaceId: "ws-2",
				contactId: "ct-1",
				externalId: "c",
				summary: "foreign",
			}),
		);

		const page = await listContactTouchpoints(admin, {
			workspaceId: "ws-1",
			contactId: "ct-1",
		});
		expect(page.touchpoints.map((t) => t.summary)).toEqual(["mine"]);
	});

	it("breaks ties on id when occurred_at collides", async () => {
		const { admin, rows } = createFakeAdmin();
		// Force same occurred_at; fake assigns increasing ids so DESC id wins.
		await recordContactTouchpoint(
			admin,
			baseInput({
				occurredAt: "2026-07-22T10:00:00.000Z",
				externalId: "first",
				summary: "first",
			}),
		);
		await recordContactTouchpoint(
			admin,
			baseInput({
				occurredAt: "2026-07-22T10:00:00.000Z",
				externalId: "second",
				summary: "second",
			}),
		);
		expect(rows).toHaveLength(2);

		const page = await listContactTouchpoints(admin, {
			workspaceId: "ws-1",
			contactId: "ct-1",
			limit: 1,
		});
		// Higher id first under (occurred_at DESC, id DESC).
		expect(page.touchpoints[0].summary).toBe("second");
		const page2 = await listContactTouchpoints(admin, {
			workspaceId: "ws-1",
			contactId: "ct-1",
			limit: 1,
			before: page.nextBefore,
		});
		expect(page2.touchpoints[0].summary).toBe("first");
	});
});
