#!/usr/bin/env node
/**
 * BORD-567: Manual Futura Draft Responder Pilot Runner
 *
 * Selects a controlled sample of Futura campaign replies and creates
 * message_drafts via the full pipeline:
 *
 *   classifyFuturaReply()
 *     -> runFuturaResponderExecutor()
 *     -> runCampaignResponderDraftInSupabase()
 *     -> message_drafts row pending operator review
 *
 * SAFETY:
 *   - Default is --dry-run. Must explicitly pass --live to create drafts.
 *   - Never inserts into messages or queues outbox_jobs message.dispatch.
 *   - Every DB query is workspace-scoped.
 *   - Limit is capped at 50.
 *
 * Usage:
 *   node scripts/run-futura-campaign-responder-pilot.mjs \
 *     --workspace-id <uuid> \
 *     --campaign-id <uuid> \
 *     [--since <ISO>] \
 *     [--limit <n>] \
 *     [--dry-run | --live] \
 *     [--agent-id <uuid>] \
 *     [--model-provider anthropic|openai|openrouter] \
 *     [--model-id <model>] \
 *     [--agent-version <v>]
 *
 * Requires env:
 *   NEXT_PUBLIC_SUPABASE_URL or SUPABASE_URL
 *   SUPABASE_SERVICE_ROLE_KEY
 *   ANTHROPIC_API_KEY | OPENAI_API_KEY | OPENROUTER_API_KEY  (for --live)
 */

import { createRequire } from "node:module";
import { resolve } from "node:path";

// ---------------------------------------------------------------------------
// CLI argument parsing
// ---------------------------------------------------------------------------

const argv = process.argv.slice(2);

function flag(name) {
	return argv.includes(name);
}

function option(name) {
	const idx = argv.indexOf(name);
	if (idx === -1) return undefined;
	return argv[idx + 1];
}

const workspaceId = option("--workspace-id");
const campaignId = option("--campaign-id");
const sinceArg = option("--since");
const limitArg = option("--limit");
const agentId = option("--agent-id");
const modelProvider = option("--model-provider") ?? "anthropic";
const modelId = option("--model-id") ?? "claude-3-5-haiku-20241022";
const agentVersion = option("--agent-version") ?? "futura-pilot:v1";
const isLive = flag("--live");
const isDryRun = !isLive;

const MAX_LIMIT = 50;
const DEFAULT_LIMIT = 20;
const DEFAULT_SINCE_DAYS = 30;

// ---------------------------------------------------------------------------
// Validate required args
// ---------------------------------------------------------------------------

const errors = [];

if (flag("--live") && flag("--dry-run")) {
	console.error(
		"ERROR: --dry-run and --live are mutually exclusive. Pass one or neither (default is dry-run).",
	);
	process.exit(1);
}

if (!workspaceId) {
	errors.push(
		"--workspace-id <uuid> is required (no env fallback for multi-tenancy)",
	);
}
if (!campaignId) {
	errors.push("--campaign-id <uuid> is required");
}
if (isLive && !agentId) {
	errors.push("--agent-id <uuid> is required when running with --live");
}

if (errors.length > 0) {
	console.error("ERROR: Missing required arguments:");
	for (const e of errors) {
		console.error(`  - ${e}`);
	}
	console.error("");
	console.error("Usage:");
	console.error("  node scripts/run-futura-campaign-responder-pilot.mjs \\");
	console.error("    --workspace-id <uuid> \\");
	console.error("    --campaign-id <uuid> \\");
	console.error("    [--since <ISO timestamp>] \\");
	console.error("    [--limit <n, max 50>] \\");
	console.error("    [--dry-run | --live] \\");
	console.error("    [--agent-id <uuid>]          (required for --live) \\");
	console.error(
		"    [--model-provider anthropic|openai|openrouter]   (default: anthropic) \\",
	);
	console.error(
		"    [--model-id <id>]                (default: claude-3-5-haiku-20241022) \\",
	);
	console.error(
		"    [--agent-version <v>]            (default: futura-pilot:v1)",
	);
	process.exit(1);
}

// ---------------------------------------------------------------------------
// Compute window + limit
// ---------------------------------------------------------------------------

const sinceDate = sinceArg
	? new Date(sinceArg)
	: new Date(Date.now() - DEFAULT_SINCE_DAYS * 24 * 60 * 60 * 1000);

if (Number.isNaN(sinceDate.getTime())) {
	console.error(
		`ERROR: --since value is not a valid ISO timestamp: ${sinceArg}`,
	);
	process.exit(1);
}

const since = sinceDate.toISOString();

const rawLimit =
	limitArg !== undefined ? Number.parseInt(limitArg, 10) : DEFAULT_LIMIT;
if (Number.isNaN(rawLimit) || rawLimit < 1) {
	console.error(`ERROR: --limit must be a positive integer, got: ${limitArg}`);
	process.exit(1);
}
const limit = Math.min(rawLimit, MAX_LIMIT);

// ---------------------------------------------------------------------------
// Live-run warning banner
// ---------------------------------------------------------------------------

if (isLive) {
	console.error("");
	console.error(
		"!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!",
	);
	console.error(
		"!!  LIVE MODE — drafts WILL be created in message_drafts   !!",
	);
	console.error("!!  workspace:", workspaceId);
	console.error("!!  campaign: ", campaignId);
	console.error("!!  limit:    ", limit);
	console.error(
		"!!  Ctrl-C now to abort.                                    !!",
	);
	console.error(
		"!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!",
	);
	console.error("");
	// Give operator 3 seconds to abort
	await new Promise((res) => setTimeout(res, 3000));
}

// ---------------------------------------------------------------------------
// Load env from .env.local if needed
// ---------------------------------------------------------------------------

if (!process.env.NEXT_PUBLIC_SUPABASE_URL && !process.env.SUPABASE_URL) {
	try {
		const { readFileSync } = await import("node:fs");
		const envFile = readFileSync(
			new URL("../.env.local", import.meta.url),
			"utf8",
		);
		for (const line of envFile.split("\n")) {
			const eqIdx = line.indexOf("=");
			if (eqIdx === -1) continue;
			const key = line.slice(0, eqIdx).trim();
			const val = line
				.slice(eqIdx + 1)
				.trim()
				.replace(/^["']|["']$/g, "");
			if (key && !process.env[key]) {
				process.env[key] = val;
			}
		}
	} catch {
		// .env.local is optional
	}
}

// ---------------------------------------------------------------------------
// Supabase env validation
// ---------------------------------------------------------------------------

const supabaseUrl =
	process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.SUPABASE_URL;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl || !serviceRoleKey) {
	console.error(
		"ERROR: NEXT_PUBLIC_SUPABASE_URL (or SUPABASE_URL) and SUPABASE_SERVICE_ROLE_KEY must be set.",
	);
	process.exit(1);
}

// ---------------------------------------------------------------------------
// LLM API key resolution
// ---------------------------------------------------------------------------

let apiKey = null;
if (isLive) {
	if (modelProvider === "anthropic") {
		apiKey = process.env.ANTHROPIC_API_KEY;
		if (!apiKey) {
			console.error(
				"ERROR: ANTHROPIC_API_KEY is required for --live --model-provider anthropic",
			);
			process.exit(1);
		}
	} else if (modelProvider === "openai") {
		apiKey = process.env.OPENAI_API_KEY;
		if (!apiKey) {
			console.error(
				"ERROR: OPENAI_API_KEY is required for --live --model-provider openai",
			);
			process.exit(1);
		}
	} else if (modelProvider === "openrouter") {
		apiKey = process.env.OPENROUTER_API_KEY;
		if (!apiKey) {
			console.error(
				"ERROR: OPENROUTER_API_KEY is required for --live --model-provider openrouter",
			);
			process.exit(1);
		}
	} else {
		console.error(
			`ERROR: Unknown --model-provider: ${modelProvider}. Must be anthropic|openai|openrouter`,
		);
		process.exit(1);
	}
}

// ---------------------------------------------------------------------------
// Load workspace packages via createRequire (ESM-from-CJS compatible)
// ---------------------------------------------------------------------------

const root = resolve(new URL(".", import.meta.url).pathname, "..");
const databasePkgPath = resolve(root, "packages/database");
const domainPkgPath = resolve(root, "packages/domain");
const aiPkgPath = resolve(root, "packages/ai");

const _requireFromDatabase = createRequire(`${databasePkgPath}/package.json`);
const _requireFromDomain = createRequire(`${domainPkgPath}/package.json`);
const _requireFromAi = createRequire(`${aiPkgPath}/package.json`);

// Dynamic imports via tsx (available at dev time via npx)
// The packages expose TypeScript source, we use tsx to transpile on-the-fly.
// We import via the package.json "main" entry (./src/index.ts).

// Use process.env workaround to satisfy the admin-client env resolver
process.env.NEXT_PUBLIC_SUPABASE_URL = supabaseUrl;
process.env.SUPABASE_SERVICE_ROLE_KEY = serviceRoleKey;

// We use tsx (available in root devDependencies) to import TS workspace packages.
const _tsxBin = process.env.TSX_BIN ?? resolve(root, "node_modules/.bin/tsx");

// Instead of tsx (which might not be available at root), we dynamically import
// using the workspace package's resolved paths via jiti or tsx. Since the
// existing scripts use createRequire + @supabase/supabase-js, we follow that
// pattern for the Supabase client, but for the domain/AI packages we need TSX.

// Check if tsx is available as a global (npx tsx)
// The packages are TypeScript-source packages. We register tsx loader.
const { register } = await import("node:module");
try {
	// Node 22.12+ supports --import tsx/esm. For older or programmatic use:
	const tsxEsmPath = new URL(
		`file://${resolve(root, "node_modules/tsx/dist/esm/index.cjs")}`,
	);
	// Try TSX ESM loader registration
	try {
		register(tsxEsmPath.href, import.meta.url);
	} catch {
		// tsx ESM loader not available at that path — try alternate location
		try {
			const alt = new URL(
				`file://${resolve(root, "node_modules/tsx/dist/esm/index.js")}`,
			);
			register(alt.href, import.meta.url);
		} catch {
			// tsx loader registration failed — imports below may still work if
			// the packages have prebuilt JS, or will fail with a clear error.
		}
	}
} catch {
	// register not available (older Node) — proceed; may fail on TS import
}

// Now attempt to import the workspace packages
let createAdminClient;
let resolveCampaignResponderContextInSupabase;
let runCampaignResponderDraftInSupabase;
let classifyFuturaReply;
let runFuturaResponderExecutor;

try {
	const dbPkg = await import("@repo/database");
	createAdminClient = dbPkg.createAdminClient;
	resolveCampaignResponderContextInSupabase =
		dbPkg.resolveCampaignResponderContextInSupabase;
	runCampaignResponderDraftInSupabase =
		dbPkg.runCampaignResponderDraftInSupabase;
} catch (err) {
	console.error(
		"ERROR: Could not load @repo/database. Ensure tsx is available (npx tsx or install in root devDependencies).",
	);
	console.error(err.message);
	process.exit(1);
}

try {
	const domainPkg = await import("@repo/domain");
	classifyFuturaReply = domainPkg.classifyFuturaReply;
	if (!classifyFuturaReply) {
		// classifyFuturaReply may not be in the main index — import directly
		const classifierMod = await import(
			`${domainPkgPath}/src/agents/futura-responder-classifier.ts`
		);
		classifyFuturaReply = classifierMod.classifyFuturaReply;
	}
} catch (err) {
	console.error("ERROR: Could not load @repo/domain / classifyFuturaReply.");
	console.error(err.message);
	process.exit(1);
}

if (isLive) {
	try {
		const aiPkg = await import(
			`${aiPkgPath}/src/campaign-responder/futura-executor.ts`
		);
		runFuturaResponderExecutor = aiPkg.runFuturaResponderExecutor;
	} catch (err) {
		console.error(
			"ERROR: Could not load runFuturaResponderExecutor from @repo/ai.",
		);
		console.error(err.message);
		process.exit(1);
	}
}

// ---------------------------------------------------------------------------
// Build admin client
// ---------------------------------------------------------------------------

const admin = createAdminClient();

// ---------------------------------------------------------------------------
// Helper: query with workspace scoping
// ---------------------------------------------------------------------------

// Note: all queries below apply .eq("workspace_id", workspaceId) directly
// to ensure scoping is explicit and visible at each call site.

// ---------------------------------------------------------------------------
// Baseline outbound message count (invariant check)
// ---------------------------------------------------------------------------

const beforeCount = await (async () => {
	const { count, error } = await admin
		.from("messages")
		.select("*", { count: "exact", head: true })
		.eq("workspace_id", workspaceId)
		.eq("direction", "outbound");
	if (error) throw new Error(`baseline message count failed: ${error.message}`);
	return count ?? 0;
})();

// ---------------------------------------------------------------------------
// Fetch inbound messages in the time window
// ---------------------------------------------------------------------------

console.log("=== Futura Campaign Responder Pilot Runner ===");
console.log(
	`Mode:      ${isDryRun ? "DRY-RUN (no drafts will be created)" : "LIVE"}`,
);
console.log(`Workspace: ${workspaceId}`);
console.log(`Campaign:  ${campaignId}`);
console.log(`Window:    ${since} to now`);
console.log(`Limit:     ${limit}`);
console.log(`Model:     ${modelProvider} / ${modelId}`);
console.log(`Version:   ${agentVersion}`);
console.log("");

const { data: rawMessages, error: msgError } = await admin
	.from("messages")
	.select(
		"id, conversation_id, contact_id, direction, created_at, body, payload, status, workspace_id",
	)
	.eq("workspace_id", workspaceId)
	.eq("direction", "inbound")
	.gte("created_at", since)
	.order("created_at", { ascending: false })
	.limit(limit);

if (msgError) {
	console.error(`ERROR: Failed to fetch inbound messages: ${msgError.message}`);
	process.exit(1);
}

const messages = rawMessages ?? [];
console.log(`Sampled:   ${messages.length} inbound messages`);

if (messages.length === 0) {
	console.log("No inbound messages found in window. Exiting.");
	process.exit(0);
}

// ---------------------------------------------------------------------------
// Load conversations + contacts for exclusion filters
// ---------------------------------------------------------------------------

const conversationIds = [
	...new Set(messages.map((m) => m.conversation_id).filter(Boolean)),
];
const contactIds = [
	...new Set(messages.map((m) => m.contact_id).filter(Boolean)),
];

const { data: conversations, error: convError } = await admin
	.from("conversations")
	.select("id, needs_human, workspace_id")
	.eq("workspace_id", workspaceId)
	.in("id", conversationIds);

if (convError) {
	console.error(`ERROR: Failed to fetch conversations: ${convError.message}`);
	process.exit(1);
}

const { data: contacts, error: contactError } = await admin
	.from("contacts")
	.select("id, subscriber_status, consent_state, workspace_id")
	.eq("workspace_id", workspaceId)
	.in("id", contactIds);

if (contactError) {
	console.error(`ERROR: Failed to fetch contacts: ${contactError.message}`);
	process.exit(1);
}

const conversationMap = new Map((conversations ?? []).map((c) => [c.id, c]));
const contactMap = new Map((contacts ?? []).map((c) => [c.id, c]));

// ---------------------------------------------------------------------------
// Exclusion filter pass
// ---------------------------------------------------------------------------

const excluded = {
	needs_human: 0,
	unsubscribed: 0,
	not_opted_in: 0,
};

const eligible = [];

for (const msg of messages) {
	const conv = conversationMap.get(msg.conversation_id);
	if (conv?.needs_human === true) {
		excluded.needs_human++;
		continue;
	}

	const contact = contactMap.get(msg.contact_id);
	if (contact?.subscriber_status === "unsubscribed") {
		excluded.unsubscribed++;
		continue;
	}
	if (contact && contact.consent_state !== "opted_in") {
		excluded.not_opted_in++;
		continue;
	}

	eligible.push(msg);
}

const totalExcluded =
	excluded.needs_human + excluded.unsubscribed + excluded.not_opted_in;
console.log(
	`Excluded:  ${totalExcluded} (needs_human=${excluded.needs_human}, unsubscribed=${excluded.unsubscribed}, not_opted_in=${excluded.not_opted_in})`,
);
console.log(`Eligible:  ${eligible.length}`);
console.log("");

// ---------------------------------------------------------------------------
// Process each eligible message
// ---------------------------------------------------------------------------

const stats = {
	created_draft: 0,
	duplicate_skipped: 0,
	skipped_no_draft: 0,
	opt_out_classified: 0,
	context_skipped: 0,
	errors: 0,
};

const errorDetails = [];

for (const msg of eligible) {
	const msgId = msg.id;

	try {
		// ----------------------------------------------------------------
		// Step A: Resolve campaign context
		// ----------------------------------------------------------------
		let campaignContext;
		try {
			campaignContext = await resolveCampaignResponderContextInSupabase(admin, {
				workspaceId,
				inboundMessageId: msgId,
			});
		} catch (ctxErr) {
			stats.errors++;
			errorDetails.push(
				`  msg ${msgId}: context resolution failed — ${ctxErr.message}`,
			);
			continue;
		}

		// Skip unsolicited/ambiguous when we have a specific campaign filter
		if (
			(campaignContext.kind === "unsolicited" ||
				campaignContext.kind === "ambiguous") &&
			campaignId
		) {
			// Check if the resolved context belongs to our target campaign
			// (ambiguous may have candidates; unsolicited has none)
			const inTargetCampaign =
				campaignContext.kind === "campaign" &&
				campaignContext.campaign?.id === campaignId;

			if (!inTargetCampaign) {
				// For unsolicited / ambiguous, skip unless campaign matches
				stats.context_skipped++;
				continue;
			}
		}

		if (campaignContext.kind === "campaign" && campaignId) {
			if (campaignContext.campaign?.id !== campaignId) {
				// Attributed to a different campaign — skip
				stats.context_skipped++;
				continue;
			}
		}

		// ----------------------------------------------------------------
		// Step B: Classify the reply
		// ----------------------------------------------------------------
		const contact = contactMap.get(msg.contact_id);
		const isOptedOut = contact?.subscriber_status === "unsubscribed";

		// Extract button payload from message payload JSON
		let buttonPayload = null;
		try {
			const payload =
				msg.payload && typeof msg.payload === "object"
					? msg.payload
					: typeof msg.payload === "string"
						? JSON.parse(msg.payload)
						: null;
			buttonPayload =
				payload?.buttonId ??
				payload?.button_id ??
				payload?.interactive?.button_reply?.id ??
				null;
		} catch {
			// ignore parse errors — buttonPayload stays null
		}

		const replyText = msg.body ?? "";

		const classifierResult = classifyFuturaReply({
			replyText,
			buttonPayload,
			isOptedOut,
		});

		// Tally opt_out classifications
		if (
			classifierResult.route === "opt_out" &&
			classifierResult.resolved === true
		) {
			stats.opt_out_classified++;
		}

		// ----------------------------------------------------------------
		// Step C: Dry-run path — print plan, no DB writes
		// ----------------------------------------------------------------
		if (isDryRun) {
			console.log(
				`  [DRY-RUN] msg=${msgId} ` +
					`kind=${campaignContext.kind} ` +
					`classifier.resolved=${classifierResult.resolved} ` +
					`classifier.route=${classifierResult.route ?? "unresolved"} ` +
					`classifier.intent=${classifierResult.intent ?? "-"}`,
			);
			// Simulate what would happen
			if (
				classifierResult.resolved === true &&
				classifierResult.route === "opt_out"
			) {
				stats.skipped_no_draft++;
			} else {
				// Would create a draft (or duplicate_skipped if already exists)
				stats.created_draft++;
			}
			continue;
		}

		// ----------------------------------------------------------------
		// Step D: Live path — call executor + finalizer
		// ----------------------------------------------------------------

		// Build the executeResponder callback wrapping runFuturaResponderExecutor
		const executeResponder = async (executorInput) => {
			return runFuturaResponderExecutor({
				campaignContext: executorInput.campaignContext,
				classifierResult,
				inboundText: replyText,
				inboundMessageId: msgId,
				model: {
					provider: modelProvider,
					modelId,
					apiKey,
				},
			});
		};

		const result = await runCampaignResponderDraftInSupabase(admin, {
			workspaceId,
			inboundMessageId: msgId,
			agentId,
			agentVersion,
			campaignContext,
			executeResponder,
		});

		if (result.action === "created_draft") {
			stats.created_draft++;
			console.log(
				`  [LIVE] created_draft msg=${msgId} draftId=${result.draftId} route=${result.route}`,
			);
		} else if (result.action === "duplicate_skipped") {
			stats.duplicate_skipped++;
			console.log(
				`  [LIVE] duplicate_skipped msg=${msgId} draftId=${result.draftId}`,
			);
		} else if (result.action === "skipped_no_draft") {
			stats.skipped_no_draft++;
			console.log(
				`  [LIVE] skipped_no_draft msg=${msgId} route=${result.route ?? "-"}`,
			);
		}
	} catch (err) {
		stats.errors++;
		errorDetails.push(`  msg ${msgId}: ${err.message}`);
		console.error(`  ERROR processing msg ${msgId}: ${err.message}`);
	}
}

// ---------------------------------------------------------------------------
// Outbound messages invariant check
// ---------------------------------------------------------------------------

const { count: afterCount, error: afterCountError } = await admin
	.from("messages")
	.select("*", { count: "exact", head: true })
	.eq("workspace_id", workspaceId)
	.eq("direction", "outbound");

const outboundCreated = afterCountError
	? "UNKNOWN (count query failed)"
	: (afterCount ?? 0) - beforeCount;

const invariantOk = !afterCountError && Number(outboundCreated) === 0;

// ---------------------------------------------------------------------------
// Audit summary
// ---------------------------------------------------------------------------

console.log("");
console.log("=== Futura Campaign Responder Pilot Run — Summary ===");
console.log(`Mode:      ${isDryRun ? "DRY-RUN (no drafts created)" : "LIVE"}`);
console.log(`Campaign:  ${campaignId}`);
console.log(`Window:    ${since} to now`);
console.log("");
console.log(`Sampled:              ${messages.length} messages`);
console.log(
	`Excluded:             ${totalExcluded} (needs_human=${excluded.needs_human}, unsubscribed=${excluded.unsubscribed}, not_opted_in=${excluded.not_opted_in})`,
);
console.log(
	`Context-skipped:      ${stats.context_skipped} (different campaign / unsolicited)`,
);
console.log(`Eligible:             ${eligible.length}`);
console.log("");
console.log("Results:");
console.log(`  created_draft:       ${stats.created_draft}`);
console.log(`  duplicate_skipped:   ${stats.duplicate_skipped}`);
console.log(
	`  skipped_no_draft:    ${stats.skipped_no_draft} (no_reply/opt_out/blocked)`,
);
console.log(`  opt_out_classified:  ${stats.opt_out_classified}`);
console.log(`  errors:              ${stats.errors}`);
console.log("");
console.log(
	`Outbound messages created: ${outboundCreated}   <- MUST always be 0`,
);

if (!invariantOk) {
	console.error("");
	console.error(
		"INVARIANT VIOLATION: Outbound messages were created during this run!",
	);
	console.error(
		"This indicates a pipeline bug. Do not run again until investigated.",
	);
	process.exit(2);
}

if (errorDetails.length > 0) {
	console.log("");
	console.log("Error details:");
	for (const d of errorDetails) {
		console.log(d);
	}
}

if (isDryRun) {
	console.log("");
	console.log(
		"Dry-run complete. Pass --live to create real drafts (also requires --agent-id).",
	);
}
