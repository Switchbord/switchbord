/**
 * Minimal in-memory PostgREST + GoTrue stand-in for request-shape tests
 * (BORD-1097 / BORD-1088). It answers the real supabase-js client through a
 * stubbed global fetch with a fixed latency, so the request scope counts real
 * calls and real sequential depth. Filtering supports what the inbox read
 * path uses (eq, neq, in, is, gt/gte/lt/lte, not.is); everything else (or,
 * order, embedded filters) is ignored. One embed is modelled, the
 * INBOX_PREVIEW_EMBED preview read (`conversations` → `messages(...)` with
 * `messages.<column>=eq.…`, `messages.order` and `messages.limit`).
 * Synthetic data only.
 */

export type FakeRow = Record<string, unknown>;

export interface FakePostgrestCall {
	readonly method: string;
	readonly table: string;
}

const sleep = (ms: number) =>
	new Promise<void>((resolve) => setTimeout(resolve, ms));

const parseInList = (raw: string): string[] =>
	raw
		.replace(/^\(/, "")
		.replace(/\)$/, "")
		.split(",")
		.map((value) => value.trim().replace(/^"(.*)"$/, "$1"))
		.filter((value) => value.length > 0);

const compare = (left: unknown, right: string): number => {
	const leftNumber = Number(left);
	const rightNumber = Number(right);
	if (Number.isFinite(leftNumber) && Number.isFinite(rightNumber)) {
		return leftNumber - rightNumber;
	}
	return String(left).localeCompare(right);
};

const matchesFilter = (row: FakeRow, column: string, raw: string) => {
	if (!(column in row)) return true;
	const value = row[column];
	const negate = raw.startsWith("not.");
	const expression = negate ? raw.slice(4) : raw;
	const dot = expression.indexOf(".");
	const operator = expression.slice(0, dot);
	const operand = expression.slice(dot + 1);
	let result: boolean;
	switch (operator) {
		case "eq":
			result = String(value) === operand;
			break;
		case "neq":
			result = String(value) !== operand;
			break;
		case "in":
			result = parseInList(operand).includes(String(value));
			break;
		case "is":
			result =
				operand === "null"
					? value === null || value === undefined
					: String(value) === operand;
			break;
		case "gt":
			result = compare(value, operand) > 0;
			break;
		case "gte":
			result = compare(value, operand) >= 0;
			break;
		case "lt":
			result = compare(value, operand) < 0;
			break;
		case "lte":
			result = compare(value, operand) <= 0;
			break;
		default:
			return true;
	}
	return negate ? !result : result;
};

const RESERVED_PARAMS = new Set([
	"select",
	"order",
	"limit",
	"offset",
	"or",
	"and",
	"on_conflict",
	"columns",
]);

// `select=id,messages!messages_conversation_id_fkey(...)` on conversations:
// each row gets its messages, filtered by the `messages.<column>` params,
// ordered by `messages.order` and cut at `messages.limit`.
const MESSAGES_EMBED = /(^|,)\s*messages(![\w]+)?\(/;

const attachMessagesEmbed = (
	rows: FakeRow[],
	messages: readonly FakeRow[],
	params: URLSearchParams,
): FakeRow[] => {
	const filters = [...params.entries()].filter(
		([key]) =>
			key.startsWith("messages.") &&
			key !== "messages.order" &&
			key !== "messages.limit",
	);
	const [orderColumn, orderDirection] = (
		params.get("messages.order") ?? ""
	).split(".");
	const limit = params.get("messages.limit");
	return rows.map((row) => {
		let children = messages.filter(
			(message) =>
				message.conversation_id === row.id &&
				filters.every(([key, raw]) =>
					matchesFilter(message, key.slice("messages.".length), raw),
				),
		);
		if (orderColumn) {
			children = [...children].sort((left, right) => {
				const cmp = String(left[orderColumn] ?? "").localeCompare(
					String(right[orderColumn] ?? ""),
				);
				return orderDirection === "desc" ? -cmp : cmp;
			});
		}
		if (limit !== null) children = children.slice(0, Number(limit));
		return { ...row, messages: children };
	});
};

const json = (body: unknown, init: ResponseInit = {}) =>
	new Response(JSON.stringify(body), {
		...init,
		headers: { "content-type": "application/json", ...(init.headers ?? {}) },
	});

export const createFakePostgrest = (options: {
	readonly latencyMs: number;
	readonly tables: Record<string, FakeRow[]>;
	readonly authUser?: FakeRow;
}) => {
	const calls: FakePostgrestCall[] = [];
	const tables = options.tables;

	const fetchImpl = async (
		input: RequestInfo | URL,
		init?: RequestInit,
	): Promise<Response> => {
		const url = new URL(
			typeof input === "string"
				? input
				: input instanceof URL
					? input.href
					: input.url,
		);
		const method = (init?.method ?? "GET").toUpperCase();
		const headers = new Headers(init?.headers);
		await sleep(options.latencyMs);

		if (url.pathname.startsWith("/auth/v1/")) {
			calls.push({ method, table: "auth" });
			return json(options.authUser ?? {});
		}

		const match = url.pathname.match(/\/rest\/v1\/(.+)$/);
		if (!match?.[1]) {
			return json({ message: "not found" }, { status: 404 });
		}
		const resource = match[1];
		calls.push({ method, table: resource });

		if (resource.startsWith("rpc/")) {
			return json([]);
		}

		const sourceRows = tables[resource] ?? [];
		let rows = sourceRows.filter((row) => {
			for (const [column, raw] of url.searchParams.entries()) {
				if (RESERVED_PARAMS.has(column) || column.includes(".")) continue;
				if (!matchesFilter(row, column, raw)) return false;
			}
			return true;
		});

		if (method === "POST") {
			const body = init?.body ? JSON.parse(String(init.body)) : [];
			const inserted = (Array.isArray(body) ? body : [body]) as FakeRow[];
			tables[resource] = [...sourceRows, ...inserted];
			rows = inserted;
		} else if (method === "PATCH") {
			const patch = init?.body
				? (JSON.parse(String(init.body)) as FakeRow)
				: {};
			for (const row of rows) Object.assign(row, patch);
		} else if (method === "DELETE") {
			tables[resource] = sourceRows.filter((row) => !rows.includes(row));
		}

		const offset = Number(url.searchParams.get("offset") ?? 0);
		const limit = url.searchParams.get("limit");
		const total = rows.length;
		if (offset > 0 || limit !== null) {
			rows = rows.slice(
				offset,
				limit === null ? undefined : offset + Number(limit),
			);
		}

		if (
			method === "GET" &&
			resource === "conversations" &&
			MESSAGES_EMBED.test(url.searchParams.get("select") ?? "")
		) {
			rows = attachMessagesEmbed(rows, tables.messages ?? [], url.searchParams);
		}

		const countHeader = {
			"content-range":
				rows.length > 0 ? `0-${rows.length - 1}/${total}` : `*/${total}`,
		};
		if (method === "HEAD") {
			return new Response(null, { status: 200, headers: countHeader });
		}
		if (headers.get("accept") === "application/vnd.pgrst.object+json") {
			if (rows.length !== 1) {
				return json(
					{
						code: "PGRST116",
						details: `The result contains ${rows.length} rows`,
						hint: null,
						message: "JSON object requested, multiple (or no) rows returned",
					},
					{ status: 406 },
				);
			}
			return json(rows[0], { headers: countHeader });
		}
		if (
			(method === "PATCH" || method === "DELETE" || method === "POST") &&
			!(headers.get("prefer") ?? "").includes("return=representation")
		) {
			return new Response(null, { status: 204 });
		}
		return json(rows, { headers: countHeader });
	};

	return { fetch: fetchImpl, calls, tables };
};
