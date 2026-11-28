// BORD-1093: a small in-memory Supabase/PostgREST stand-in for pipeline tests.
//
// Semantics that matter for the M1 fixes and that the older per-file fakes do
// not model:
//   - queries execute when awaited (snapshot at execution time), optionally
//     after a random delay, so concurrent callers really interleave;
//   - `trg_messages_updated_at`: every UPDATE on `messages` bumps `updated_at`;
//   - unique constraints return a 23505 error like Postgres;
//   - one-shot failure injection per table/operation.

type Row = Record<string, unknown>;
type Filter = (row: Row) => boolean;
type Operation = "select" | "insert" | "upsert" | "update" | "delete";

interface FailureRule {
	readonly table: string;
	readonly op: Operation;
	remaining: number;
	readonly message: string;
	readonly when?: (rows: Row[], patch: Row | null) => boolean;
}

export interface FakeSupabaseOptions {
	/** Max random delay per query in ms (0 = resolve on the next microtask). */
	readonly maxDelayMs?: number;
	/** Max random extra microtask hops per query (fast interleaving). */
	readonly maxMicrotaskHops?: number;
	/** Seed for the delay PRNG so interleavings are reproducible. */
	readonly seed?: number;
	readonly uniqueKeys?: Readonly<
		Record<string, ReadonlyArray<readonly string[]>>
	>;
}

const DEFAULT_UNIQUE_KEYS: Record<string, ReadonlyArray<readonly string[]>> = {
	messages: [["workspace_id", "provider_message_id"]],
	message_events: [["workspace_id", "provider_event_id"]],
	outbox_jobs: [["workspace_id", "dedupe_key"]],
	webhook_events: [["dedupe_key"]],
};

const TOUCH_UPDATED_AT = new Set(["messages"]);

/** Column value, with PostgREST `json_col->>key` text access. */
const readColumn = (row: Row, column: string): unknown => {
	const arrow = column.indexOf("->>");
	if (arrow === -1) return row[column];
	const base = row[column.slice(0, arrow)];
	const key = column.slice(arrow + 3);
	if (!base || typeof base !== "object" || Array.isArray(base)) return null;
	const value = (base as Record<string, unknown>)[key];
	return value === undefined || value === null ? null : String(value);
};

export const createFakeSupabase = (
	seed: Record<string, Row[]> = {},
	options: FakeSupabaseOptions = {},
) => {
	const tables: Record<string, Row[]> = {};
	for (const [name, rows] of Object.entries(seed)) {
		tables[name] = rows.map((row) => ({ ...row }));
	}
	const uniqueKeys = { ...DEFAULT_UNIQUE_KEYS, ...(options.uniqueKeys ?? {}) };
	const failures: FailureRule[] = [];
	const calls: Array<{ table: string; op: Operation }> = [];
	/** Same order as `calls`, plus the `.select()` column list (if any). */
	const selections: Array<{
		table: string;
		op: Operation;
		columns: string | undefined;
	}> = [];
	let idCounter = 0;
	let clockMs = Date.parse("2026-11-16T10:00:00.000Z");
	let prng = options.seed ?? 1;
	const random = () => {
		prng = (prng * 1_103_515_245 + 12_345) % 2_147_483_648;
		return prng / 2_147_483_648;
	};
	const tick = () => {
		clockMs += 1;
		return new Date(clockMs).toISOString();
	};
	const rowsOf = (table: string) => {
		tables[table] ??= [];
		return tables[table];
	};
	const delay = async () => {
		const maxDelayMs = options.maxDelayMs ?? 0;
		if (maxDelayMs <= 0) {
			const hops = Math.floor(random() * ((options.maxMicrotaskHops ?? 0) + 1));
			for (let hop = 0; hop <= hops; hop += 1) {
				await Promise.resolve();
			}
			return;
		}
		await new Promise((resolve) =>
			setTimeout(resolve, Math.floor(random() * (maxDelayMs + 1))),
		);
	};
	const takeFailure = (
		table: string,
		op: Operation,
		rows: Row[],
		patch: Row | null = null,
	) => {
		const rule = failures.find(
			(candidate) =>
				candidate.table === table &&
				candidate.op === op &&
				candidate.remaining > 0 &&
				(!candidate.when || candidate.when(rows, patch)),
		);
		if (!rule) return null;
		rule.remaining -= 1;
		return { message: rule.message, code: "XX000" };
	};
	const violatesUnique = (table: string, candidate: Row, ignore?: Row) => {
		for (const columns of uniqueKeys[table] ?? []) {
			if (columns.some((column) => candidate[column] == null)) continue;
			const clash = rowsOf(table).find(
				(row) =>
					row !== ignore &&
					columns.every((column) => row[column] === candidate[column]),
			);
			if (clash) return columns;
		}
		return null;
	};

	class Query implements PromiseLike<{ data: unknown; error: unknown }> {
		private readonly filters: Filter[] = [];
		private op: Operation = "select";
		private payload: Row | Row[] | null = null;
		private upsertOptions: {
			onConflict?: string;
			ignoreDuplicates?: boolean;
		} = {};
		private orderBy: { column: string; ascending: boolean } | null = null;
		private limitCount: number | null = null;
		private returning = false;
		private columns: string | undefined;

		constructor(private readonly table: string) {}

		select(columns?: string, _options?: unknown) {
			if (this.op !== "select") this.returning = true;
			this.columns = columns;
			return this;
		}
		insert(values: Row | Row[]) {
			this.op = "insert";
			this.payload = values;
			return this;
		}
		upsert(
			values: Row | Row[],
			upsertOptions?: { onConflict?: string; ignoreDuplicates?: boolean },
		) {
			this.op = "upsert";
			this.payload = values;
			this.upsertOptions = upsertOptions ?? {};
			return this;
		}
		update(values: Row) {
			this.op = "update";
			this.payload = values;
			return this;
		}
		delete() {
			this.op = "delete";
			return this;
		}
		eq(column: string, value: unknown) {
			this.filters.push((row) => readColumn(row, column) === value);
			return this;
		}
		neq(column: string, value: unknown) {
			this.filters.push((row) => readColumn(row, column) !== value);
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
			} else {
				this.filters.push((row) => row[column] !== value);
			}
			return this;
		}
		in(column: string, values: readonly unknown[]) {
			const set = new Set(values);
			this.filters.push((row) => set.has(row[column]));
			return this;
		}
		gt(column: string, value: unknown) {
			this.filters.push((row) => String(row[column] ?? "") > String(value));
			return this;
		}
		gte(column: string, value: unknown) {
			this.filters.push((row) => String(row[column] ?? "") >= String(value));
			return this;
		}
		lt(column: string, value: unknown) {
			this.filters.push((row) => String(row[column] ?? "") < String(value));
			return this;
		}
		lte(column: string, value: unknown) {
			this.filters.push((row) => String(row[column] ?? "") <= String(value));
			return this;
		}
		like(column: string, pattern: string) {
			const regex = new RegExp(
				`^${pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*")}$`,
			);
			this.filters.push((row) => regex.test(String(row[column] ?? "")));
			return this;
		}
		ilike(column: string, pattern: string) {
			const regex = new RegExp(
				`^${pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*")}$`,
				"i",
			);
			this.filters.push((row) => regex.test(String(row[column] ?? "")));
			return this;
		}
		order(column: string, orderOptions?: { ascending?: boolean }) {
			this.orderBy = { column, ascending: orderOptions?.ascending ?? true };
			return this;
		}
		limit(count: number) {
			this.limitCount = count;
			return this;
		}
		async maybeSingle() {
			const result = await this.execute();
			if (result.error) return { data: null, error: result.error };
			return { data: result.rows[0] ?? null, error: null };
		}
		async single() {
			const result = await this.execute();
			if (result.error) return { data: null, error: result.error };
			const row = result.rows[0];
			return row
				? { data: row, error: null }
				: { data: null, error: { message: "no rows", code: "PGRST116" } };
		}
		// biome-ignore lint/suspicious/noThenProperty: fake PostgREST builders are awaitable like the real client.
		then<TResult1, TResult2 = never>(
			onfulfilled?: (value: {
				data: unknown;
				error: unknown;
			}) => TResult1 | PromiseLike<TResult1>,
			onrejected?: (reason: unknown) => TResult2 | PromiseLike<TResult2>,
		): PromiseLike<TResult1 | TResult2> {
			return this.execute()
				.then((result) => ({
					data: result.error
						? null
						: this.op === "select" || this.returning
							? result.rows
							: null,
					error: result.error,
				}))
				.then(onfulfilled, onrejected);
		}

		private matching() {
			return rowsOf(this.table).filter((row) =>
				this.filters.every((filter) => filter(row)),
			);
		}

		private async execute(): Promise<{
			rows: Row[];
			error: { message: string; code?: string } | null;
		}> {
			await delay();
			calls.push({ table: this.table, op: this.op });
			selections.push({
				table: this.table,
				op: this.op,
				columns: this.columns,
			});
			const table = rowsOf(this.table);
			if (this.op === "select") {
				let rows = this.matching();
				const failure = takeFailure(this.table, "select", rows);
				if (failure) return { rows: [], error: failure };
				if (this.orderBy) {
					const { column, ascending } = this.orderBy;
					rows = [...rows].sort((left, right) => {
						const a = String(left[column] ?? "");
						const b = String(right[column] ?? "");
						return ascending ? a.localeCompare(b) : b.localeCompare(a);
					});
				}
				if (this.limitCount !== null) rows = rows.slice(0, this.limitCount);
				return { rows: rows.map((row) => ({ ...row })), error: null };
			}
			if (this.op === "insert" || this.op === "upsert") {
				const entries = Array.isArray(this.payload)
					? this.payload
					: [this.payload ?? {}];
				const failure = takeFailure(this.table, this.op, entries);
				if (failure) return { rows: [], error: failure };
				const written: Row[] = [];
				for (const entry of entries) {
					const conflictColumns =
						this.op === "upsert" && this.upsertOptions.onConflict
							? this.upsertOptions.onConflict
									.split(",")
									.map((column) => column.trim())
							: null;
					const existing = conflictColumns
						? table.find((row) =>
								conflictColumns.every(
									(column) => row[column] === entry[column],
								),
							)
						: undefined;
					if (existing) {
						if (this.upsertOptions.ignoreDuplicates) continue;
						Object.assign(existing, entry);
						written.push({ ...existing });
						continue;
					}
					const now = tick();
					const created: Row = {
						id: `${this.table}-${++idCounter}`,
						created_at: now,
						updated_at: now,
						...entry,
					};
					const clash = violatesUnique(this.table, created);
					if (clash) {
						return {
							rows: [],
							error: {
								code: "23505",
								message: `duplicate key value violates unique constraint "${this.table}_${clash.join("_")}_key"`,
							},
						};
					}
					table.push(created);
					written.push({ ...created });
				}
				return { rows: written, error: null };
			}
			if (this.op === "update") {
				const matched = this.matching();
				const failure = takeFailure(
					this.table,
					"update",
					matched,
					this.payload as Row,
				);
				if (failure) return { rows: [], error: failure };
				const patch = this.payload as Row;
				for (const row of matched) {
					const clash = violatesUnique(this.table, { ...row, ...patch }, row);
					if (clash) {
						return {
							rows: [],
							error: {
								code: "23505",
								message: `duplicate key value violates unique constraint "${this.table}_${clash.join("_")}_key"`,
							},
						};
					}
				}
				for (const row of matched) {
					Object.assign(row, patch);
					if (TOUCH_UPDATED_AT.has(this.table)) row.updated_at = tick();
				}
				return { rows: matched.map((row) => ({ ...row })), error: null };
			}
			const matched = this.matching();
			const failure = takeFailure(this.table, "delete", matched);
			if (failure) return { rows: [], error: failure };
			tables[this.table] = table.filter((row) => !matched.includes(row));
			return { rows: matched.map((row) => ({ ...row })), error: null };
		}
	}

	const admin = {
		from: (table: string) => new Query(table),
		rpc: async () => ({ data: null, error: null }),
		channel: () => ({}),
		removeChannel: async () => undefined,
	};

	return {
		// biome-ignore lint/suspicious/noExplicitAny: structural stand-in for SupabaseClient<Database>.
		admin: admin as any,
		tables,
		rows: rowsOf,
		calls,
		selections,
		failOnce: (
			table: string,
			op: Operation,
			message = "injected failure",
			when?: (rows: Row[], patch: Row | null) => boolean,
			times = 1,
		) => {
			failures.push({ table, op, remaining: times, message, when });
		},
	};
};
