#!/usr/bin/env node
/**
 * Import ID-only Travio practice links into campaign_recipient_client_contexts.
 *
 * Input: JSONL or JSON array with rows shaped like:
 *   {
 *     "workspaceId": "...",
 *     "campaignId": "...",
 *     "campaignRecipientId": "...",
 *     "contactId": "...",
 *     "travioPraticaIds": ["1066600", "1066500"],
 *     "sourceImportId": "optional-batch-id"
 *   }
 *
 * No rich Travio/customer payloads belong here. This script writes only numeric
 * practice IDs plus importer metadata.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import process from "node:process";

const UUID_RE =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PRATICA_ID_RE = /^[0-9]{1,32}$/;
const MAX_PRACTICE_IDS = 20;
const VALID_FIELD_NAMES = new Set([
	"workspaceId",
	"campaignId",
	"campaignRecipientId",
	"contactId",
	"travioPraticaIds",
	"sourceImportId",
]);

const usage = () => `Usage:
  node scripts/import-travio-practice-links.mjs --input rows.jsonl --dry-run [--report report.json]
  node scripts/import-travio-practice-links.mjs --input rows.jsonl --apply [--report report.json]

Flags:
  --input <path>     JSONL or JSON array input file
  --dry-run          Validate only; do not write
  --apply            Upsert valid rows
  --report <path>    Optional JSON report path
  --skip-db-validation  Dry-run only: validate file shape without recipient DB lookups

Env:
  NEXT_PUBLIC_SUPABASE_URL
  SUPABASE_SECRET_KEY (preferred) or SUPABASE_SERVICE_ROLE_KEY
`;

const parseArgs = (argv) => {
	const args = {
		dryRun: false,
		apply: false,
		input: null,
		report: null,
		skipDbValidation: false,
	};
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === "--dry-run") args.dryRun = true;
		else if (arg === "--apply") args.apply = true;
		else if (arg === "--input") args.input = argv[++i] ?? null;
		else if (arg === "--report") args.report = argv[++i] ?? null;
		else if (arg === "--skip-db-validation") args.skipDbValidation = true;
		else throw new Error(`unknown_arg:${arg}`);
	}
	if (!args.input) throw new Error(`missing_input\n${usage()}`);
	if (args.apply === args.dryRun)
		throw new Error("choose_exactly_one_apply_or_dry_run");
	if (args.apply && args.skipDbValidation) {
		throw new Error("skip_db_validation_only_allowed_for_dry_run");
	}
	return args;
};

const parseInput = (path) => {
	const raw = readFileSync(path, "utf8").trim();
	if (!raw) return [];
	if (raw.startsWith("[")) return JSON.parse(raw);
	return raw
		.split("\n")
		.map((line, index) => ({ line, index: index + 1 }))
		.filter(({ line }) => line.trim().length > 0)
		.map(({ line, index }) => {
			try {
				return JSON.parse(line);
			} catch (error) {
				throw new Error(`invalid_json_line:${index}:${error.message}`);
			}
		});
};

const validateUuid = (value, field, errors) => {
	if (typeof value !== "string" || !UUID_RE.test(value.trim())) {
		errors.push(`invalid_${field}`);
		return null;
	}
	return value.trim();
};

const normalizePracticeIds = (value) => {
	const raw = Array.isArray(value)
		? value
		: typeof value === "string"
			? value.split(/[;,\s]+/)
			: [];
	const valid = [];
	const invalid = [];
	for (const candidate of raw) {
		const trimmed = String(candidate ?? "").trim();
		if (!trimmed) continue;
		if (!PRATICA_ID_RE.test(trimmed)) {
			invalid.push(trimmed);
			continue;
		}
		if (!valid.includes(trimmed)) valid.push(trimmed);
	}
	return {
		valid: valid.slice(0, MAX_PRACTICE_IDS),
		invalid,
		truncated: valid.length > MAX_PRACTICE_IDS,
	};
};

const validateRow = (row, index) => {
	const errors = [];
	if (!row || typeof row !== "object" || Array.isArray(row)) {
		return { index, valid: false, errors: ["row_not_object"] };
	}
	const extraFields = Object.keys(row).filter(
		(field) => !VALID_FIELD_NAMES.has(field),
	);
	if (extraFields.length > 0)
		errors.push(`unexpected_fields:${extraFields.join(",")}`);
	const workspaceId = validateUuid(row.workspaceId, "workspaceId", errors);
	const campaignId = validateUuid(row.campaignId, "campaignId", errors);
	const campaignRecipientId = validateUuid(
		row.campaignRecipientId,
		"campaignRecipientId",
		errors,
	);
	const contactId = validateUuid(row.contactId, "contactId", errors);
	const practiceIds = normalizePracticeIds(row.travioPraticaIds);
	if (practiceIds.valid.length === 0)
		errors.push("no_valid_travio_pratica_ids");
	const sourceImportId =
		typeof row.sourceImportId === "string" &&
		row.sourceImportId.trim().length > 0
			? row.sourceImportId.trim().slice(0, 128)
			: basename(
					process.env.TRAVIO_PRACTICE_LINK_IMPORT_ID ?? "identity-resolution",
				).slice(0, 128);
	return {
		index,
		valid: errors.length === 0,
		errors,
		workspaceId,
		campaignId,
		campaignRecipientId,
		contactId,
		travioPraticaIds: practiceIds.valid,
		invalidTravioPraticaIds: practiceIds.invalid,
		truncated: practiceIds.truncated,
		sourceImportId,
	};
};

const assertRecipientOwnership = async (supabase, row) => {
	const { data, error } = await supabase
		.from("campaign_recipients")
		.select("id")
		.eq("workspace_id", row.workspaceId)
		.eq("campaign_id", row.campaignId)
		.eq("contact_id", row.contactId)
		.eq("id", row.campaignRecipientId)
		.maybeSingle();
	if (error) throw new Error(`recipient_lookup_failed:${error.message}`);
	return Boolean(data?.id);
};

const upsertContext = async (supabase, row) => {
	const payload = {
		workspace_id: row.workspaceId,
		campaign_id: row.campaignId,
		campaign_recipient_id: row.campaignRecipientId,
		contact_id: row.contactId,
		provider: "travio",
		travio_pratica_id: row.travioPraticaIds[0] ?? null,
		travio_pratica_ids: row.travioPraticaIds,
		source: "identity_resolution",
		source_import_id: row.sourceImportId,
		snapshot_at: new Date().toISOString(),
	};
	const { error } = await supabase
		.from("campaign_recipient_client_contexts")
		.upsert(payload, { onConflict: "workspace_id,campaign_recipient_id" });
	if (error) throw new Error(`context_upsert_failed:${error.message}`);
};

const main = async () => {
	const args = parseArgs(process.argv.slice(2));
	const inputRows = parseInput(args.input);
	const validated = inputRows.map((row, index) => validateRow(row, index + 1));
	let supabase = null;
	if (!args.skipDbValidation) {
		const db = await import("@repo/database");
		supabase = db.createAdminClient();
	}

	const report = {
		mode: args.apply ? "apply" : "dry-run",
		inputPath: args.input,
		rowsRead: inputRows.length,
		validRows: 0,
		skippedRows: 0,
		upsertedRows: 0,
		invalidPracticeIdsStripped: 0,
		truncatedRows: 0,
		mismatchedRecipientRows: 0,
		errors: [],
	};

	for (const row of validated) {
		report.invalidPracticeIdsStripped +=
			row.invalidTravioPraticaIds?.length ?? 0;
		if (row.truncated) report.truncatedRows += 1;
		if (!row.valid) {
			report.skippedRows += 1;
			report.errors.push({ index: row.index, errors: row.errors });
			continue;
		}
		if (supabase) {
			const ownsRecipient = await assertRecipientOwnership(supabase, row);
			if (!ownsRecipient) {
				report.skippedRows += 1;
				report.mismatchedRecipientRows += 1;
				report.errors.push({
					index: row.index,
					errors: ["recipient_scope_mismatch"],
				});
				continue;
			}
		}
		report.validRows += 1;
		if (args.apply) {
			await upsertContext(supabase, row);
			report.upsertedRows += 1;
		}
	}

	const serialized = JSON.stringify(report, null, 2);
	if (args.report) writeFileSync(args.report, `${serialized}\n`);
	console.log(serialized);
	if (report.errors.length > 0 && report.validRows === 0) process.exitCode = 1;
};

main().catch((error) => {
	console.error(error instanceof Error ? error.message : error);
	process.exit(1);
});
