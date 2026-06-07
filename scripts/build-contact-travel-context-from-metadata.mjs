#!/usr/bin/env node
/**
 * Build a gb_travel_context_v1 JSONL backfill from EXISTING contacts.metadata.
 *
 * GB's prior campaign tooling already wrote real, structured travel signals onto
 * contacts.metadata (client_master_data_id, all_confirms, ltv_net, recent_quotes,
 * historic_pax, destinations, latest_quote_destination/departure,
 * augustCampaignMicroTags, score_reasons, green_garden_list2b_context, ...).
 * This maps those fields into the bounded gb_travel_context_v1 snapshot shape so
 * they can be loaded into contact_travel_context_snapshots via
 * import-contact-travel-context.mjs. No values are fabricated — every field is
 * derived from data already present on the contact. Anything outside the bounded
 * shape is dropped; the downstream importer re-clamps and re-validates.
 *
 * Usage:
 *   node scripts/build-contact-travel-context-from-metadata.mjs \
 *     --workspace <uuid> [--out rows.jsonl] [--source-hash <label>] [--limit N]
 *   # then:
 *   node scripts/import-contact-travel-context.mjs --input rows.jsonl --apply
 *
 * Env: NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY)
 */
import { createWriteStream } from "node:fs";
import process from "node:process";

const UUID_RE =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PAGE = 1000;
const MONTHS = {
	"01": 1,
	"02": 2,
	"03": 3,
	"04": 4,
	"05": 5,
	"06": 6,
	"07": 7,
	"08": 8,
	"09": 9,
	10: 10,
	11: 11,
	12: 12,
};

const parseArgs = (argv) => {
	const args = {
		workspace: null,
		out: "contact-travel-context.jsonl",
		sourceHash: "metadata-backfill",
		limit: null,
	};
	for (let i = 0; i < argv.length; i += 1) {
		const a = argv[i];
		if (a === "--workspace") args.workspace = argv[++i] ?? null;
		else if (a === "--out") args.out = argv[++i] ?? args.out;
		else if (a === "--source-hash")
			args.sourceHash = argv[++i] ?? args.sourceHash;
		else if (a === "--limit")
			args.limit = Number.parseInt(argv[++i] ?? "", 10) || null;
		else throw new Error(`unknown_arg:${a}`);
	}
	if (!args.workspace || !UUID_RE.test(args.workspace)) {
		throw new Error("missing_or_invalid_workspace");
	}
	return args;
};

const num = (v) => {
	if (v === null || v === undefined) return undefined;
	const f = typeof v === "number" ? v : Number(v);
	return Number.isFinite(f) && Math.abs(f) < 1e9 ? f : undefined;
};
const intNum = (v) => {
	const n = num(v);
	return n === undefined ? undefined : Math.trunc(n);
};
const str = (v, max = 120) => {
	if (v === null || v === undefined) return undefined;
	const s = String(v).trim();
	return s ? s.slice(0, max) : undefined;
};
const splitPipe = (v, maxn, maxlen = 120) => {
	if (typeof v !== "string" || !v.trim()) return undefined;
	const out = [];
	for (const part of v.split("|")) {
		const p = part.trim().slice(0, maxlen);
		if (p && !out.includes(p)) out.push(p);
		if (out.length >= maxn) break;
	}
	return out.length ? out : undefined;
};
const compact = (obj) => {
	const e = Object.entries(obj).filter(
		([, val]) =>
			val !== undefined &&
			val !== null &&
			val !== "" &&
			!(Array.isArray(val) && val.length === 0),
	);
	return e.length ? Object.fromEntries(e) : undefined;
};
const asObj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});

export const buildContext = (m) => {
	const typicalPax = intNum(m.historic_pax);
	const firstName = str(m.first_name ?? m.firstName, 60);
	const party = compact({
		typicalPaxCount: typicalPax && typicalPax > 0 ? typicalPax : undefined,
		familyMembers: firstName
			? [compact({ firstName, role: "unknown" })]
			: undefined,
	});

	const gg = asObj(m.green_garden_list2b_context);
	const confirmed = intNum(m.all_confirms);
	const totalConfirmed = intNum(m.total_confirmed);
	const quoted =
		intNum(m.recent_quotes) ??
		intNum(m.quote_count_2026_italy_jun_sep) ??
		intNum(gg.june_quote_count);

	const lqd = str(m.latest_quote_destination);
	const lqDep = str(m.latest_quote_departure, 40);
	const ggDest = str(gg.primary_dest_quoted);
	const recentQuotes = [];
	if (lqd) {
		recentQuotes.push(
			compact({
				destination: lqd,
				departureDate: lqDep,
				paxCount: typicalPax && typicalPax > 0 ? typicalPax : undefined,
				statusName: "Preventivo",
			}),
		);
	}
	if (ggDest && !recentQuotes.some((q) => q.destination === ggDest)) {
		recentQuotes.push(
			compact({ destination: ggDest, statusName: "Preventivo" }),
		);
	}
	const history = compact({
		reservationsCount:
			confirmed || quoted ? (confirmed ?? 0) + (quoted ?? 0) : undefined,
		confirmedCount: confirmed ?? totalConfirmed,
		quotedCount: quoted,
		recentQuotes: recentQuotes.length ? recentQuotes.slice(0, 5) : undefined,
	});

	const micro = Array.isArray(m.augustCampaignMicroTags)
		? m.augustCampaignMicroTags
		: [];
	const seasonality = micro.some(
		(t) => typeof t === "string" && t.toLowerCase().includes("agosto"),
	)
		? ["agosto"]
		: undefined;
	const preferredMonths =
		lqDep && lqDep.length >= 7 && MONTHS[lqDep.slice(5, 7)]
			? [MONTHS[lqDep.slice(5, 7)]]
			: undefined;
	const quotedDest = [...new Set([lqd, ggDest].filter(Boolean))];
	const preferences = compact({
		historicalDestinations: splitPipe(m.destinations, 12),
		quotedDestinations: quotedDest.length ? quotedDest : undefined,
		seasonality,
		preferredMonths,
	});

	const ltv = num(m.ltv_net);
	const budgetSignals = [];
	if (ltv && confirmed && confirmed > 0 && typicalPax && typicalPax > 0) {
		const perPax = ltv / (confirmed * typicalPax);
		if (perPax >= 50 && perPax <= 100000) {
			const lo = Math.floor((perPax * 0.85) / 50) * 50;
			const hi = Math.floor((perPax * 1.15) / 50) * 50;
			budgetSignals.push(`historical_per_pax_${lo}_${hi}`);
		}
	}
	const commercial = compact({
		ltvNet: ltv && ltv > 0 ? ltv : undefined,
		budgetSignals: budgetSignals.length ? budgetSignals : undefined,
	});

	const highlights = [];
	const sr = str(m.score_reasons, 240);
	if (sr) highlights.push(sr);
	if (seasonality) highlights.push("Interesse agosto (campagna)");

	const context = compact({
		version: "gb_travel_context_v1",
		party,
		preferences,
		history,
		commercial,
		operatorHighlights: highlights.length ? highlights.slice(0, 5) : undefined,
	});
	if (
		!context ||
		Object.keys(context).filter((k) => k !== "version").length === 0
	) {
		return null;
	}
	context.version = "gb_travel_context_v1";
	return context;
};

const main = async () => {
	const args = parseArgs(process.argv.slice(2));
	const { createAdminClient } = await import("@repo/database");
	const admin = createAdminClient();
	const out = createWriteStream(args.out, { flags: "w" });

	let from = 0;
	let read = 0;
	let written = 0;
	for (;;) {
		const { data, error } = await admin
			.from("contacts")
			.select("id, metadata")
			.eq("workspace_id", args.workspace)
			.order("id", { ascending: true })
			.range(from, from + PAGE - 1);
		if (error) throw new Error(`contacts_read_failed:${error.message}`);
		const rows = data ?? [];
		if (rows.length === 0) break;
		for (const row of rows) {
			read += 1;
			const m =
				row.metadata && typeof row.metadata === "object" ? row.metadata : null;
			if (!m) continue;
			const context = buildContext(m);
			if (!context) continue;
			const mid = str(
				m.client_master_data_id ?? m.clientMasterDataId ?? m.primaryTravioId,
				128,
			);
			const record = compact({
				workspaceId: args.workspace,
				contactId: row.id,
				clientMasterDataId: mid,
				sourceHash: args.sourceHash,
				dataFreshness: new Date().toISOString().slice(0, 10),
				context,
			});
			out.write(`${JSON.stringify(record)}\n`);
			written += 1;
			if (args.limit && written >= args.limit) break;
		}
		if (args.limit && written >= args.limit) break;
		from += PAGE;
	}
	await new Promise((resolve) => out.end(resolve));
	console.log(
		JSON.stringify(
			{
				workspace: args.workspace,
				out: args.out,
				contactsRead: read,
				rowsWritten: written,
			},
			null,
			2,
		),
	);
};

// Only run the CLI when executed directly, not when imported by tests.
if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
	main().catch((error) => {
		console.error(error instanceof Error ? error.message : error);
		process.exit(1);
	});
}
