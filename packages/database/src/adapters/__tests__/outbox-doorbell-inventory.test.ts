// BORD-1091 (ADR Q §3.2): every outbox enqueue path must ring the doorbell.
//
// Scans the non-test TypeScript in packages/ and apps/ for
//   - `.from("outbox_jobs").insert(…)` / `.upsert(…)`, and
//   - `.rpc("<SQL function that enqueues>", …)`
// and fails when the enclosing function has no doorbell call after the write.
// It also scans supabase/migrations: a SQL function that inserts into
// outbox_jobs must be one whose callers ring (RUNG_RPCS), or the file must be
// in the allowlist with a reason.
//
// OUTBOX_DOORBELL_INVENTORY_ROOT points the scan at another tree (used to prove
// the test RED on a scratch copy with one ring call deleted).
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const REPO_ROOT =
	process.env.OUTBOX_DOORBELL_INVENTORY_ROOT ??
	path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../..");

/** Doorbell calls that count as ringing (packages/database/src/adapters/outbox-doorbell.ts). */
const RING_CALLS = new Set([
	"ringOutboxDoorbell",
	"ringOutboxDoorbells",
	"ringOutboxDoorbellsForRows",
	"ringAcceptedDraftDispatchDoorbell",
	"ringOutboxDoorbellByDedupeKey",
]);

/** SQL functions that insert outbox jobs in their own transaction; every `.rpc()` caller rings. */
const RUNG_RPCS = new Set(["accept_message_draft_for_dispatch"]);

/** TS write sites that may skip the doorbell. Each entry needs a reason. */
const TS_ALLOWLIST: ReadonlyArray<{ file: string; reason: string }> = [];

/** Migrations that insert outbox jobs outside an RPC. Each entry needs a reason. */
const SQL_ALLOWLIST: ReadonlyArray<{ file: string; reason: string }> = [
	{
		file: "20260521010000_ctwa_attribution_backfill.sql",
		reason:
			"one-off backfill; the jobs it inserted are picked up by the worker's startup sweep",
	},
	{
		file: "20260610062000_backfill_missing_ctwa_ad_post_attributions.sql",
		reason:
			"one-off backfill; the jobs it inserted are picked up by the worker's startup sweep",
	},
];

/** The ADR §3.2 sites; the scan must at least find these (guards a broken scanner). */
const KNOWN_SITES = [
	"apps/app/app/api/inbox/conversations/[conversationId]/messages/[messageId]/route.ts PATCH insert",
	"packages/database/src/adapters/campaign-responder-drafts.ts acceptDraftForDispatchInSupabase rpc:accept_message_draft_for_dispatch",
	"packages/database/src/adapters/campaigns.ts queueCampaignOutboxJobIdempotentlyInSupabase upsert",
	"packages/database/src/adapters/ctwa-attribution-enrichment.ts queueCtwaAttributionEnrichmentJob upsert",
	"packages/database/src/adapters/gb-agent-settings.ts acceptProactiveDraftForAutoSendInSupabase rpc:accept_message_draft_for_dispatch",
	"packages/database/src/adapters/gb-agent-settings.ts queueProactiveDraftInSupabase upsert",
	"packages/database/src/adapters/messages.ts queueOutboxJobInSupabase insert",
	"packages/database/src/adapters/messages.ts queueOutboxJobInSupabase upsert",
	"packages/database/src/adapters/meta-capi-reservation-events.ts upsertDispatchJob upsert",
	"packages/database/src/adapters/meta-capi-utils.ts upsertMetaCapiDispatchJob upsert",
	"packages/database/src/adapters/webhook.ts processStoredWebhookEventInner insert",
	"packages/database/src/adapters/website-widget-public.ts maybeQueueWidgetProactiveDraft upsert",
];

type EnqueueSite = {
	readonly file: string;
	readonly line: number;
	readonly fn: string;
	readonly kind: string;
	readonly rung: boolean;
};

const SKIP_DIRS = new Set([
	"node_modules",
	".next",
	".turbo",
	".vercel",
	"dist",
	"build",
	"coverage",
	"__tests__",
	"__mocks__",
	"__fixtures__",
	"pg-tests",
	"storybook-static",
]);
const isScannedFile = (name: string) =>
	/\.(ts|tsx|mts|cts)$/.test(name) &&
	!name.endsWith(".d.ts") &&
	!/\.(test|spec)\.[cm]?tsx?$/.test(name);

const walk = (dir: string, out: string[]) => {
	let entries: import("node:fs").Dirent[];
	try {
		entries = readdirSync(dir, { withFileTypes: true });
	} catch {
		return;
	}
	for (const entry of entries) {
		if (entry.isDirectory()) {
			if (!SKIP_DIRS.has(entry.name)) walk(path.join(dir, entry.name), out);
		} else if (entry.isFile() && isScannedFile(entry.name)) {
			out.push(path.join(dir, entry.name));
		}
	}
};

const isFunctionLike = (node: ts.Node): node is ts.FunctionLikeDeclaration =>
	ts.isFunctionDeclaration(node) ||
	ts.isFunctionExpression(node) ||
	ts.isArrowFunction(node) ||
	ts.isMethodDeclaration(node) ||
	ts.isConstructorDeclaration(node) ||
	ts.isGetAccessorDeclaration(node) ||
	ts.isSetAccessorDeclaration(node);

const functionName = (fn: ts.Node): string => {
	if ((ts.isFunctionDeclaration(fn) || ts.isMethodDeclaration(fn)) && fn.name) {
		return fn.name.getText();
	}
	const parent = fn.parent;
	if (parent && ts.isVariableDeclaration(parent)) return parent.name.getText();
	if (parent && ts.isPropertyAssignment(parent)) return parent.name.getText();
	return "<anonymous>";
};

const calleeName = (call: ts.CallExpression): string | null => {
	const callee = call.expression;
	if (ts.isIdentifier(callee)) return callee.text;
	if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
	return null;
};

const firstStringArg = (call: ts.CallExpression): string | null => {
	let [arg] = call.arguments;
	// `("outbox_jobs" as const)`, `("outbox_jobs")`, `"outbox_jobs" satisfies …`
	while (
		arg &&
		(ts.isParenthesizedExpression(arg) ||
			ts.isAsExpression(arg) ||
			ts.isSatisfiesExpression(arg) ||
			ts.isTypeAssertionExpression(arg))
	) {
		arg = arg.expression;
	}
	return arg &&
		(ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))
		? arg.text
		: null;
};

/** Finds enqueue writes in one source file and whether each is followed by a ring. */
const scanSource = (file: string, text: string): EnqueueSite[] => {
	const source = ts.createSourceFile(
		file,
		text,
		ts.ScriptTarget.Latest,
		true,
		file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
	);
	const sites: EnqueueSite[] = [];
	const ringsAfter = (scope: ts.Node, position: number) => {
		let found = false;
		const visit = (node: ts.Node) => {
			if (found) return;
			if (
				ts.isCallExpression(node) &&
				node.getStart() > position &&
				RING_CALLS.has(calleeName(node) ?? "")
			) {
				found = true;
				return;
			}
			ts.forEachChild(node, visit);
		};
		visit(scope);
		return found;
	};
	const record = (node: ts.CallExpression, kind: string) => {
		let scope: ts.Node | undefined = node.parent;
		while (scope && !isFunctionLike(scope)) scope = scope.parent;
		const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
		sites.push({
			file,
			line,
			fn: scope ? functionName(scope) : "<module>",
			kind,
			rung: ringsAfter(scope ?? source, node.getStart()),
		});
	};
	const visit = (node: ts.Node) => {
		if (ts.isCallExpression(node)) {
			const name = calleeName(node);
			if (name === "from" && firstStringArg(node) === "outbox_jobs") {
				const access = node.parent;
				if (
					access &&
					ts.isPropertyAccessExpression(access) &&
					(access.name.text === "insert" || access.name.text === "upsert") &&
					access.parent &&
					ts.isCallExpression(access.parent)
				) {
					record(node, access.name.text);
				}
			}
			if (name === "rpc") {
				const fn = firstStringArg(node);
				if (fn && RUNG_RPCS.has(fn)) record(node, `rpc:${fn}`);
			}
		}
		ts.forEachChild(node, visit);
	};
	visit(source);
	return sites;
};

const scanRepo = (root: string): EnqueueSite[] => {
	const files: string[] = [];
	walk(path.join(root, "packages"), files);
	walk(path.join(root, "apps"), files);
	const needles = ["outbox_jobs", ...RUNG_RPCS];
	return files.flatMap((absolute) => {
		const text = readFileSync(absolute, "utf8");
		if (!needles.some((needle) => text.includes(needle))) return [];
		return scanSource(
			path.relative(root, absolute).split(path.sep).join("/"),
			text,
		);
	});
};

/** SQL: which function (if any) each `insert into outbox_jobs` sits in. */
const scanMigration = (file: string, sql: string) => {
	const inserts = [
		...sql.matchAll(
			/insert\s+into\s+(?:"?public"?\.)?"?outbox_jobs"?(?![A-Za-z0-9_])/gi,
		),
	];
	const headers = [
		...sql.matchAll(
			/create\s+(?:or\s+replace\s+)?function\s+(?:public\.)?"?([a-z0-9_]+)"?/gi,
		),
	];
	return inserts.map((insert) => {
		const header = headers
			.filter((candidate) => (candidate.index ?? 0) < (insert.index ?? 0))
			.at(-1);
		return { file, fn: header?.[1]?.toLowerCase() ?? null };
	});
};

const scanMigrations = (root: string) => {
	const dir = path.join(root, "supabase", "migrations");
	let names: string[] = [];
	try {
		names = readdirSync(dir).filter((name) => name.endsWith(".sql"));
	} catch {
		return [];
	}
	return names
		.sort()
		.flatMap((name) =>
			scanMigration(name, readFileSync(path.join(dir, name), "utf8")),
		);
};

const describeSite = (site: EnqueueSite) =>
	`${site.file}:${site.line} ${site.fn} ${site.kind}`;

describe("outbox doorbell inventory", () => {
	it("scanner: flags a write without a ring after it, accepts one with a ring", () => {
		const missing = scanSource(
			"x.ts",
			`const enqueue = async (admin) => {
				await admin.from("outbox_jobs").insert({ job_type: "x" });
			};`,
		);
		expect(missing).toMatchObject([
			{ fn: "enqueue", kind: "insert", rung: false },
		]);
		const before = scanSource(
			"x.ts",
			`async function enqueue(admin) {
				await ringOutboxDoorbell(job);
				await (admin as any).from("outbox_jobs").upsert(row, opts).select("id");
			}`,
		);
		expect(before).toMatchObject([
			{ fn: "enqueue", kind: "upsert", rung: false },
		]);
		const rung = scanSource(
			"x.ts",
			`const enqueue = async (admin) => {
				const result = await admin.from("outbox_jobs").upsert(row, opts);
				if (doorbell) await ringOutboxDoorbellsForRows(result.data);
			};
			const accept = async (admin) => {
				// accept_message_draft_for_dispatch in a comment is not a call
				const result = await admin.rpc("accept_message_draft_for_dispatch", {});
				await ringAcceptedDraftDispatchDoorbell(result.data, ws);
			};
			const read = (admin) => admin.from("outbox_jobs").select("id").eq("id", 1);
			const cancel = (admin) => admin.from("outbox_jobs").update({ status: "cancelled" });`,
		);
		expect(rung).toMatchObject([
			{ fn: "enqueue", kind: "upsert", rung: true },
			{
				fn: "accept",
				kind: "rpc:accept_message_draft_for_dispatch",
				rung: true,
			},
		]);
		const wrapped = scanSource(
			"x.ts",
			`const enqueue = async (admin) => {
				await admin.from(("outbox_jobs" as const)).insert(row);
			};`,
		);
		expect(wrapped).toMatchObject([{ kind: "insert", rung: false }]);
		expect(
			scanMigration(
				"x.sql",
				'insert into "public"."outbox_jobs" (id) values (1);',
			),
		).toEqual([{ file: "x.sql", fn: null }]);
		expect(
			scanMigration(
				"x.sql",
				"insert into public.outbox_jobs_archive select 1;",
			),
		).toEqual([]);
		const rpcMissing = scanSource(
			"x.ts",
			`export const accept = async (admin) =>
				admin.rpc("accept_message_draft_for_dispatch", {});`,
		);
		expect(rpcMissing).toMatchObject([{ rung: false }]);
	});

	it("every non-test outbox insert/upsert and enqueueing RPC call rings the doorbell", () => {
		const sites = scanRepo(REPO_ROOT);
		const found = new Set(
			sites.map((site) => `${site.file} ${site.fn} ${site.kind}`),
		);
		expect(KNOWN_SITES.filter((known) => !found.has(known))).toEqual([]);
		const allowed = new Set(TS_ALLOWLIST.map((entry) => entry.file));
		const missing = sites
			.filter((site) => !site.rung && !allowed.has(site.file))
			.map(describeSite);
		expect(
			missing,
			"Ring the doorbell after the write commits (ringOutboxDoorbell* from packages/database/src/adapters/outbox-doorbell.ts), or allowlist the site with a reason.",
		).toEqual([]);
	});

	it("SQL: outbox inserts live only in RUNG_RPCS functions or allowlisted backfills", () => {
		const inserts = scanMigrations(REPO_ROOT);
		expect(inserts.length).toBeGreaterThan(0);
		const allowed = new Set(SQL_ALLOWLIST.map((entry) => entry.file));
		const unexpected = inserts
			.filter((insert) =>
				insert.fn ? !RUNG_RPCS.has(insert.fn) : !allowed.has(insert.file),
			)
			.map((insert) => `${insert.file} ${insert.fn ?? "<top-level>"}`);
		expect(
			unexpected,
			"A new SQL function enqueues outbox jobs: ring the doorbell in its TS callers after the RPC returns and add it to RUNG_RPCS.",
		).toEqual([]);
		for (const entry of [...SQL_ALLOWLIST, ...TS_ALLOWLIST]) {
			expect(entry.reason.length).toBeGreaterThan(10);
		}
		expect(
			SQL_ALLOWLIST.every((entry) =>
				inserts.some((insert) => insert.file === entry.file),
			),
		).toBe(true);
	});
});
