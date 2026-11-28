// Bulk contact operations against a recording fake of the supabase-js query
// builder. The fake caps every read at MAX_ROWS rows, like PostgREST
// max_rows (1000), and records the size of every `.in()` list and how many
// contact updates were in flight at once. Synthetic ids only.

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./workspaces", () => ({
	resolveWorkspaceContext: async (
		_admin: unknown,
		input: { readonly workspaceId: string },
	) => ({ workspaceId: input.workspaceId, channelId: "" }),
}));

import {
	BULK_CONTACTS_IN_CHUNK_SIZE,
	BULK_EXPORT_MAX_ROWS,
	BULK_SEGMENT_UPDATE_CONCURRENCY,
	BulkAddToSegmentError,
	bulkAddToSegmentInSupabase,
	bulkDeleteContactsInSupabase,
	bulkExportContactsInSupabase,
	bulkTagContactsInSupabase,
} from "./bulk-contacts";

type FakeRow = Record<string, unknown>;

const MAX_ROWS = 1000;
const WORKSPACE_ID = "3e9c6f4b-1d5a-4b82-9d4e-5f6a7b8c9d0e";
const OTHER_WORKSPACE_ID = "4fad7a5c-2e6b-4c93-8e5f-6a7b8c9d0e1f";
const SEGMENT_ID = "5abe8b6d-3f7c-4da4-9f6a-7b8c9d0e1f2a";
const contactId = (index: number) =>
	`6bcf9c7e-4a8d-4eb5-8a7b-${String(index).padStart(12, "0")}`;
const tagId = (index: number) =>
	`7cd0ad8f-5b9e-4fc6-9b8c-${String(index).padStart(12, "0")}`;

const contactRows = (count: number, overrides: FakeRow = {}): FakeRow[] =>
	Array.from({ length: count }, (_, index) => ({
		id: contactId(index),
		workspace_id: WORKSPACE_ID,
		// Reverse alphabetical by index, with ties, so ordering is exercised.
		name: `Contact ${String(Math.floor((count - index) / 2)).padStart(6, "0")}`,
		phone_e164: `+1555${String(index).padStart(7, "0")}`,
		email: null,
		locale: "en",
		subscriber_status: "subscribed",
		created_at: "2026-01-01T00:00:00.000Z",
		updated_at: "2026-01-01T00:00:00.000Z",
		last_inbound_at: null,
		last_outbound_at: null,
		deleted_at: null,
		metadata: {},
		...overrides,
	}));

const compareValues = (left: unknown, right: unknown): number => {
	if (left === right) return 0;
	if (left == null) return 1;
	if (right == null) return -1;
	return String(left) < String(right) ? -1 : 1;
};

const createRecordingAdmin = (tables: Record<string, FakeRow[]>) => {
	const inLists: Array<{ table: string; column: string; size: number }> = [];
	const writes: Array<{ table: string; kind: string; rows: number }> = [];
	const updates = { inFlight: 0, maxInFlight: 0, count: 0 };
	let failUpdatesAfter = Number.POSITIVE_INFINITY;
	let failUpdateForId: string | null = null;
	let contactsReads = 0;
	let afterContactsRead: ((read: number) => void) | null = null;

	class Query {
		private readonly filters: Array<(row: FakeRow) => boolean> = [];
		private readonly orders: Array<{ column: string; ascending: boolean }> = [];
		private rangeFrom = 0;
		private rangeTo: number | null = null;
		private operation:
			| { readonly kind: "select" }
			| { readonly kind: "update"; readonly patch: FakeRow }
			| { readonly kind: "delete" }
			| { readonly kind: "upsert"; readonly rows: FakeRow[] } = {
			kind: "select",
		};

		constructor(private readonly table: string) {}

		select() {
			return this;
		}

		update(patch: FakeRow) {
			this.operation = { kind: "update", patch };
			return this;
		}

		delete() {
			this.operation = { kind: "delete" };
			return this;
		}

		upsert(rows: FakeRow[]) {
			this.operation = { kind: "upsert", rows };
			return this;
		}

		eq(column: string, value: unknown) {
			this.filters.push((row) => row[column] === value);
			return this;
		}

		is(column: string, value: unknown) {
			this.filters.push((row) => (row[column] ?? null) === value);
			return this;
		}

		in(column: string, values: readonly unknown[]) {
			inLists.push({ table: this.table, column, size: values.length });
			this.filters.push((row) => values.includes(row[column]));
			return this;
		}

		order(column: string, options?: { readonly ascending?: boolean }) {
			this.orders.push({ column, ascending: options?.ascending ?? true });
			return this;
		}

		gt(column: string, value: unknown) {
			this.filters.push((row) => compareValues(row[column], value) > 0);
			return this;
		}

		range(from: number, to: number) {
			this.rangeFrom = from;
			this.rangeTo = to;
			return this;
		}

		limit(count: number) {
			this.rangeTo = this.rangeFrom + count - 1;
			return this;
		}

		// biome-ignore lint/suspicious/noThenProperty: supabase query builders are thenable; the fake models that.
		then(
			resolve: (value: { data: unknown; error: unknown }) => unknown,
			reject?: (reason: unknown) => unknown,
		) {
			return this.execute().then(resolve, reject);
		}

		private matching() {
			return (tables[this.table] ?? []).filter((row) =>
				this.filters.every((filter) => filter(row)),
			);
		}

		private async execute(): Promise<{ data: unknown; error: unknown }> {
			const operation = this.operation;
			if (operation.kind === "update") {
				const isContactMetadataUpdate =
					this.table === "contacts" && "metadata" in operation.patch;
				if (isContactMetadataUpdate) {
					updates.count += 1;
					updates.inFlight += 1;
					updates.maxInFlight = Math.max(updates.maxInFlight, updates.inFlight);
					await new Promise((resolve) => setTimeout(resolve, 2));
					updates.inFlight -= 1;
					const failsById =
						failUpdateForId !== null &&
						this.matching().some((row) => row.id === failUpdateForId);
					if (updates.count > failUpdatesAfter || failsById) {
						return { data: null, error: { message: "update failed" } };
					}
				}
				const hits = this.matching();
				for (const row of hits) Object.assign(row, operation.patch);
				writes.push({ table: this.table, kind: "update", rows: hits.length });
				return { data: null, error: null };
			}
			if (operation.kind === "delete") {
				const hits = new Set(this.matching());
				tables[this.table] = (tables[this.table] ?? []).filter(
					(row) => !hits.has(row),
				);
				writes.push({ table: this.table, kind: "delete", rows: hits.size });
				return { data: null, error: null };
			}
			if (operation.kind === "upsert") {
				const existing = tables[this.table] ?? [];
				for (const row of operation.rows) {
					const duplicate = existing.some(
						(other) =>
							other.contact_id === row.contact_id &&
							other.tag_id === row.tag_id,
					);
					if (!duplicate) existing.push({ ...row });
				}
				tables[this.table] = existing;
				writes.push({
					table: this.table,
					kind: "upsert",
					rows: operation.rows.length,
				});
				return { data: null, error: null };
			}
			let rows = this.matching();
			if (this.orders.length > 0) {
				rows = [...rows].sort((left, right) => {
					for (const { column, ascending } of this.orders) {
						const byColumn = compareValues(left[column], right[column]);
						if (byColumn !== 0) return ascending ? byColumn : -byColumn;
					}
					return 0;
				});
			}
			const end =
				this.rangeTo === null
					? this.rangeFrom + MAX_ROWS
					: Math.min(this.rangeTo + 1, this.rangeFrom + MAX_ROWS);
			const data = rows.slice(this.rangeFrom, end).map((row) => ({ ...row }));
			if (this.table === "contacts") {
				contactsReads += 1;
				// Writes that land between two pages of the same export.
				afterContactsRead?.(contactsReads);
			}
			return { data, error: null };
		}
	}

	return {
		admin: { from: (table: string) => new Query(table) } as never,
		inLists,
		writes,
		updates,
		failUpdatesAfter: (count: number) => {
			failUpdatesAfter = count;
		},
		failUpdateFor: (id: string) => {
			failUpdateForId = id;
		},
		afterContactsRead: (hook: (read: number) => void) => {
			afterContactsRead = hook;
		},
	};
};

const maxInListSize = (fake: ReturnType<typeof createRecordingAdmin>) =>
	Math.max(0, ...fake.inLists.map((entry) => entry.size));

const csvIds = (csv: string) =>
	csv
		.split("\n")
		.slice(1)
		.map((line) => line.split(",")[0]);

const IDS_COUNT = 1000;

let tables: Record<string, FakeRow[]>;

beforeEach(() => {
	tables = {
		contacts: contactRows(IDS_COUNT),
		tags: [0, 1].map((index) => ({
			id: tagId(index),
			workspace_id: WORKSPACE_ID,
		})),
		contact_tag_links: [],
	};
});

describe("bulk contact .in() lists are chunked", () => {
	const ids = Array.from({ length: IDS_COUNT }, (_, index) => contactId(index));

	it("tag add: every .in() list and upsert fits a chunk; all contacts tagged", async () => {
		const fake = createRecordingAdmin(tables);

		const result = await bulkTagContactsInSupabase(
			fake.admin,
			WORKSPACE_ID,
			ids,
			[tagId(0), tagId(1)],
			"add",
		);

		expect(result.contactsAffected).toBe(IDS_COUNT);
		// Before: one .in("id") with all 1000 ids.
		expect(maxInListSize(fake)).toBeLessThanOrEqual(
			BULK_CONTACTS_IN_CHUNK_SIZE,
		);
		expect(tables.contact_tag_links).toHaveLength(IDS_COUNT * 2);
		const upserts = fake.writes.filter((write) => write.kind === "upsert");
		expect(upserts).toHaveLength(Math.ceil(IDS_COUNT / 150));
		expect(Math.max(...upserts.map((write) => write.rows))).toBe(150 * 2);
	});

	it("tag remove: deletes in chunks", async () => {
		tables.contact_tag_links = ids.map((id) => ({
			contact_id: id,
			tag_id: tagId(0),
		}));
		const fake = createRecordingAdmin(tables);

		await bulkTagContactsInSupabase(
			fake.admin,
			WORKSPACE_ID,
			ids,
			[tagId(0)],
			"remove",
		);

		expect(maxInListSize(fake)).toBeLessThanOrEqual(
			BULK_CONTACTS_IN_CHUNK_SIZE,
		);
		expect(tables.contact_tag_links).toHaveLength(0);
	});

	it("delete: verifies and soft-deletes in chunks, only in the workspace", async () => {
		tables.contacts?.push(
			...contactRows(1, {
				id: "8de1be90-6caf-4ad7-8c9d-000000000001",
				workspace_id: OTHER_WORKSPACE_ID,
			}),
		);
		const fake = createRecordingAdmin(tables);

		const result = await bulkDeleteContactsInSupabase(
			fake.admin,
			WORKSPACE_ID,
			[...ids, "8de1be90-6caf-4ad7-8c9d-000000000001"],
		);

		expect(result.contactsDeleted).toBe(IDS_COUNT);
		expect(maxInListSize(fake)).toBeLessThanOrEqual(
			BULK_CONTACTS_IN_CHUNK_SIZE,
		);
		const deleted = (tables.contacts ?? []).filter((row) => row.deleted_at);
		expect(deleted).toHaveLength(IDS_COUNT);
		expect(deleted.every((row) => row.workspace_id === WORKSPACE_ID)).toBe(
			true,
		);
	});

	it("duplicate ids are read once", async () => {
		const fake = createRecordingAdmin(tables);

		const result = await bulkAddToSegmentInSupabase(
			fake.admin,
			WORKSPACE_ID,
			[contactId(1), contactId(1), contactId(2)],
			SEGMENT_ID,
		);

		expect(result.contactsAdded).toBe(2);
		expect(fake.updates.count).toBe(2);
	});
});

describe("bulkAddToSegmentInSupabase", () => {
	it("updates contacts with bounded concurrency instead of one by one", async () => {
		const fake = createRecordingAdmin(tables);
		const ids = Array.from({ length: 40 }, (_, index) => contactId(index));
		const alreadyMember = tables.contacts?.[5];
		if (alreadyMember) alreadyMember.metadata = { segments: [SEGMENT_ID] };

		const result = await bulkAddToSegmentInSupabase(
			fake.admin,
			WORKSPACE_ID,
			ids,
			SEGMENT_ID,
		);

		expect(result.contactsAdded).toBe(40);
		// The contact already in the segment is not written again.
		expect(fake.updates.count).toBe(39);
		// Before: 1 (sequential awaits).
		expect(fake.updates.maxInFlight).toBeGreaterThan(1);
		expect(fake.updates.maxInFlight).toBeLessThanOrEqual(
			BULK_SEGMENT_UPDATE_CONCURRENCY,
		);
		const members = (tables.contacts ?? [])
			.slice(0, 40)
			.filter((row) =>
				((row.metadata as { segments?: string[] }).segments ?? []).includes(
					SEGMENT_ID,
				),
			);
		expect(members).toHaveLength(40);
		expect(tables.contacts?.[0]?.metadata).toEqual({
			segments: [SEGMENT_ID],
		});
	});

	it("throws on a failed update and starts no new update after it", async () => {
		const fake = createRecordingAdmin(tables);
		fake.failUpdatesAfter(3);
		const ids = Array.from({ length: 100 }, (_, index) => contactId(index));

		await expect(
			bulkAddToSegmentInSupabase(fake.admin, WORKSPACE_ID, ids, SEGMENT_ID),
		).rejects.toThrow("bulkAddToSegment update: update failed");
		// At most the updates already in flight when the first failure landed.
		expect(fake.updates.count).toBeLessThan(
			3 + 2 * BULK_SEGMENT_UPDATE_CONCURRENCY,
		);
	});

	it("a partial failure settles every started update and reports how many contacts are in the segment", async () => {
		const fake = createRecordingAdmin(tables);
		fake.failUpdateFor(contactId(14));
		const alreadyMember = tables.contacts?.[30];
		if (alreadyMember) alreadyMember.metadata = { segments: [SEGMENT_ID] };
		const ids = Array.from({ length: 100 }, (_, index) => contactId(index));
		const inSegment = () =>
			(tables.contacts ?? []).filter((row) =>
				((row.metadata as { segments?: string[] }).segments ?? []).includes(
					SEGMENT_ID,
				),
			).length;

		const error = await bulkAddToSegmentInSupabase(
			fake.admin,
			WORKSPACE_ID,
			ids,
			SEGMENT_ID,
		).then(
			() => null,
			(reason: unknown) => reason,
		);

		expect(error).toBeInstanceOf(BulkAddToSegmentError);
		expect((error as Error).message).toBe(
			"bulkAddToSegment update: update failed",
		);
		// Nothing is still in flight once the caller has the error...
		expect(fake.updates.inFlight).toBe(0);
		const settledCount = fake.updates.count;
		const membersAtError = inSegment();
		// ...and the reported count is exactly what landed (plus the contact
		// that was already in the segment).
		expect((error as BulkAddToSegmentError).contactsAdded).toBe(membersAtError);
		expect(membersAtError).toBeGreaterThan(1);
		expect(membersAtError).toBeLessThan(100);
		// No update starts or lands afterwards.
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(fake.updates.count).toBe(settledCount);
		expect(inSegment()).toBe(membersAtError);
	});
});

describe("bulkExportContactsInSupabase", () => {
	it("exports every contact of the workspace past PostgREST max_rows", async () => {
		tables.contacts = contactRows(2_500);
		tables.contacts.push(
			...contactRows(3, { deleted_at: "2026-02-01T00:00:00.000Z" }).map(
				(row, index) => ({
					...row,
					id: `9ef2cfa1-7db0-4be8-9dae-00000000000${index}`,
				}),
			),
		);
		const fake = createRecordingAdmin(tables);

		const result = await bulkExportContactsInSupabase(fake.admin, WORKSPACE_ID);

		// Before: 1000 rows, silently.
		expect(result.rowCount).toBe(2_500);
		expect(result.truncated).toBe(false);
		const ids = csvIds(result.csv);
		expect(ids).toHaveLength(2_500);
		expect(new Set(ids).size).toBe(2_500);
		const names = (tables.contacts ?? [])
			.filter((row) => !row.deleted_at)
			.sort(
				(left, right) =>
					compareValues(left.name, right.name) ||
					compareValues(left.id, right.id),
			)
			.map((row) => row.id);
		expect(ids).toEqual(names);
	});

	it("a contact inserted or renamed between pages is neither repeated nor skipped", async () => {
		tables.contacts = contactRows(2_500);
		const originalIds = (tables.contacts ?? []).map((row) => String(row.id));
		const fake = createRecordingAdmin(tables);
		fake.afterContactsRead((read) => {
			if (read !== 1) return;
			// An inbound message creates a contact that sorts first by name...
			tables.contacts?.push(
				...contactRows(1, {
					id: "6bcf9c7e-4a8d-4eb5-8a7b-999999999999",
					name: "Aaron (new)",
				}),
			);
			// ...and renames one from a later page so it sorts first too.
			const renamed = tables.contacts?.find(
				(row) => row.id === contactId(2_000),
			);
			if (renamed) renamed.name = "Aaron (renamed)";
		});

		const result = await bulkExportContactsInSupabase(fake.admin, WORKSPACE_ID);

		const ids = csvIds(result.csv);
		// Before (offset pages on name, id): one row repeated, one skipped.
		expect(new Set(ids).size).toBe(ids.length);
		for (const id of originalIds) {
			expect(ids.filter((exported) => exported === id)).toHaveLength(1);
		}
		expect(result.rowCount).toBe(ids.length);
	});

	it("stops at BULK_EXPORT_MAX_ROWS (the first ones by id) and says the export is truncated", async () => {
		tables.contacts = contactRows(BULK_EXPORT_MAX_ROWS + 1);
		const fake = createRecordingAdmin(tables);

		const result = await bulkExportContactsInSupabase(fake.admin, WORKSPACE_ID);

		expect(result.rowCount).toBe(BULK_EXPORT_MAX_ROWS);
		expect(result.truncated).toBe(true);
		const ids = csvIds(result.csv);
		expect(ids).toHaveLength(BULK_EXPORT_MAX_ROWS);
		// The contact with the highest id is the one left out.
		expect(ids).not.toContain(contactId(BULK_EXPORT_MAX_ROWS));
	});

	it("an export of exactly BULK_EXPORT_MAX_ROWS is not truncated", async () => {
		tables.contacts = contactRows(BULK_EXPORT_MAX_ROWS);
		const fake = createRecordingAdmin(tables);

		const result = await bulkExportContactsInSupabase(fake.admin, WORKSPACE_ID);

		expect(result.rowCount).toBe(BULK_EXPORT_MAX_ROWS);
		expect(result.truncated).toBe(false);
	});

	it("exports selected ids in chunks, in name order", async () => {
		const fake = createRecordingAdmin(tables);
		const ids = Array.from({ length: 400 }, (_, index) => contactId(index));

		const result = await bulkExportContactsInSupabase(
			fake.admin,
			WORKSPACE_ID,
			ids,
		);

		expect(maxInListSize(fake)).toBeLessThanOrEqual(
			BULK_CONTACTS_IN_CHUNK_SIZE,
		);
		expect(result.rowCount).toBe(400);
		const exported = csvIds(result.csv);
		expect(new Set(exported)).toEqual(new Set(ids));
		const byId = new Map(
			(tables.contacts ?? []).map((row) => [row.id as string, row]),
		);
		const exportedNames = exported.map((id) => byId.get(id as string)?.name);
		expect(exportedNames).toEqual(
			[...exportedNames].sort((left, right) => compareValues(left, right)),
		);
	});
});
