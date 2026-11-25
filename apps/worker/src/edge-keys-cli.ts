import { createHash, timingSafeEqual } from "node:crypto";
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import {
	createSecretsManagerClient,
	type EdgeKey,
	type EdgeKeySet,
	fetchEdgeKeySet,
	parseEdgeKeySet,
	type SecretsManagerClientLike,
	writeEdgeKeySet,
} from "@repo/queue/edge-keys";

/**
 * BORD-1110 Q6 (ADR Q §3.6): export the ingress edge key set.
 *
 *   pnpm --filter worker edge-keys:export [--diff] [--write [--force] [--allow-removals]] [--secret-id <id>]
 *
 * Builds the set the ingress Lambda verifies Meta webhooks against: the
 * `platform` key (WEBHOOK_SIGNATURE_SECRET, plus META_WEBHOOK_VERIFY_TOKEN when
 * set) and one `ws:<uuid>` key per workspace that has its OWN
 * `webhook-signing-secret` (with its `meta-verify-token` when set), read through
 * resolveWorkspaceSecret (Vault or KMS, C4). The set is validated with
 * parseEdgeKeySet. Output is counts, flags and key ids only: never a secret,
 * a token or a digest of either.
 *
 * - Default: dry run. No Secrets Manager call.
 * - `--diff`: also reads the current secret and prints the key ids added,
 *   removed and changed (values compared in memory: timingSafeEqual over
 *   SHA-256 digests).
 * - `--write`: reads and diffs first, then stores the set with
 *   writeEdgeKeySet (PutSecretValue) and prints the new version id. An
 *   unchanged set is not written (a new version would push the last different
 *   set out of AWSPREVIOUS, the rollback point) unless `--force`. Removing a
 *   key the current set holds (e.g. WEBHOOK_SIGNATURE_SECRET unset, or the
 *   wrong database) needs `--allow-removals`.
 *
 * All-or-nothing: any lookup, validation or read error exits 1 before a write.
 * A workspace without its own secret (`vault_secret_missing`, or undefined) is
 * skipped and counted; a tenant key identical to the platform key is dropped
 * (each key costs the Lambda one HMAC per request). Verify tokens of
 * workspaces without their own app secret (Embedded Signup) are counted as
 * `verify_token_only` but not carried: the schema needs an app secret per key.
 * Error lines carry the error name and a redacted message; no secret is ever
 * accepted on argv. Exit codes: 0 ok, 1 failure, 2 usage.
 *
 * Run by the controller with operator credentials (SDK default chain, e.g.
 * AWS_PROFILE) that allow secretsmanager:GetSecretValue and PutSecretValue on
 * the one secret, plus the worker's Supabase service-role env. Never by the
 * worker task.
 */

export const DEFAULT_EDGE_KEYS_SECRET_ID = "sb12/ingress/meta-webhook";
export const DEFAULT_EDGE_KEYS_REGION = "eu-south-1";
/** Workspace lookups in flight at once (each workspace = 2 sequential lookups). */
export const RESOLVE_CONCURRENCY = 4;
export const WORKSPACE_PAGE_SIZE = 1000;

const EXIT_OK = 0;
const EXIT_FAILURE = 1;
const EXIT_USAGE = 2;

/** resolveWorkspaceSecret's "no entry for this workspace" error (vault-store.ts, both backends). */
const MISSING_SECRET_PREFIX = "vault_secret_missing";
const MAX_WORKSPACE_PAGES = 10_000;
const SECRETS_REQUEST_TIMEOUT_MS = 5000;
const SECRETS_MAX_ATTEMPTS = 3;
const SECRETS_DEADLINE_MS = 30_000;

export type EdgeKeySecretKind = "webhook-signing-secret" | "meta-verify-token";

export type EdgeKeysTarget = {
	readonly secretId: string;
	readonly region: string;
};

export type EdgeKeysCliEnv = {
	readonly WEBHOOK_SIGNATURE_SECRET?: string;
	readonly META_WEBHOOK_VERIFY_TOKEN?: string;
	readonly INGRESS_EDGE_KEYS_SECRET_ARN?: string;
	readonly SELF_HOSTED?: string;
};

export type EdgeKeysCliDeps = {
	readonly listWorkspaceIds: () => Promise<readonly string[]>;
	/**
	 * resolveWorkspaceSecret semantics: the workspace's own value, undefined, or
	 * a throw (`vault_secret_missing: ...` = no own value; anything else = failure).
	 */
	readonly resolveSecret: (
		kind: EdgeKeySecretKind,
		workspaceId: string,
	) => Promise<string | undefined>;
	readonly platformEnv: EdgeKeysCliEnv;
	readonly fetchCurrentSet: (target: EdgeKeysTarget) => Promise<EdgeKeySet>;
	readonly writeSet: (
		target: EdgeKeysTarget,
		set: EdgeKeySet,
	) => Promise<{ readonly versionId: string | null }>;
	readonly stdout: (line: string) => void;
	readonly stderr: (line: string) => void;
	readonly clock: () => Date;
};

const USAGE = [
	"usage: edge-keys:export [--diff] [--write [--force] [--allow-removals]] [--secret-id <name-or-arn>]",
	"  (no flag)          dry run: build and validate the set; no Secrets Manager call",
	"  --diff             also read the current set; print added/removed/changed key ids",
	"  --write            store the set as a new secret version (reads and diffs first)",
	"  --force            with --write: write even when nothing changed",
	"  --allow-removals   with --write: allow removing keys the current set holds",
	`  --secret-id <id>   an sb12/ingress/... secret name or its ARN (default: INGRESS_EDGE_KEYS_SECRET_ARN, else ${DEFAULT_EDGE_KEYS_SECRET_ID}); region from the ARN, else ${DEFAULT_EDGE_KEYS_REGION}`,
	"Platform key: WEBHOOK_SIGNATURE_SECRET (+ META_WEBHOOK_VERIFY_TOKEN). AWS credentials: SDK default chain (AWS_PROFILE).",
	"Prints counts and key ids only. Exit codes: 0 ok, 1 lookup/validation/read/write failure, 2 usage.",
];

// ─── Redaction ──────────────────────────────────────────────────────────────

const REDACTED = "[redacted]";
/** Opaque runs of 16+ characters with a digit: the shape of app secrets and generated tokens. */
const OPAQUE_RUN = /[A-Za-z0-9+/=_]{16,}/g;
const PRINTABLE_ERROR_NAME = /^[A-Z][A-Za-z]{0,63}$/;
const MAX_ERROR_MESSAGE_LENGTH = 300;
/** Output safety net: known values of this length or more never pass. */
const MIN_SCRUB_LENGTH = 8;

const withoutControlCharacters = (text: string): string =>
	Array.from(text, (char) => {
		const code = char.charCodeAt(0);
		return code < 0x20 || code === 0x7f ? " " : char;
	}).join("");

/** Knows every value the run has seen (env, resolved, current set) and keeps them out of output. */
class Redactor {
	readonly #values = new Set<string>();

	add(value: string | undefined): void {
		if (value) this.#values.add(value);
	}

	#replaceKnown(text: string, minLength: number): string {
		let result = text;
		const longestFirst = [...this.#values].sort((a, b) => b.length - a.length);
		for (const value of longestFirst) {
			if (value.length >= minLength && result.includes(value)) {
				result = result.split(value).join(REDACTED);
			}
		}
		return result;
	}

	scrub(line: string): string {
		return this.#replaceKnown(line, MIN_SCRUB_LENGTH);
	}

	/** Redact before truncating, so a cut never splits a value out of reach. */
	message(error: unknown): string {
		if (!(error instanceof Error)) return "non-Error value thrown";
		const known = this.#replaceKnown(String(error.message), 1);
		const opaque = known.replace(OPAQUE_RUN, (run) =>
			/\d/.test(run) ? REDACTED : run,
		);
		return withoutControlCharacters(opaque).slice(0, MAX_ERROR_MESSAGE_LENGTH);
	}

	error(error: unknown): string {
		const name = error instanceof Error ? String(error.name) : "";
		const printable =
			PRINTABLE_ERROR_NAME.test(name) && this.#replaceKnown(name, 1) === name
				? name
				: "Error";
		return `${printable}: ${this.message(error)}`;
	}
}

const errorName = (error: unknown): string | undefined =>
	error instanceof Error ? error.name : undefined;

const isMissingSecretError = (error: unknown): boolean =>
	error instanceof Error && error.message.startsWith(MISSING_SECRET_PREFIX);

// ─── Arguments, target, env ─────────────────────────────────────────────────

type CliOptions = {
	diff: boolean;
	write: boolean;
	force: boolean;
	allowRemovals: boolean;
	help: boolean;
	secretId: string | undefined;
};

type Checked<T> =
	| { readonly ok: true; readonly value: T }
	| { readonly ok: false; readonly problem: string };

const BOOLEAN_FLAGS: Readonly<
	Record<string, "diff" | "write" | "force" | "allowRemovals" | "help">
> = {
	"--diff": "diff",
	"--write": "write",
	"--force": "force",
	"--allow-removals": "allowRemovals",
	"--help": "help",
	"-h": "help",
};
const FLAG_NAME = /^--?[a-z][a-z-]{0,31}$/;

/** Never echoes a value: only a flag-shaped name is printed. */
const describeArgument = (arg: string, index: number): string => {
	const [name = "", ...rest] = arg.split("=");
	if (arg.startsWith("-") && FLAG_NAME.test(name)) {
		return rest.length > 0 ? `${name}=… (value not shown)` : name;
	}
	return `argument #${index + 1} (not shown)`;
};

const parseArguments = (argv: readonly string[]): Checked<CliOptions> => {
	const options: CliOptions = {
		diff: false,
		write: false,
		force: false,
		allowRemovals: false,
		help: false,
		secretId: undefined,
	};
	const fail = (problem: string): Checked<CliOptions> => ({
		ok: false,
		problem,
	});
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index] ?? "";
		if (arg === "--secret-id" || arg.startsWith("--secret-id=")) {
			const inline = arg.startsWith("--secret-id=")
				? arg.slice("--secret-id=".length)
				: undefined;
			const value = inline ?? argv[index + 1];
			if (inline === undefined) index += 1;
			if (!value || (inline === undefined && value.startsWith("-"))) {
				return fail("--secret-id needs a value");
			}
			if (options.secretId !== undefined) {
				return fail("--secret-id given twice");
			}
			options.secretId = value;
			continue;
		}
		const flag = Object.hasOwn(BOOLEAN_FLAGS, arg)
			? BOOLEAN_FLAGS[arg]
			: undefined;
		if (flag) {
			options[flag] = true;
			continue;
		}
		return fail(
			arg.startsWith("-")
				? `unknown option ${describeArgument(arg, index)}`
				: `unexpected ${describeArgument(arg, index)}`,
		);
	}
	if (options.force && !options.write) return fail("--force needs --write");
	if (options.allowRemovals && !options.write) {
		return fail("--allow-removals needs --write");
	}
	return { ok: true, value: options };
};

const SECRET_NAME = /^sb12\/ingress\/[A-Za-z0-9/_+=.@-]{1,200}$/;
const SECRET_ARN =
	/^arn:aws(?:-[a-z]+)*:secretsmanager:([a-z]{2}(?:-[a-z]+)+-\d{1,2}):\d{12}:secret:sb12\/ingress\/[A-Za-z0-9/_+=.@-]{1,200}$/;

const nonEmpty = (value: string | undefined): string | undefined =>
	value === undefined || value === "" ? undefined : value;

/** Only sb12/ingress/... names or ARNs: a typo must never overwrite another secret. */
const resolveTarget = (
	flag: string | undefined,
	env: EdgeKeysCliEnv,
): Checked<EdgeKeysTarget> => {
	const fromEnv = nonEmpty(env.INGRESS_EDGE_KEYS_SECRET_ARN);
	const secretId = flag ?? fromEnv ?? DEFAULT_EDGE_KEYS_SECRET_ID;
	const source =
		flag !== undefined
			? "--secret-id"
			: fromEnv !== undefined
				? "INGRESS_EDGE_KEYS_SECRET_ARN"
				: "default";
	const invalid: Checked<EdgeKeysTarget> = {
		ok: false,
		problem: `${source}: the secret id must be an sb12/ingress/... Secrets Manager name or its ARN (value not shown)`,
	};
	if (secretId.startsWith("arn:")) {
		const region = SECRET_ARN.exec(secretId)?.[1];
		return region ? { ok: true, value: { secretId, region } } : invalid;
	}
	return SECRET_NAME.test(secretId)
		? { ok: true, value: { secretId, region: DEFAULT_EDGE_KEYS_REGION } }
		: invalid;
};

// ─── Lookups ────────────────────────────────────────────────────────────────

class LookupFailure extends Error {
	override name = "LookupFailure";

	constructor(
		readonly kind: EdgeKeySecretKind,
		readonly workspaceId: string,
		readonly original: unknown,
	) {
		super("lookup failed");
	}
}

/** Runs `run` over `items` with at most `limit` in flight; stops scheduling after the first failure. */
const mapBounded = async <T, R>(
	items: readonly T[],
	limit: number,
	run: (item: T) => Promise<R>,
): Promise<{ readonly results: R[]; readonly failure?: unknown }> => {
	const results: R[] = [];
	let next = 0;
	let failure: { readonly error: unknown } | undefined;
	const worker = async () => {
		while (failure === undefined && next < items.length) {
			const index = next;
			next += 1;
			try {
				results[index] = await run(items[index] as T);
			} catch (error) {
				failure ??= { error };
			}
		}
	};
	await Promise.all(
		Array.from({ length: Math.min(limit, items.length) }, worker),
	);
	return failure ? { results, failure: failure.error } : { results };
};

/**
 * Keyset pagination (`id > last`, ordered) until an EMPTY page, so a server
 * row cap (PostgREST max_rows) below the page size cannot end the scan early.
 */
export const listWorkspaceIdsPaged = async (
	fetchPage: (afterId: string | null) => Promise<readonly string[]>,
): Promise<readonly string[]> => {
	const ids: string[] = [];
	let afterId: string | null = null;
	for (let page = 0; page < MAX_WORKSPACE_PAGES; page += 1) {
		const rows = await fetchPage(afterId);
		if (rows.length === 0) return ids;
		for (const id of rows) {
			if (typeof id !== "string") {
				throw new Error("workspace id is not a string");
			}
			if (afterId !== null && id <= afterId) {
				throw new Error("workspace pagination did not advance");
			}
			ids.push(id);
			afterId = id;
		}
	}
	throw new Error(`more than ${MAX_WORKSPACE_PAGES} workspace pages`);
};

// ─── Set building and diff ──────────────────────────────────────────────────

const sha256 = (value: string): Buffer =>
	createHash("sha256").update(value, "utf8").digest();

const sameValue = (a: string, b: string): boolean =>
	timingSafeEqual(sha256(a), sha256(b));

const sameOptional = (a: string | undefined, b: string | undefined): boolean =>
	a === undefined || b === undefined
		? a === undefined && b === undefined
		: sameValue(a, b);

const edgeKey = (
	id: string,
	appSecret: string,
	verifyToken?: string,
): EdgeKey =>
	verifyToken === undefined
		? { id, appSecret }
		: { id, appSecret, verifyToken };

type Resolved = {
	readonly workspaceId: string;
	readonly appSecret?: string;
	readonly verifyToken?: string;
};

type Diff = {
	readonly added: readonly string[];
	readonly removed: readonly string[];
	readonly changed: ReadonlyArray<{
		readonly id: string;
		readonly fields: readonly string[];
	}>;
	readonly unchanged: number;
};

const diffSets = (next: EdgeKeySet, current: EdgeKeySet | null): Diff => {
	const before = new Map((current?.keys ?? []).map((key) => [key.id, key]));
	const after = new Set(next.keys.map((key) => key.id));
	const changed: Array<{ id: string; fields: string[] }> = [];
	let unchanged = 0;
	for (const key of next.keys) {
		const old = before.get(key.id);
		if (!old) continue;
		const fields: string[] = [];
		if (!sameValue(key.appSecret, old.appSecret)) fields.push("app_secret");
		if (!sameOptional(key.verifyToken, old.verifyToken)) {
			fields.push("verify_token");
		}
		if (fields.length > 0) changed.push({ id: key.id, fields });
		else unchanged += 1;
	}
	return {
		added: next.keys.filter((key) => !before.has(key.id)).map((key) => key.id),
		removed: [...before.keys()].filter((id) => !after.has(id)),
		changed,
		unchanged,
	};
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const printableVersionId = (versionId: string | null | undefined): string =>
	typeof versionId === "string" && UUID.test(versionId.toLowerCase())
		? versionId
		: "unknown";
const printableWorkspace = (workspaceId: string): string =>
	UUID.test(workspaceId) ? `ws:${workspaceId}` : "a workspace (malformed id)";

// ─── CLI ────────────────────────────────────────────────────────────────────

export const runEdgeKeysCli = async (
	argv: readonly string[],
	deps: EdgeKeysCliDeps,
): Promise<number> => {
	const redactor = new Redactor();
	const out = (line: string) => deps.stdout(redactor.scrub(line));
	const fail = (line: string) =>
		deps.stderr(redactor.scrub(`edge-keys:export: ${line}`));

	const env = deps.platformEnv;
	const platformSecret = nonEmpty(env.WEBHOOK_SIGNATURE_SECRET);
	const platformToken = nonEmpty(env.META_WEBHOOK_VERIFY_TOKEN);
	redactor.add(platformSecret);
	redactor.add(platformToken);

	const parsed = parseArguments(argv);
	if (!parsed.ok) {
		fail(parsed.problem);
		for (const line of USAGE) deps.stderr(line);
		return EXIT_USAGE;
	}
	const options = parsed.value;
	if (options.help) {
		for (const line of USAGE) out(line);
		return EXIT_OK;
	}
	const target = resolveTarget(options.secretId, env);
	if (!target.ok) {
		fail(target.problem);
		return EXIT_USAGE;
	}
	if (env.SELF_HOSTED === "true") {
		fail(
			"SELF_HOSTED=true: resolveWorkspaceSecret answers with the env fallback for every workspace there; run against the SaaS secret store only",
		);
		return EXIT_USAGE;
	}
	if (platformToken !== undefined && platformSecret === undefined) {
		fail(
			"META_WEBHOOK_VERIFY_TOKEN is set without WEBHOOK_SIGNATURE_SECRET; the platform key needs its app secret",
		);
		return EXIT_USAGE;
	}

	const { secretId, region } = target.value;
	const mode = options.write ? "write" : options.diff ? "diff" : "dry-run";
	out(
		`edge-keys:export mode=${mode} secret-id=${secretId} region=${region} at=${deps.clock().toISOString()}`,
	);
	out(
		`platform app_secret=${platformSecret ? "set" : "unset"} verify_token=${platformToken ? "set" : "unset"}`,
	);

	let workspaceIds: string[];
	try {
		workspaceIds = [...new Set(await deps.listWorkspaceIds())].sort();
	} catch (error) {
		fail(
			`listing workspaces failed: ${redactor.error(error)}; nothing written`,
		);
		return EXIT_FAILURE;
	}

	const resolveOwn = async (
		kind: EdgeKeySecretKind,
		workspaceId: string,
	): Promise<string | undefined> => {
		let value: unknown;
		try {
			value = await deps.resolveSecret(kind, workspaceId);
		} catch (error) {
			if (isMissingSecretError(error)) return undefined;
			throw new LookupFailure(kind, workspaceId, error);
		}
		if (value === undefined || value === null || value === "") return undefined;
		if (typeof value !== "string") {
			throw new LookupFailure(
				kind,
				workspaceId,
				new TypeError("the resolver returned a non-string value"),
			);
		}
		redactor.add(value);
		return value;
	};
	const resolved = await mapBounded(
		workspaceIds,
		RESOLVE_CONCURRENCY,
		async (workspaceId): Promise<Resolved> => {
			const appSecret = await resolveOwn("webhook-signing-secret", workspaceId);
			const verifyToken = await resolveOwn("meta-verify-token", workspaceId);
			return { workspaceId, appSecret, verifyToken };
		},
	);
	if (resolved.failure !== undefined) {
		const failure = resolved.failure;
		fail(
			failure instanceof LookupFailure
				? `lookup failed for ${printableWorkspace(failure.workspaceId)} (${failure.kind}): ${redactor.error(failure.original)}; nothing written`
				: `lookup failed: ${redactor.error(failure)}; nothing written`,
		);
		return EXIT_FAILURE;
	}

	const platform = platformSecret
		? edgeKey("platform", platformSecret, platformToken)
		: undefined;
	const keys: EdgeKey[] = platform ? [platform] : [];
	let withSecret = 0;
	let withoutSecret = 0;
	let verifyTokenOnly = 0;
	let deduplicated = 0;
	for (const entry of resolved.results) {
		if (entry.appSecret === undefined) {
			withoutSecret += 1;
			if (entry.verifyToken !== undefined) verifyTokenOnly += 1;
			continue;
		}
		withSecret += 1;
		if (
			platform &&
			sameValue(entry.appSecret, platform.appSecret) &&
			(entry.verifyToken === undefined ||
				sameOptional(entry.verifyToken, platform.verifyToken))
		) {
			// Same HMAC key and nothing new for GET: the platform key covers it.
			deduplicated += 1;
			continue;
		}
		keys.push(
			edgeKey(`ws:${entry.workspaceId}`, entry.appSecret, entry.verifyToken),
		);
	}

	if (keys.length === 0) {
		fail(
			"no keys: set WEBHOOK_SIGNATURE_SECRET or store a workspace webhook signing secret; nothing written",
		);
		return EXIT_FAILURE;
	}
	let invalidKeys = 0;
	for (const key of keys) {
		try {
			parseEdgeKeySet({ version: 1, keys: [key] });
		} catch (error) {
			invalidKeys += 1;
			const id =
				key.id === "platform"
					? "platform"
					: printableWorkspace(key.id.slice(3));
			fail(
				`invalid key ${id}: ${redactor.message(error).replace(/^keys\[0\]\./, "")}`,
			);
		}
	}
	if (invalidKeys > 0) {
		fail(`validation failed; nothing written`);
		return EXIT_FAILURE;
	}
	let set: EdgeKeySet;
	try {
		set = parseEdgeKeySet({ version: 1, keys });
	} catch (error) {
		fail(`invalid key set: ${redactor.message(error)}; nothing written`);
		return EXIT_FAILURE;
	}

	const verifyTokens = set.keys.filter(
		(key) => key.verifyToken !== undefined,
	).length;
	out(
		`workspaces scanned=${workspaceIds.length} with_secret=${withSecret} without_secret=${withoutSecret} verify_token_only=${verifyTokenOnly}`,
	);
	out(
		`keys total=${set.keys.length} platform=${platform ? 1 : 0} tenant=${set.keys.length - (platform ? 1 : 0)} verify_tokens=${verifyTokens} deduplicated=${deduplicated}`,
	);
	for (const key of set.keys) {
		out(
			`key ${key.id} verify_token=${key.verifyToken === undefined ? "no" : "yes"}`,
		);
	}
	if (!options.diff && !options.write) {
		out(
			"dry run: Secrets Manager not called (pass --diff to compare, --write to store)",
		);
		return EXIT_OK;
	}

	let current: EdgeKeySet | null = null;
	try {
		current = await deps.fetchCurrentSet(target.value);
		for (const key of current.keys) {
			redactor.add(key.appSecret);
			redactor.add(key.verifyToken);
		}
		out(`current present keys=${current.keys.length}`);
	} catch (error) {
		const name = errorName(error);
		if (name === "ResourceNotFoundException") {
			// Terraform creates the secret without a value; the first write fills it.
			out("current absent (ResourceNotFoundException)");
		} else if (name === "EdgeKeySetError") {
			out(`current invalid (${redactor.error(error)})`);
		} else {
			fail(
				`reading the current set failed: ${redactor.error(error)}; nothing written`,
			);
			return EXIT_FAILURE;
		}
	}
	const diff = diffSets(set, current);
	for (const id of diff.added) out(`added ${id}`);
	for (const id of diff.removed) out(`removed ${id}`);
	for (const change of diff.changed) {
		out(`changed ${change.id} fields=${change.fields.join(",")}`);
	}
	out(
		`diff added=${diff.added.length} removed=${diff.removed.length} changed=${diff.changed.length} unchanged=${diff.unchanged}`,
	);
	if (!options.write) return EXIT_OK;

	const changes = diff.added.length + diff.removed.length + diff.changed.length;
	if (changes === 0 && !options.force) {
		out("no change: not written (pass --force to write a new version anyway)");
		return EXIT_OK;
	}
	if (diff.removed.length > 0 && !options.allowRemovals) {
		fail(
			`refusing to write: ${diff.removed.length} key(s) would be removed; check the ids above, then re-run with --allow-removals`,
		);
		return EXIT_FAILURE;
	}
	let written: { readonly versionId: string | null };
	try {
		written = await deps.writeSet(target.value, set);
	} catch (error) {
		fail(
			`write failed: ${redactor.error(error)}; re-run with --diff to see what the secret holds`,
		);
		return EXIT_FAILURE;
	}
	out(
		`wrote versionId=${printableVersionId(written?.versionId)} keys=${set.keys.length} verify_tokens=${verifyTokens}`,
	);
	return EXIT_OK;
};

// ─── Script entry (real dependencies) ───────────────────────────────────────

type DatabaseModule = typeof import("@repo/database");
type AdminClient = ReturnType<DatabaseModule["createAdminClient"]>;

/** Read-only `select id from workspaces` page (no secret table is read here). */
const fetchWorkspacePage =
	(admin: AdminClient) =>
	async (afterId: string | null): Promise<readonly string[]> => {
		let query = admin
			.from("workspaces")
			.select("id")
			.order("id", { ascending: true })
			.limit(WORKSPACE_PAGE_SIZE);
		if (afterId !== null) query = query.gt("id", afterId);
		const { data, error } = await query;
		if (error) throw new Error(`workspaces select failed: ${error.message}`);
		return (data ?? []).map((row) => row.id);
	};

const main = async (): Promise<number> => {
	await import("./load-env");
	let database: DatabaseModule | undefined;
	const loadDatabase = async (): Promise<DatabaseModule> => {
		database ??= await import("@repo/database");
		return database;
	};
	let secrets: SecretsManagerClientLike | undefined;
	const secretsClient = (region: string): SecretsManagerClientLike => {
		secrets ??= createSecretsManagerClient({
			region,
			requestTimeoutMs: SECRETS_REQUEST_TIMEOUT_MS,
			maxAttempts: SECRETS_MAX_ATTEMPTS,
		});
		return secrets;
	};
	const env = process.env;
	return runEdgeKeysCli(process.argv.slice(2), {
		listWorkspaceIds: async () => {
			const { createAdminClient } = await loadDatabase();
			return listWorkspaceIdsPaged(fetchWorkspacePage(createAdminClient()));
		},
		resolveSecret: async (kind, workspaceId) =>
			(await loadDatabase()).resolveWorkspaceSecret(kind, workspaceId),
		platformEnv: {
			WEBHOOK_SIGNATURE_SECRET: env.WEBHOOK_SIGNATURE_SECRET,
			META_WEBHOOK_VERIFY_TOKEN: env.META_WEBHOOK_VERIFY_TOKEN,
			INGRESS_EDGE_KEYS_SECRET_ARN: env.INGRESS_EDGE_KEYS_SECRET_ARN,
			SELF_HOSTED: env.SELF_HOSTED,
		},
		fetchCurrentSet: (target) =>
			fetchEdgeKeySet({
				...target,
				client: secretsClient(target.region),
				signal: AbortSignal.timeout(SECRETS_DEADLINE_MS),
			}),
		writeSet: (target, set) =>
			writeEdgeKeySet({
				...target,
				set,
				client: secretsClient(target.region),
				signal: AbortSignal.timeout(SECRETS_DEADLINE_MS),
			}),
		stdout: (line) => {
			process.stdout.write(`${line}\n`);
		},
		stderr: (line) => {
			process.stderr.write(`${line}\n`);
		},
		clock: () => new Date(),
	});
};

const invokedAsScript = (): boolean => {
	const entry = process.argv[1];
	if (!entry) return false;
	try {
		return pathToFileURL(realpathSync(entry)).href === import.meta.url;
	} catch {
		return false;
	}
};

if (invokedAsScript()) {
	main()
		.then(
			(code) => {
				process.exitCode = code;
			},
			(error: unknown) => {
				const name =
					error instanceof Error && PRINTABLE_ERROR_NAME.test(error.name)
						? error.name
						: "Error";
				process.stderr.write(
					`edge-keys:export: unexpected failure (${name})\n`,
				);
				process.exitCode = EXIT_FAILURE;
			},
		)
		.finally(() => {
			// Exit even if an idle SDK or Supabase socket would keep the loop alive.
			setTimeout(() => process.exit(), 5000).unref();
		});
}
