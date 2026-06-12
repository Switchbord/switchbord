export type FakeRow = Record<string, unknown>;

export type FakeSupabaseTableStore = Record<string, FakeRow[]>;

const cloneRow = (row: FakeRow): FakeRow => ({ ...row });

export const createFakeSupabaseAdmin = (initial: FakeSupabaseTableStore) => {
	const store: FakeSupabaseTableStore = Object.fromEntries(
		Object.entries(initial).map(([table, rows]) => [table, rows.map(cloneRow)]),
	);

	const getRows = (table: string): FakeRow[] => {
		if (!store[table]) {
			store[table] = [];
		}
		return store[table];
	};

	class Query {
		private filters: Array<(row: FakeRow) => boolean> = [];
		private pendingInsert: FakeRow[] | null = null;
		private pendingUpsert: FakeRow[] | null = null;
		private pendingUpdate: FakeRow | null = null;
		private selectColumns: string | null = null;
		private orderRules: Array<{ column: string; ascending: boolean }> = [];
		private limitCount: number | null = null;
		private ignoreDuplicates = false;
		private onConflict: string[] | null = null;

		constructor(private readonly table: string) {}

		select(columns = "*") {
			this.selectColumns = columns;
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

		in(column: string, values: readonly unknown[]) {
			const allowed = new Set(values);
			this.filters.push((row) => allowed.has(row[column]));
			return this;
		}

		is(column: string, value: unknown) {
			this.filters.push((row) =>
				value === null ? row[column] == null : row[column] === value,
			);
			return this;
		}

		not(column: string, operator: string, value: unknown) {
			if (operator === "is" && value === null) {
				this.filters.push((row) => row[column] != null);
			}
			return this;
		}

		gte(column: string, value: unknown) {
			this.filters.push((row) => String(row[column] ?? "") >= String(value));
			return this;
		}

		lte(column: string, value: unknown) {
			this.filters.push((row) => String(row[column] ?? "") <= String(value));
			return this;
		}

		order(column: string, options?: { ascending?: boolean }) {
			this.orderRules.push({
				column,
				ascending: options?.ascending !== false,
			});
			return this;
		}

		limit(count: number) {
			this.limitCount = count;
			return this;
		}

		insert(value: unknown) {
			this.pendingInsert = Array.isArray(value)
				? (value as FakeRow[])
				: [value as FakeRow];
			return this;
		}

		upsert(
			value: unknown,
			options?: { onConflict?: string; ignoreDuplicates?: boolean },
		) {
			this.pendingUpsert = Array.isArray(value)
				? (value as FakeRow[])
				: [value as FakeRow];
			this.onConflict =
				options?.onConflict?.split(",").map((column) => column.trim()) ?? null;
			this.ignoreDuplicates = options?.ignoreDuplicates === true;
			return this;
		}

		update(value: unknown) {
			this.pendingUpdate = value as FakeRow;
			return this;
		}

		async maybeSingle() {
			const rows = this.execute();
			return { data: rows[0] ?? null, error: null };
		}

		async single() {
			const rows = this.execute();
			const row = rows[0] ?? null;
			return row
				? { data: row, error: null }
				: { data: null, error: { message: "no rows" } };
		}

		// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builders are awaitable in tests.
		then(resolve: (value: { data: FakeRow[]; error: null }) => unknown) {
			return Promise.resolve({ data: this.execute(), error: null }).then(
				resolve,
			);
		}

		private execute(): FakeRow[] {
			if (this.pendingInsert) {
				return this.applyInsert();
			}
			if (this.pendingUpsert) {
				return this.applyUpsert();
			}
			if (this.pendingUpdate) {
				return this.applyUpdate();
			}
			return this.applyProjection(
				this.applyLimit(this.applyOrdering(this.rows())),
			);
		}

		private rows(): FakeRow[] {
			return getRows(this.table).filter((row) =>
				this.filters.every((filter) => filter(row)),
			);
		}

		private applyInsert(): FakeRow[] {
			const tableRows = getRows(this.table);
			const inserted = (this.pendingInsert ?? []).map((row) => {
				const created = {
					id: row.id ?? `${this.table}-${tableRows.length + 1}`,
					created_at: row.created_at ?? "2026-06-09T00:00:00.000Z",
					updated_at: row.updated_at ?? "2026-06-09T00:00:00.000Z",
					...row,
				};
				tableRows.push(created);
				return created;
			});
			this.pendingInsert = null;
			return this.applyProjection(inserted);
		}

		private applyUpsert(): FakeRow[] {
			const tableRows = getRows(this.table);
			const changed: FakeRow[] = [];
			for (const row of this.pendingUpsert ?? []) {
				const existing = this.findConflictRow(tableRows, row);
				if (existing) {
					if (this.ignoreDuplicates) continue;
					Object.assign(existing, row, {
						updated_at: row.updated_at ?? existing.updated_at,
					});
					changed.push(existing);
				} else {
					const created = {
						id: row.id ?? `${this.table}-${tableRows.length + 1}`,
						created_at: row.created_at ?? "2026-06-09T00:00:00.000Z",
						updated_at: row.updated_at ?? "2026-06-09T00:00:00.000Z",
						...row,
					};
					tableRows.push(created);
					changed.push(created);
				}
			}
			this.pendingUpsert = null;
			return this.applyProjection(changed);
		}

		private applyUpdate(): FakeRow[] {
			const matched = this.rows();
			for (const row of matched) {
				Object.assign(row, this.pendingUpdate);
			}
			this.pendingUpdate = null;
			return this.applyProjection(matched);
		}

		private findConflictRow(tableRows: FakeRow[], row: FakeRow) {
			const columns = this.onConflict;
			if (columns && columns.length > 0) {
				return tableRows.find((candidate) =>
					columns.every((column) => candidate[column] === row[column]),
				);
			}
			if (row.id) {
				return tableRows.find((candidate) => candidate.id === row.id);
			}
			return null;
		}

		private applyOrdering(rows: FakeRow[]): FakeRow[] {
			if (this.orderRules.length === 0) return [...rows];
			return [...rows].sort((left, right) => {
				for (const rule of this.orderRules) {
					const l = left[rule.column];
					const r = right[rule.column];
					if (l === r) continue;
					const comparison = String(l ?? "") < String(r ?? "") ? -1 : 1;
					return rule.ascending ? comparison : -comparison;
				}
				return 0;
			});
		}

		private applyLimit(rows: FakeRow[]): FakeRow[] {
			return this.limitCount === null ? rows : rows.slice(0, this.limitCount);
		}

		private applyProjection(rows: FakeRow[]): FakeRow[] {
			if (!this.selectColumns || this.selectColumns === "*") return rows;
			const columns = this.selectColumns
				.split(",")
				.map((column) => column.trim())
				.filter(Boolean);
			if (
				columns.length === 0 ||
				columns.some((column) => column.includes("("))
			) {
				return rows;
			}
			return rows.map((row) =>
				Object.fromEntries(columns.map((column) => [column, row[column]])),
			);
		}
	}

	const admin = {
		from: (table: string) => new Query(table),
		rpc: async () => ({ data: null, error: null }),
	};

	return { admin, store };
};
