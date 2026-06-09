#!/usr/bin/env node
/**
 * Import bounded GB travel/customer context (gb_travel_context_v1) into the
 * server-only contact_travel_context_snapshots table.
 *
 * The rich UDB/Travio extraction happens OUTSIDE this repo (GB tooling produces
 * a prepared file). This script is the validated, idempotent upsert step —
 * mirroring scripts/import-travio-practice-links.mjs. It writes ONE snapshot per
 * (workspaceId, contactId) and re-clamps / strips every field so a malformed or
 * over-broad export can never land raw UDB rows, surnames, document numbers,
 * tax codes, addresses, or phone numbers in the snapshot.
 *
 * Input: JSONL or JSON array. Each row:
 *   - workspaceId (uuid, required)
 *   - contactId (uuid, required)
 *   - conversationId (uuid, optional; queues CAPI quote/purchase events on apply)
 *   - attributionId (uuid, optional; narrows CAPI attribution matching)
 *   - clientMasterDataId (optional internal id; never shown to the customer)
 *   - sourceHash (optional provenance/dedupe hash)
 *   - dataFreshness (optional freshness label/date)
 *   - context (bounded gb_travel_context_v1 summary; see normalizeContext below
 *     for the exact accepted shape: party, preferences, history, commercial,
 *     operatorHighlights, promptSummary). Trips carry only destination, dates,
 *     pax counts, prices, status and service names.
 *
 * Anything outside this bounded shape is dropped. Disallowed PII keys (surname,
 * lastName, phone, email, taxCode, fiscalCode, documentNumber, address, dob,
 * birthDate, etc.) anywhere in the row cause the row to be SKIPPED.
 */
import { readFileSync, writeFileSync } from "node:fs";
import process from "node:process";

const UUID_RE =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const TOP_LEVEL_FIELDS = new Set([
	"workspaceId",
	"contactId",
	"conversationId",
	"attributionId",
	"clientMasterDataId",
	"sourceHash",
	"dataFreshness",
	"context",
]);

// Any of these substrings appearing as an object key anywhere in the row marks
// it as carrying disallowed PII; the row is skipped rather than silently
// stripped, so the operator notices and fixes the export.
const FORBIDDEN_KEY_SUBSTRINGS = [
	"surname",
	"lastname",
	"familyname",
	"phone",
	"mobile",
	"whatsapp",
	"email",
	"taxcode",
	"fiscalcode",
	"codicefiscale",
	"document",
	"passport",
	"idcard",
	"address",
	"indirizzo",
	"street",
	"zip",
	"postal",
	"cap",
	"dob",
	"dateofbirth",
	"birthdate",
	"datanascita",
	"iban",
	"creditcard",
	"ssn",
];

const MAX_DESTINATIONS = 12;
const MAX_SERVICES = 12;
const MAX_QUOTES = 5;
const MAX_FAMILY_MEMBERS = 16;
const MAX_AGES = 16;
const MAX_HIGHLIGHTS = 5;
const MAX_BUDGET_SIGNALS = 8;
const MAX_SEASONALITY = 8;
const MAX_PROMPT_SUMMARY = 1500;
const MAX_HIGHLIGHT = 240;
const MAX_NOTES = 1000;
const MAX_STR = 120;
const MAX_CONTEXT_BYTES = 16384; // matches the DB CHECK (pg_column_size <= 16384)

const usage = () => `Usage:
  node scripts/import-contact-travel-context.mjs --input rows.jsonl --dry-run [--report report.json]
  node scripts/import-contact-travel-context.mjs --input rows.jsonl --apply [--report report.json]

Flags:
  --input <path>        JSONL or JSON array input file
  --dry-run             Validate only; do not write
  --apply               Upsert valid rows
  --report <path>       Optional JSON report path
  --skip-db-validation  Dry-run only: validate file shape without contact DB lookups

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

const validateOptionalUuid = (value, field, errors) => {
	if (value === undefined || value === null || value === "") return null;
	return validateUuid(value, field, errors);
};

// Recursively scan for any forbidden key anywhere in the row (case/separator
// insensitive). Returns the list of offending keys found.
const findForbiddenKeys = (value, found = new Set()) => {
	if (Array.isArray(value)) {
		for (const item of value) findForbiddenKeys(item, found);
	} else if (value && typeof value === "object") {
		for (const key of Object.keys(value)) {
			const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, "");
			for (const bad of FORBIDDEN_KEY_SUBSTRINGS) {
				if (normalized.includes(bad)) found.add(key);
			}
			findForbiddenKeys(value[key], found);
		}
	}
	return [...found];
};

const cleanStr = (value, max = MAX_STR) => {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed.slice(0, max) : undefined;
};

const cleanNum = (value, { min, max, integer }) => {
	const num = typeof value === "number" ? value : Number(value);
	if (!Number.isFinite(num) || num < min || num > max) return undefined;
	return integer ? Math.trunc(num) : num;
};

const cleanStrArr = (value, { max, maxLen = MAX_STR }) => {
	if (!Array.isArray(value)) return undefined;
	const out = [];
	for (const item of value) {
		const c = cleanStr(item, maxLen);
		if (c && !out.includes(c)) out.push(c);
		if (out.length >= max) break;
	}
	return out.length > 0 ? out : undefined;
};

const cleanNumArr = (value, { max, min, maxVal, integer }) => {
	if (!Array.isArray(value)) return undefined;
	const out = [];
	for (const item of value) {
		const n = cleanNum(item, { min, max: maxVal, integer });
		if (n !== undefined) out.push(n);
		if (out.length >= max) break;
	}
	return out.length > 0 ? out : undefined;
};

const compact = (obj) => {
	const entries = Object.entries(obj).filter(([, v]) => v !== undefined);
	return entries.length > 0 ? Object.fromEntries(entries) : undefined;
};

const asObj = (value) =>
	value && typeof value === "object" && !Array.isArray(value) ? value : {};

const normalizeTrip = (value) => {
	const raw = asObj(value);
	return compact({
		reservationId: cleanStr(raw.reservationId, 64),
		destination: cleanStr(raw.destination),
		departureDate: cleanStr(raw.departureDate, 40),
		returnDate: cleanStr(raw.returnDate, 40),
		month: cleanNum(raw.month, { min: 1, max: 12, integer: true }),
		season: cleanStr(raw.season, 40),
		paxCount: cleanNum(raw.paxCount, { min: 0, max: 64, integer: true }),
		priceGross: cleanNum(raw.priceGross, { min: 0, max: 1_000_000 }),
		priceNet: cleanNum(raw.priceNet, { min: 0, max: 1_000_000 }),
		pricePerPax: cleanNum(raw.pricePerPax, { min: 0, max: 1_000_000 }),
		status: cleanNum(raw.status, { min: 0, max: 99, integer: true }),
		statusName: cleanStr(raw.statusName, 80),
		services: cleanStrArr(raw.services, { max: MAX_SERVICES }),
	});
};

const normalizeContext = (value) => {
	const ctx = asObj(value);

	const partyRaw = asObj(ctx.party);
	const familyMembers = (
		Array.isArray(partyRaw.familyMembers) ? partyRaw.familyMembers : []
	)
		.slice(0, MAX_FAMILY_MEMBERS)
		.map((m) => {
			const member = asObj(m);
			const age = cleanNum(member.age, { min: 0, max: 120, integer: true });
			return compact({
				firstName: cleanStr(member.firstName, 60),
				role: ["adult", "child", "unknown"].includes(member.role)
					? member.role
					: undefined,
				age: age ?? null,
			});
		})
		.filter(Boolean);
	const party = compact({
		typicalPaxCount: cleanNum(partyRaw.typicalPaxCount, {
			min: 0,
			max: 64,
			integer: true,
		}),
		adultsCount: cleanNum(partyRaw.adultsCount, {
			min: 0,
			max: 64,
			integer: true,
		}),
		childrenCount: cleanNum(partyRaw.childrenCount, {
			min: 0,
			max: 64,
			integer: true,
		}),
		childrenAges: cleanNumArr(partyRaw.childrenAges, {
			max: MAX_AGES,
			min: 0,
			maxVal: 120,
			integer: true,
		}),
		familyMembers: familyMembers.length > 0 ? familyMembers : undefined,
		confidence: ["high", "medium", "low"].includes(partyRaw.confidence)
			? partyRaw.confidence
			: undefined,
	});

	const prefRaw = asObj(ctx.preferences);
	const preferences = compact({
		historicalDestinations: cleanStrArr(prefRaw.historicalDestinations, {
			max: MAX_DESTINATIONS,
		}),
		confirmedDestinations: cleanStrArr(prefRaw.confirmedDestinations, {
			max: MAX_DESTINATIONS,
		}),
		quotedDestinations: cleanStrArr(prefRaw.quotedDestinations, {
			max: MAX_DESTINATIONS,
		}),
		flowDestinations: cleanStrArr(prefRaw.flowDestinations, {
			max: MAX_DESTINATIONS,
		}),
		flowNotes: cleanStr(prefRaw.flowNotes, MAX_NOTES),
		preferredMonths: cleanNumArr(prefRaw.preferredMonths, {
			max: 12,
			min: 1,
			maxVal: 12,
			integer: true,
		}),
		seasonality: cleanStrArr(prefRaw.seasonality, {
			max: MAX_SEASONALITY,
			maxLen: 40,
		}),
	});

	const histRaw = asObj(ctx.history);
	const recentQuotes = (
		Array.isArray(histRaw.recentQuotes) ? histRaw.recentQuotes : []
	)
		.slice(0, MAX_QUOTES)
		.map(normalizeTrip)
		.filter(Boolean);
	const history = compact({
		reservationsCount: cleanNum(histRaw.reservationsCount, {
			min: 0,
			max: 100_000,
			integer: true,
		}),
		confirmedCount: cleanNum(histRaw.confirmedCount, {
			min: 0,
			max: 100_000,
			integer: true,
		}),
		quotedCount: cleanNum(histRaw.quotedCount, {
			min: 0,
			max: 100_000,
			integer: true,
		}),
		cancelledCount: cleanNum(histRaw.cancelledCount, {
			min: 0,
			max: 100_000,
			integer: true,
		}),
		lastConfirmedTrip: normalizeTrip(histRaw.lastConfirmedTrip),
		recentQuotes: recentQuotes.length > 0 ? recentQuotes : undefined,
	});

	const commRaw = asObj(ctx.commercial);
	const commercial = compact({
		ltvNet: cleanNum(commRaw.ltvNet, { min: 0, max: 100_000_000 }),
		avgConfirmedGross: cleanNum(commRaw.avgConfirmedGross, {
			min: 0,
			max: 1_000_000,
		}),
		avgConfirmedNet: cleanNum(commRaw.avgConfirmedNet, {
			min: 0,
			max: 1_000_000,
		}),
		avgConfirmedPerPax: cleanNum(commRaw.avgConfirmedPerPax, {
			min: 0,
			max: 1_000_000,
		}),
		lastGross: cleanNum(commRaw.lastGross, { min: 0, max: 1_000_000 }),
		lastPerPax: cleanNum(commRaw.lastPerPax, { min: 0, max: 1_000_000 }),
		budgetSignals: cleanStrArr(commRaw.budgetSignals, {
			max: MAX_BUDGET_SIGNALS,
			maxLen: 80,
		}),
	});

	return compact({
		version: "gb_travel_context_v1",
		party,
		preferences,
		history,
		commercial,
		operatorHighlights: cleanStrArr(ctx.operatorHighlights, {
			max: MAX_HIGHLIGHTS,
			maxLen: MAX_HIGHLIGHT,
		}),
		promptSummary: cleanStr(ctx.promptSummary, MAX_PROMPT_SUMMARY),
	});
};

const validateRow = (row, index) => {
	const errors = [];
	if (!row || typeof row !== "object" || Array.isArray(row)) {
		return { index, valid: false, errors: ["row_not_object"] };
	}
	const extraFields = Object.keys(row).filter(
		(field) => !TOP_LEVEL_FIELDS.has(field),
	);
	if (extraFields.length > 0)
		errors.push(`unexpected_fields:${extraFields.join(",")}`);

	const forbidden = findForbiddenKeys(row);
	if (forbidden.length > 0)
		errors.push(`forbidden_pii_keys:${forbidden.join(",")}`);

	const workspaceId = validateUuid(row.workspaceId, "workspaceId", errors);
	const contactId = validateUuid(row.contactId, "contactId", errors);
	const conversationId = validateOptionalUuid(
		row.conversationId,
		"conversationId",
		errors,
	);
	const attributionId = validateOptionalUuid(
		row.attributionId,
		"attributionId",
		errors,
	);

	const context = normalizeContext(row.context);
	// A snapshot must carry at least one bounded signal beyond the version.
	const hasSignal =
		context && Object.keys(context).some((k) => k !== "version");
	if (!hasSignal) errors.push("empty_travel_context");

	const contextBytes = context ? Buffer.byteLength(JSON.stringify(context)) : 0;
	if (contextBytes > MAX_CONTEXT_BYTES) errors.push("context_too_large");

	const clientMasterDataId = cleanStr(row.clientMasterDataId, 128) ?? null;
	const sourceHash = cleanStr(row.sourceHash, 128) ?? null;
	const dataFreshness = cleanStr(row.dataFreshness, 64) ?? null;

	return {
		index,
		valid: errors.length === 0,
		errors,
		workspaceId,
		contactId,
		conversationId,
		attributionId,
		clientMasterDataId,
		sourceHash,
		dataFreshness,
		context: context ?? { version: "gb_travel_context_v1" },
		contextBytes,
		forbiddenKeys: forbidden,
	};
};

const assertContactOwnership = async (supabase, row) => {
	const { data, error } = await supabase
		.from("contacts")
		.select("id")
		.eq("workspace_id", row.workspaceId)
		.eq("id", row.contactId)
		.maybeSingle();
	if (error) throw new Error(`contact_lookup_failed:${error.message}`);
	return Boolean(data?.id);
};

const maybeQueueCapiEvents = async (db, supabase, row) => {
	if (!row.conversationId) return null;
	return db.queueTravelContextCapiEventsForConversation(supabase, {
		workspaceId: row.workspaceId,
		contactId: row.contactId,
		conversationId: row.conversationId,
		attributionId: row.attributionId,
		travel: row.context,
		snapshotAt: new Date().toISOString(),
	});
};

const upsertSnapshot = async (supabase, row) => {
	const payload = {
		workspace_id: row.workspaceId,
		contact_id: row.contactId,
		provider: "travio_udb",
		client_master_data_id: row.clientMasterDataId,
		version: "gb_travel_context_v1",
		context: row.context,
		source_hash: row.sourceHash,
		data_freshness: row.dataFreshness,
		loaded_at: new Date().toISOString(),
		snapshot_at: new Date().toISOString(),
	};
	const { error } = await supabase
		.from("contact_travel_context_snapshots")
		.upsert(payload, { onConflict: "workspace_id,contact_id" });
	if (error) throw new Error(`snapshot_upsert_failed:${error.message}`);
};

const main = async () => {
	const args = parseArgs(process.argv.slice(2));
	const inputRows = parseInput(args.input);
	const validated = inputRows.map((row, index) => validateRow(row, index + 1));
	let db = null;
	let supabase = null;
	if (!args.skipDbValidation) {
		db = await import("@repo/database");
		supabase = db.createAdminClient();
	}

	const report = {
		mode: args.apply ? "apply" : "dry-run",
		inputPath: args.input,
		rowsRead: inputRows.length,
		validRows: 0,
		skippedRows: 0,
		upsertedRows: 0,
		forbiddenPiiRows: 0,
		oversizeRows: 0,
		mismatchedContactRows: 0,
		errors: [],
	};

	for (const row of validated) {
		if (row.forbiddenKeys?.length) report.forbiddenPiiRows += 1;
		if (row.contextBytes > MAX_CONTEXT_BYTES) report.oversizeRows += 1;
		if (!row.valid) {
			report.skippedRows += 1;
			report.errors.push({ index: row.index, errors: row.errors });
			continue;
		}
		if (supabase) {
			const ownsContact = await assertContactOwnership(supabase, row);
			if (!ownsContact) {
				report.skippedRows += 1;
				report.mismatchedContactRows += 1;
				report.errors.push({
					index: row.index,
					errors: ["contact_scope_mismatch"],
				});
				continue;
			}
		}
		report.validRows += 1;
		if (args.apply) {
			await upsertSnapshot(supabase, row);
			await maybeQueueCapiEvents(db, supabase, row);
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
