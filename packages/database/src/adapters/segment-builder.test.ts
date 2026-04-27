import type { SegmentDefinition } from "@repo/domain";
import { describe, expect, it } from "vitest";
import {
	buildSegmentQuery,
	getSegmentContactCount,
	previewSegment,
} from "./segment-builder";

type Row = Record<string, unknown>;

type FakeDb = {
	channels: Row[];
	contact_field_definitions: Row[];
	contacts: Row[];
	contact_tag_links: Row[];
	tags: Row[];
};

const createFakeAdmin = (seed: Partial<FakeDb>) => {
	const db: FakeDb = {
		channels: [],
		contact_field_definitions: [],
		contacts: [],
		contact_tag_links: [],
		tags: [],
		...seed,
	};

	class Query {
		private filters: Array<(row: Row) => boolean> = [];
		private orderBy: { column: string; ascending: boolean } | null = null;
		private limitCount: number | null = null;
		private selectedColumns: string[] | null = null;

		constructor(private readonly table: keyof FakeDb) {}

		select(clause = "*") {
			this.selectedColumns =
				clause === "*"
					? null
					: clause.split(",").map((column) => column.trim());
			return this;
		}

		eq(column: string, value: unknown) {
			this.filters.push((row) => readColumn(row, column) === value);
			return this;
		}

		in(column: string, values: readonly unknown[]) {
			const valueSet = new Set(values);
			this.filters.push((row) => valueSet.has(readColumn(row, column)));
			return this;
		}

		ilike(column: string, pattern: string) {
			const needle = pattern.replaceAll("%", "").toLowerCase();
			const startsOnly = pattern.endsWith("%") && !pattern.startsWith("%");
			this.filters.push((row) => {
				const value = String(readColumn(row, column) ?? "").toLowerCase();
				return startsOnly ? value.startsWith(needle) : value.includes(needle);
			});
			return this;
		}

		contains(column: string, value: Record<string, unknown>) {
			this.filters.push((row) => {
				const actual = readColumn(row, column);
				if (!actual || typeof actual !== "object" || Array.isArray(actual)) {
					return false;
				}
				return Object.entries(value).every(
					([key, expected]) =>
						(actual as Record<string, unknown>)[key] === expected,
				);
			});
			return this;
		}

		not(column: string, operator: string, value: unknown) {
			if (operator === "is" && value === null) {
				this.filters.push((row) => readColumn(row, column) !== null);
			}
			return this;
		}

		gt(column: string, value: unknown) {
			this.filters.push(
				(row) => String(readColumn(row, column)) > String(value),
			);
			return this;
		}

		lt(column: string, value: unknown) {
			this.filters.push(
				(row) => String(readColumn(row, column)) < String(value),
			);
			return this;
		}

		order(
			column: string,
			options: { ascending?: boolean; nullsFirst?: boolean } = {},
		) {
			this.orderBy = { column, ascending: options.ascending ?? true };
			return this;
		}

		limit(count: number) {
			this.limitCount = count;
			return this;
		}

		maybeSingle() {
			return Promise.resolve({ data: this.rows()[0] ?? null, error: null });
		}

		// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builders are awaitable in adapter tests.
		then(resolve: (value: { data: Row[]; error: null }) => unknown) {
			return Promise.resolve({ data: this.rows(), error: null }).then(resolve);
		}

		private rows() {
			let rows = db[this.table].filter((row) =>
				this.filters.every((filter) => filter(row)),
			);
			if (this.orderBy) {
				const { column, ascending } = this.orderBy;
				rows = [...rows].sort((left, right) => {
					const leftValue = String(readColumn(left, column) ?? "");
					const rightValue = String(readColumn(right, column) ?? "");
					return ascending
						? leftValue.localeCompare(rightValue)
						: rightValue.localeCompare(leftValue);
				});
			}
			if (this.limitCount !== null) rows = rows.slice(0, this.limitCount);
			return rows.map((row) => this.project(row));
		}

		private project(row: Row) {
			if (!this.selectedColumns) return row;
			return Object.fromEntries(
				this.selectedColumns.map((column) => [column, readColumn(row, column)]),
			);
		}
	}

	return {
		db,
		admin: {
			from(table: keyof FakeDb) {
				if (!(table in db))
					throw new Error(`missing fake table: ${String(table)}`);
				return new Query(table);
			},
		},
	};
};

const readColumn = (row: Row, column: string): unknown => {
	if (!column.includes("->>")) return row[column];
	const [base, key] = column.split("->>");
	const source = row[base];
	if (!source || typeof source !== "object" || Array.isArray(source))
		return undefined;
	return (source as Record<string, unknown>)[key];
};

const baseContacts: Row[] = [
	{
		id: "under-age",
		workspace_id: "ws-1",
		name: "Under Age",
		phone_e164: "+15550000001",
		metadata: { age: 17, birthday: "2010-01-01", city: "New York" },
	},
	{
		id: "adult-number",
		workspace_id: "ws-1",
		name: "Adult Number",
		phone_e164: "+15550000002",
		metadata: { age: 21, birthday: "1990-06-15", city: "new york" },
	},
	{
		id: "adult-string",
		workspace_id: "ws-1",
		name: "Adult String",
		phone_e164: "+15550000003",
		metadata: { age: "30", birthday: "1985-12-31", city: "Yorkshire" },
	},
	{
		id: "non-numeric-age",
		workspace_id: "ws-1",
		name: "Non Numeric Age",
		phone_e164: "+15550000004",
		metadata: { age: "unknown", birthday: "not-a-date", city: "Boston" },
	},
	{
		id: "other-workspace",
		workspace_id: "ws-2",
		name: "Other Workspace",
		phone_e164: "+15550000005",
		metadata: { age: 99, birthday: "1900-01-01", city: "New York" },
	},
];

const createSegmentAdmin = (contacts: Row[] = baseContacts) =>
	createFakeAdmin({
		channels: [
			{ id: "channel-1", workspace_id: "ws-1", created_at: "2026-01-01" },
		],
		contact_field_definitions: [
			{
				id: "field-age",
				workspace_id: "ws-1",
				name: "age",
				field_type: "number",
			},
			{
				id: "field-birthday",
				workspace_id: "ws-1",
				name: "birthday",
				field_type: "date",
			},
			{
				id: "field-city",
				workspace_id: "ws-1",
				name: "city",
				field_type: "text",
			},
		],
		contacts,
		tags: [
			{ id: "tag-vip", workspace_id: "ws-1", label: "vip" },
			{ id: "tag-other", workspace_id: "ws-2", label: "vip" },
		],
		contact_tag_links: [
			{ contact_id: "adult-number", tag_id: "tag-vip" },
			{ contact_id: "other-workspace", tag_id: "tag-other" },
		],
	});

const idsFor = async (segment: SegmentDefinition) => {
	const { admin } = createSegmentAdmin();
	const rows = await buildSegmentQuery(admin as never, "ws-1", segment);
	return rows.map((row) => row.id).sort();
};

describe("buildSegmentQuery custom field operators", () => {
	it("compares numeric custom fields with gt/lt and ignores non-numeric values", async () => {
		await expect(
			idsFor({
				logic: "and",
				filters: [{ field: "custom_fields", operator: "gt", value: "age=18" }],
			}),
		).resolves.toEqual(["adult-number", "adult-string"]);

		await expect(
			idsFor({
				logic: "and",
				filters: [{ field: "custom_fields", operator: "lt", value: "age=18" }],
			}),
		).resolves.toEqual(["under-age"]);
	});

	it("compares date custom fields with gt/lt when values are date-like", async () => {
		await expect(
			idsFor({
				logic: "and",
				filters: [
					{
						field: "custom_fields",
						operator: "lt",
						value: "birthday=2000-01-01",
					},
				],
			}),
		).resolves.toEqual(["adult-number", "adult-string"]);
	});

	it("matches custom field equals by key/value and contains by substring case-insensitively", async () => {
		await expect(
			idsFor({
				logic: "and",
				filters: [
					{ field: "custom_fields", operator: "equals", value: "age=21" },
				],
			}),
		).resolves.toEqual(["adult-number"]);

		await expect(
			idsFor({
				logic: "and",
				filters: [
					{ field: "custom_fields", operator: "contains", value: "city=york" },
				],
			}),
		).resolves.toEqual(["adult-number", "adult-string", "under-age"]);
	});

	it("rejects greater-than/less-than string custom field comparisons", async () => {
		const { admin } = createSegmentAdmin();
		await expect(
			buildSegmentQuery(admin as never, "ws-1", {
				logic: "and",
				filters: [
					{ field: "custom_fields", operator: "gt", value: "city=Boston" },
				],
			}),
		).rejects.toThrow(/custom_fields gt is unsupported for text fields/);
	});

	it("keeps preview/count/materialization on the same resolver and same contact set", async () => {
		const segment: SegmentDefinition = {
			logic: "and",
			filters: [{ field: "custom_fields", operator: "gt", value: "age=18" }],
		};
		const { admin } = createSegmentAdmin();

		const contacts = await buildSegmentQuery(admin as never, "ws-1", segment);
		const preview = await previewSegment(admin as never, "ws-1", segment);
		const count = await getSegmentContactCount(admin as never, "ws-1", segment);

		expect(contacts.map((contact) => contact.id).sort()).toEqual([
			"adult-number",
			"adult-string",
		]);
		expect(preview.count).toBe(contacts.length);
		expect(count).toBe(contacts.length);
		expect(
			preview.sampleContacts.map((contact) => contact.phone).sort(),
		).toEqual(contacts.map((contact) => contact.phone_e164).sort());
	});

	it("preserves tag filters and keeps tag resolution workspace scoped", async () => {
		await expect(
			idsFor({
				logic: "and",
				filters: [{ field: "tags", operator: "in", value: ["vip"] }],
			}),
		).resolves.toEqual(["adult-number"]);
	});
});
