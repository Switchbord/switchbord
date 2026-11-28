// In-memory PostgREST query builder for inbox read-path tests (synthetic data
// only). It models what the conversation read paths rely on:
//   - filters: eq, neq, in, is, not(…, "is", null), gt/gte/lt/lte and `or()`
//     with nested and()/in.() (PostgREST logic syntax);
//   - multi-column order, limit, range, maybeSingle/single, update;
//   - PostgREST max_rows (default 1000): every non-head read is capped, like
//     the real server, so a test can see what an unbounded select returns;
//   - head counts (`select(…, { count: "exact", head: true })`);
//   - embedded resources declared in `relations`, with their own filters
//     (`eq("messages.workspace_id", …)`) and `referencedTable` order/limit.
// Every executed query is one call in the active request scope (after
// `latencyMs`), so a test reads calls and waves like the Server-Timing header.

import { trackSupabaseCall } from "../../../request-scope";

type Row = Record<string, unknown>;
type Predicate = (row: Row) => boolean;

export interface FakeRelation {
	/** The embedded table. */
	readonly table: string;
	/** Column of the embedded table that points at the parent row. */
	readonly foreignKey: string;
	/** Parent column it points at (default `id`). */
	readonly parentKey?: string;
}

export interface FakeCall {
	readonly table: string;
	readonly op: "select" | "update";
	readonly select: string;
	readonly head: boolean;
	readonly count: string | null;
	/** `column op value` strings, in call order (or-filters as `or(…)`). */
	readonly filters: readonly string[];
	readonly orders: readonly string[];
	readonly limit: number | null;
	readonly referencedLimits: Readonly<Record<string, number>>;
}

export interface FakePostgrestBuilderOptions {
	readonly latencyMs?: number;
	/** Extra latency for some queries (e.g. a slow write), in ms. */
	readonly extraLatencyMs?: (
		table: string,
		op: "select" | "update",
	) => number | undefined;
	readonly maxRows?: number;
	/** `"<parent table>.<embed name>"` → relation. */
	readonly relations?: Readonly<Record<string, FakeRelation>>;
}

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T/;

const compareValues = (left: unknown, right: unknown): number => {
	if (typeof left === "number" || typeof right === "number") {
		return Number(left) - Number(right);
	}
	const leftText = String(left ?? "");
	const rightText = String(right ?? "");
	if (ISO_TIMESTAMP.test(leftText) && ISO_TIMESTAMP.test(rightText)) {
		return Date.parse(leftText) - Date.parse(rightText);
	}
	return leftText < rightText ? -1 : leftText > rightText ? 1 : 0;
};

const isNullish = (value: unknown) => value === null || value === undefined;

const equals = (left: unknown, right: unknown) =>
	!isNullish(left) && !isNullish(right) && String(left) === String(right);

/** Splits on commas outside parentheses. */
const splitTopLevel = (expression: string): string[] => {
	const parts: string[] = [];
	let depth = 0;
	let current = "";
	for (const char of expression) {
		if (char === "(") depth += 1;
		if (char === ")") depth -= 1;
		if (char === "," && depth === 0) {
			parts.push(current);
			current = "";
			continue;
		}
		current += char;
	}
	if (current.length > 0) parts.push(current);
	return parts.map((part) => part.trim()).filter(Boolean);
};

const conditionPredicate = (
	column: string,
	operator: string,
	operand: string,
): Predicate => {
	switch (operator) {
		case "eq":
			return (row) => equals(row[column], operand);
		case "neq":
			return (row) => !isNullish(row[column]) && !equals(row[column], operand);
		case "gt":
			return (row) =>
				!isNullish(row[column]) && compareValues(row[column], operand) > 0;
		case "gte":
			return (row) =>
				!isNullish(row[column]) && compareValues(row[column], operand) >= 0;
		case "lt":
			return (row) =>
				!isNullish(row[column]) && compareValues(row[column], operand) < 0;
		case "lte":
			return (row) =>
				!isNullish(row[column]) && compareValues(row[column], operand) <= 0;
		case "is":
			return operand === "null"
				? (row) => isNullish(row[column])
				: (row) => String(row[column]) === operand;
		case "in": {
			const values = new Set(
				splitTopLevel(operand.replace(/^\(/, "").replace(/\)$/, "")).map(
					(value) => value.replace(/^"(.*)"$/, "$1"),
				),
			);
			return (row) =>
				!isNullish(row[column]) && values.has(String(row[column]));
		}
		default:
			throw new Error(`fake postgrest: unsupported operator ${operator}`);
	}
};

/** PostgREST logic tree: `a.eq.1,and(b.is.null,c.eq.x)` (the `or=` value). */
const parseLogic = (expression: string, mode: "or" | "and"): Predicate => {
	const predicates = splitTopLevel(expression).map((part): Predicate => {
		const nested = part.match(/^(and|or)\((.*)\)$/);
		if (nested?.[1] && nested[2] !== undefined) {
			return parseLogic(nested[2], nested[1] as "or" | "and");
		}
		const firstDot = part.indexOf(".");
		const column = part.slice(0, firstDot);
		let rest = part.slice(firstDot + 1);
		const negate = rest.startsWith("not.");
		if (negate) rest = rest.slice(4);
		const secondDot = rest.indexOf(".");
		const predicate = conditionPredicate(
			column,
			rest.slice(0, secondDot),
			rest.slice(secondDot + 1),
		);
		return negate ? (row) => !predicate(row) : predicate;
	});
	return mode === "or"
		? (row) => predicates.some((predicate) => predicate(row))
		: (row) => predicates.every((predicate) => predicate(row));
};

type SelectItem =
	| { readonly kind: "all" }
	| { readonly kind: "column"; readonly name: string }
	| {
			readonly kind: "embed";
			readonly alias: string;
			readonly name: string;
			readonly inner: boolean;
			readonly columns: string;
	  };

const parseSelect = (select: string): SelectItem[] =>
	splitTopLevel(select).map((item): SelectItem => {
		if (item === "*") return { kind: "all" };
		const embed = item.match(/^(?:([\w]+):)?([\w]+)((?:![\w]+)*)\((.*)\)$/s);
		if (embed?.[2]) {
			return {
				kind: "embed",
				alias: embed[1] ?? embed[2],
				name: embed[2],
				inner: (embed[3] ?? "").split("!").includes("inner"),
				columns: embed[4] ?? "*",
			};
		}
		return { kind: "column", name: item.replace(/::\w+$/, "") };
	});

export const createFakePostgrestBuilder = (
	seed: Record<string, Row[]>,
	options: FakePostgrestBuilderOptions = {},
) => {
	const tables: Record<string, Row[]> = {};
	for (const [name, rows] of Object.entries(seed)) {
		tables[name] = rows.map((row) => ({ ...row }));
	}
	const maxRows = options.maxRows ?? 1000;
	const relations = options.relations ?? {};
	const calls: FakeCall[] = [];
	const rowsOf = (table: string) => {
		tables[table] ??= [];
		return tables[table];
	};

	type Order = { column: string; ascending: boolean };

	class Query implements PromiseLike<{ data: unknown; error: unknown }> {
		private op: "select" | "update" = "select";
		private patch: Row = {};
		private selectClause = "*";
		private returning = false;
		private head = false;
		private count: string | null = null;
		private readonly predicates: Predicate[] = [];
		private readonly filterLog: string[] = [];
		private readonly orders: Order[] = [];
		private readonly orderLog: string[] = [];
		private limitCount: number | null = null;
		private rangeFrom: number | null = null;
		private readonly embedPredicates = new Map<string, Predicate[]>();
		private readonly embedOrders = new Map<string, Order[]>();
		private readonly embedLimits: Record<string, number> = {};
		private singleMode: "maybe" | "one" | null = null;

		constructor(private readonly table: string) {}

		select(columns = "*", selectOptions?: { count?: string; head?: boolean }) {
			if (this.op === "update") {
				this.returning = true;
			}
			this.selectClause = columns;
			this.head = Boolean(selectOptions?.head);
			this.count = selectOptions?.count ?? null;
			return this;
		}
		update(values: Row) {
			this.op = "update";
			this.patch = values;
			return this;
		}
		private filter(column: string, label: string, predicate: Predicate) {
			this.filterLog.push(`${column} ${label}`);
			const dot = column.indexOf(".");
			if (dot > 0) {
				const embed = column.slice(0, dot);
				const embedColumn = column.slice(dot + 1);
				const list = this.embedPredicates.get(embed) ?? [];
				list.push((row) => predicate({ [column]: row[embedColumn] }));
				this.embedPredicates.set(embed, list);
				return this;
			}
			this.predicates.push(predicate);
			return this;
		}
		eq(column: string, value: unknown) {
			return this.filter(column, `eq ${String(value)}`, (row) =>
				equals(row[column], value),
			);
		}
		neq(column: string, value: unknown) {
			return this.filter(
				column,
				`neq ${String(value)}`,
				(row) => !isNullish(row[column]) && !equals(row[column], value),
			);
		}
		in(column: string, values: readonly unknown[]) {
			const set = new Set(values.map(String));
			return this.filter(
				column,
				`in ${values.length}`,
				(row) => !isNullish(row[column]) && set.has(String(row[column])),
			);
		}
		is(column: string, value: unknown) {
			return this.filter(column, `is ${String(value)}`, (row) =>
				value === null ? isNullish(row[column]) : row[column] === value,
			);
		}
		not(column: string, operator: string, value: unknown) {
			const predicate = conditionPredicate(column, operator, String(value));
			return this.filter(
				column,
				`not.${operator} ${String(value)}`,
				(row) => !predicate(row),
			);
		}
		gt(column: string, value: unknown) {
			return this.filter(
				column,
				`gt ${String(value)}`,
				conditionPredicate(column, "gt", String(value)),
			);
		}
		gte(column: string, value: unknown) {
			return this.filter(
				column,
				`gte ${String(value)}`,
				conditionPredicate(column, "gte", String(value)),
			);
		}
		lt(column: string, value: unknown) {
			return this.filter(
				column,
				`lt ${String(value)}`,
				conditionPredicate(column, "lt", String(value)),
			);
		}
		lte(column: string, value: unknown) {
			return this.filter(
				column,
				`lte ${String(value)}`,
				conditionPredicate(column, "lte", String(value)),
			);
		}
		or(expression: string, orOptions?: { referencedTable?: string }) {
			if (orOptions?.referencedTable) {
				throw new Error("fake postgrest: referenced or() is not modelled");
			}
			this.filterLog.push(`or(${expression})`);
			this.predicates.push(parseLogic(expression, "or"));
			return this;
		}
		order(
			column: string,
			orderOptions: {
				ascending?: boolean;
				referencedTable?: string;
				foreignTable?: string;
			} = {},
		) {
			const order = { column, ascending: orderOptions.ascending ?? true };
			const embed = orderOptions.referencedTable ?? orderOptions.foreignTable;
			if (embed) {
				const list = this.embedOrders.get(embed) ?? [];
				list.push(order);
				this.embedOrders.set(embed, list);
				this.orderLog.push(
					`${embed}.${column} ${order.ascending ? "asc" : "desc"}`,
				);
				return this;
			}
			this.orders.push(order);
			this.orderLog.push(`${column} ${order.ascending ? "asc" : "desc"}`);
			return this;
		}
		limit(
			count: number,
			limitOptions: { referencedTable?: string; foreignTable?: string } = {},
		) {
			const embed = limitOptions.referencedTable ?? limitOptions.foreignTable;
			if (embed) {
				this.embedLimits[embed] = count;
				return this;
			}
			this.limitCount = count;
			return this;
		}
		range(from: number, to: number) {
			this.rangeFrom = from;
			this.limitCount = to - from + 1;
			return this;
		}
		maybeSingle() {
			this.singleMode = "maybe";
			return this;
		}
		single() {
			this.singleMode = "one";
			return this;
		}

		// biome-ignore lint/suspicious/noThenProperty: fake PostgREST builders are awaitable like the real client.
		then<TResult1, TResult2 = never>(
			onfulfilled?: (value: {
				data: unknown;
				error: unknown;
				count?: number | null;
			}) => TResult1 | PromiseLike<TResult1>,
			onrejected?: (reason: unknown) => TResult2 | PromiseLike<TResult2>,
		): PromiseLike<TResult1 | TResult2> {
			return trackSupabaseCall(async () => {
				const latencyMs =
					(options.latencyMs ?? 0) +
					(options.extraLatencyMs?.(this.table, this.op) ?? 0);
				if (latencyMs > 0) {
					await new Promise((resolve) => setTimeout(resolve, latencyMs));
				} else {
					await Promise.resolve();
				}
				return this.execute();
			}).then(onfulfilled, onrejected);
		}

		private sortRows(rows: Row[], orders: readonly Order[]) {
			if (orders.length === 0) return rows;
			return [...rows].sort((left, right) => {
				for (const { column, ascending } of orders) {
					const cmp = compareValues(left[column], right[column]);
					if (cmp !== 0) return ascending ? cmp : -cmp;
				}
				return 0;
			});
		}

		private project(table: string, row: Row, select: string): Row | null {
			const items = parseSelect(select);
			const projected: Row = {};
			for (const item of items) {
				if (item.kind === "all") Object.assign(projected, row);
				if (item.kind === "column") projected[item.name] = row[item.name];
			}
			for (const item of items) {
				if (item.kind !== "embed") continue;
				const relation = relations[`${table}.${item.name}`];
				if (!relation) {
					if (item.inner) return null;
					projected[item.alias] = null;
					continue;
				}
				const parentValue = row[relation.parentKey ?? "id"];
				const predicates = this.embedPredicates.get(item.alias) ?? [];
				let children = rowsOf(relation.table).filter(
					(child) =>
						equals(child[relation.foreignKey], parentValue) &&
						predicates.every((predicate) => predicate(child)),
				);
				children = this.sortRows(
					children,
					this.embedOrders.get(item.alias) ?? [],
				);
				const limit = this.embedLimits[item.alias];
				children = children.slice(
					0,
					Math.min(limit ?? Number.POSITIVE_INFINITY, maxRows),
				);
				if (item.inner && children.length === 0) return null;
				projected[item.alias] = children
					.map((child) => this.project(relation.table, child, item.columns))
					.filter((child): child is Row => child !== null);
			}
			return projected;
		}

		private execute(): {
			data: unknown;
			error: { message: string; code?: string } | null;
			count: number | null;
		} {
			const matched = rowsOf(this.table).filter((row) =>
				this.predicates.every((predicate) => predicate(row)),
			);
			calls.push({
				table: this.table,
				op: this.op,
				select: this.selectClause,
				head: this.head,
				count: this.count,
				filters: [...this.filterLog],
				orders: [...this.orderLog],
				limit: this.limitCount,
				referencedLimits: { ...this.embedLimits },
			});
			if (this.op === "update") {
				for (const row of matched) Object.assign(row, this.patch);
				if (!this.returning) return { data: null, error: null, count: null };
			}
			const total = matched.length;
			if (this.head) {
				return { data: null, error: null, count: total };
			}
			let rows = this.sortRows(matched, this.orders);
			const from = this.rangeFrom ?? 0;
			const limit = Math.min(this.limitCount ?? maxRows, maxRows);
			rows = rows.slice(from, from + limit);
			const projected = rows
				.map((row) => this.project(this.table, row, this.selectClause))
				.filter((row): row is Row => row !== null);
			if (this.singleMode) {
				if (
					projected.length > 1 ||
					(this.singleMode === "one" && !projected[0])
				) {
					return {
						data: null,
						error: { message: "JSON object requested", code: "PGRST116" },
						count: null,
					};
				}
				return { data: projected[0] ?? null, error: null, count: null };
			}
			return {
				data: projected,
				error: null,
				count: this.count ? total : null,
			};
		}
	}

	const admin = {
		from: (table: string) => new Query(table),
		rpc: async () => ({ data: null, error: null }),
	};

	return {
		// biome-ignore lint/suspicious/noExplicitAny: structural stand-in for SupabaseClient<Database>.
		admin: admin as any,
		tables,
		calls,
		callsTo: (table: string) => calls.filter((call) => call.table === table),
	};
};
