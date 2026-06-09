#!/usr/bin/env node
/**
 * Build gb_travel_context_v1 snapshots from UDB/Travio reservation history.
 *
 * Input contacts are read from Switchbord Supabase by workspace. Each contact
 * must have contacts.metadata.sourceClientMasterDataId. UDB is read via
 * DATABASE_URL. Output JSONL is compatible with import-contact-travel-context.mjs.
 *
 * Safety posture: derive bounded structured context only. Do not emit family
 * names/surnames, documents, tax codes, addresses, raw phone/email, or raw UDB
 * payloads into the prompt context. Bounded reservation IDs may be included in
 * server-only snapshots for CAPI event idempotency; connector prompt payloads
 * strip them. Rooming notes are reduced to an allowlisted dietary/mobility/
 * room-preference summary.
 */
import { execFileSync } from "node:child_process";
import { createWriteStream } from "node:fs";
import process from "node:process";

const UUID_RE =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MASTER_ID_RE = /^[0-9]{1,32}$/;
const PAGE = 1000;

const parseArgs = (argv) => {
	const args = {
		workspace: null,
		out: "contact-travel-context-udb.jsonl",
		sourceHash: "udb-reservation-history",
		limit: null,
		masterDataId: null,
		contactId: null,
	};
	for (let i = 0; i < argv.length; i += 1) {
		const a = argv[i];
		if (a === "--workspace") args.workspace = argv[++i] ?? null;
		else if (a === "--out") args.out = argv[++i] ?? args.out;
		else if (a === "--source-hash")
			args.sourceHash = argv[++i] ?? args.sourceHash;
		else if (a === "--limit")
			args.limit = Number.parseInt(argv[++i] ?? "", 10) || null;
		else if (a === "--master-data-id") args.masterDataId = argv[++i] ?? null;
		else if (a === "--contact-id") args.contactId = argv[++i] ?? null;
		else throw new Error(`unknown_arg:${a}`);
	}
	if (!args.workspace || !UUID_RE.test(args.workspace))
		throw new Error("missing_or_invalid_workspace");
	if (args.contactId && !UUID_RE.test(args.contactId))
		throw new Error("invalid_contact_id");
	if (args.masterDataId && !MASTER_ID_RE.test(args.masterDataId))
		throw new Error("invalid_master_data_id");
	return args;
};

const compact = (obj) => {
	const entries = Object.entries(obj).filter(
		([, value]) =>
			value !== undefined &&
			value !== null &&
			value !== "" &&
			!(Array.isArray(value) && value.length === 0),
	);
	return entries.length ? Object.fromEntries(entries) : undefined;
};

const unique = (values, max) => {
	const out = [];
	for (const value of values) {
		if (value === undefined || value === null) continue;
		const str = String(value).trim();
		if (!str || out.includes(str)) continue;
		out.push(str.slice(0, 120));
		if (out.length >= max) break;
	}
	return out;
};

const uniqueNumbers = (values, max) => {
	const out = [];
	for (const value of values) {
		const number = Number(value);
		if (!Number.isInteger(number) || out.includes(number)) continue;
		out.push(number);
		if (out.length >= max) break;
	}
	return out;
};

const isoDate = (value) => {
	if (!value) return undefined;
	const date = value instanceof Date ? value : new Date(value);
	if (!Number.isFinite(date.getTime())) return undefined;
	return date.toISOString().slice(0, 10);
};

const ageAt = (birthDate, referenceDate) => {
	const b = birthDate ? new Date(birthDate) : null;
	const r = referenceDate ? new Date(referenceDate) : null;
	if (
		!b ||
		!r ||
		!Number.isFinite(b.getTime()) ||
		!Number.isFinite(r.getTime())
	)
		return undefined;
	let age = r.getUTCFullYear() - b.getUTCFullYear();
	const monthDelta = r.getUTCMonth() - b.getUTCMonth();
	if (monthDelta < 0 || (monthDelta === 0 && r.getUTCDate() < b.getUTCDate()))
		age -= 1;
	return age >= 0 && age <= 120 ? age : undefined;
};

const normalizeText = (value) =>
	String(value ?? "")
		.normalize("NFKC")
		.replace(/[\u00a0\t\r\n]+/g, " ")
		.replace(/\s{2,}/g, " ")
		.trim()
		.toLowerCase();

export const roomingHighlightsFromPax = (paxRows) => {
	let lactose = false;
	let gluten = false;
	let food = false;
	let firstFloor = false;
	let centralBody = false;
	let roomPreference = false;
	for (const row of paxRows) {
		const text = normalizeText(
			[
				row.notes,
				row.note_rooming,
				row.noteRooming,
				row.source_payload?.note_rooming,
				row.source_payload?.note,
			]
				.filter(Boolean)
				.join(" "),
		);
		if (!text) continue;
		if (/lattos|lactose/.test(text)) lactose = true;
		if (/glutin|celiac/.test(text)) gluten = true;
		if (/intoller|allerg|aliment/.test(text)) food = true;
		if (/1\s*[°º]?\s*piano|primo piano/.test(text)) firstFloor = true;
		if (/corpo centrale|centrale/.test(text)) centralBody = true;
		if (/camera|room|piano|vicino/.test(text)) roomPreference = true;
	}
	const out = [];
	if (lactose) out.push("Esigenza alimentare: intolleranza al lattosio");
	else if (gluten)
		out.push("Esigenza alimentare: attenzione al glutine/celiachia");
	else if (food) out.push("Esigenza alimentare segnalata in storico");
	const roomBits = [];
	if (firstFloor) roomBits.push("primo piano");
	if (centralBody) roomBits.push("vicino al corpo centrale");
	if (roomBits.length) out.push(`Preferenza camera: ${roomBits.join(", ")}`);
	else if (roomPreference) out.push("Preferenza camera segnalata in storico");
	return out;
};

export const derivePartyFromPax = (paxRows, referenceDate) => {
	let adultsCount = 0;
	let childrenCount = 0;
	const childrenAges = [];
	for (const row of paxRows) {
		const payload = row.source_payload ?? {};
		const cat = String(row.cat ?? payload.cat ?? "").toUpperCase();
		const birthDate = row.birth_date ?? payload.data_nascita;
		const rawAge = row.age ?? payload.age;
		const explicitAge =
			rawAge !== null &&
			rawAge !== undefined &&
			rawAge !== "" &&
			Number.isFinite(Number(rawAge))
				? Math.trunc(Number(rawAge))
				: undefined;
		const derivedAge = explicitAge ?? ageAt(birthDate, referenceDate);
		if (cat.startsWith("CH") || (derivedAge !== undefined && derivedAge < 18)) {
			childrenCount += 1;
			if (
				derivedAge !== undefined &&
				derivedAge >= 0 &&
				derivedAge <= 17 &&
				!childrenAges.includes(derivedAge)
			) {
				childrenAges.push(derivedAge);
			}
		} else if (
			cat.startsWith("AD") ||
			(derivedAge !== undefined && derivedAge >= 18) ||
			cat
		) {
			adultsCount += 1;
		}
	}
	childrenAges.sort((a, b) => a - b);
	const total = adultsCount + childrenCount;
	return compact({
		typicalPaxCount: total || undefined,
		adultsCount: adultsCount || undefined,
		childrenCount: childrenCount || undefined,
		childrenAges: childrenAges.length ? childrenAges : undefined,
		confidence: total ? "high" : undefined,
	});
};

export const buildContextFromUdbRows = ({ reservations, paxRows }) => {
	const statusRank = (status) =>
		Number(status) === 3 ? 0 : Number(status) === 4 ? 1 : 2;
	const usableReservations = reservations
		.filter((r) => [3, 4, 0].includes(Number(r.status)))
		.sort((a, b) => {
			const dateCompare = String(b.departure_date ?? "").localeCompare(
				String(a.departure_date ?? ""),
			);
			return dateCompare || statusRank(a.status) - statusRank(b.status);
		});
	const confirmed = usableReservations.filter((r) =>
		[3, 4].includes(Number(r.status)),
	);
	const quoted = usableReservations.filter((r) => Number(r.status) === 0);
	const lastConfirmed = confirmed[0];
	const referenceDate =
		lastConfirmed?.departure_date ?? usableReservations[0]?.departure_date;
	const paxForReference = lastConfirmed
		? paxRows.filter(
				(p) =>
					String(p.reservation_travio_id) === String(lastConfirmed.travio_id),
			)
		: paxRows;
	const party = derivePartyFromPax(paxForReference, referenceDate);
	const highlights = roomingHighlightsFromPax(paxForReference);
	const preferredMonths = uniqueNumbers(
		usableReservations
			.map((r) => isoDate(r.departure_date)?.slice(5, 7))
			.map((m) => (m ? Number(m) : undefined)),
		12,
	);
	const preferences = compact({
		confirmedDestinations: unique(
			confirmed.map((r) => r.destination),
			12,
		),
		quotedDestinations: unique(
			quoted.map((r) => r.destination),
			12,
		),
		historicalDestinations: unique(
			usableReservations.map((r) => r.destination),
			12,
		),
		preferredMonths: preferredMonths.length ? preferredMonths : undefined,
		seasonality: preferredMonths.includes(8) ? ["agosto"] : undefined,
	});
	const recentQuotes = quoted
		.slice(0, 5)
		.map((r) =>
			compact({
				reservationId:
					r.travio_id !== undefined && r.travio_id !== null
						? String(r.travio_id).slice(0, 64)
						: undefined,
				destination: r.destination
					? String(r.destination).slice(0, 120)
					: undefined,
				departureDate: isoDate(r.departure_date),
				returnDate: isoDate(r.return_date),
				paxCount: Number.isFinite(Number(r.pax_count))
					? Math.trunc(Number(r.pax_count))
					: undefined,
				status: 0,
				statusName: "Preventivo",
			}),
		)
		.filter(Boolean);
	const lastConfirmedTrip = lastConfirmed
		? compact({
				reservationId:
					lastConfirmed.travio_id !== undefined &&
					lastConfirmed.travio_id !== null
						? String(lastConfirmed.travio_id).slice(0, 64)
						: undefined,
				destination: lastConfirmed.destination
					? String(lastConfirmed.destination).slice(0, 120)
					: undefined,
				departureDate: isoDate(lastConfirmed.departure_date),
				returnDate: isoDate(lastConfirmed.return_date),
				paxCount: Number.isFinite(Number(lastConfirmed.pax_count))
					? Math.trunc(Number(lastConfirmed.pax_count))
					: undefined,
				status: Number(lastConfirmed.status) === 3 ? 3 : 4,
				statusName:
					Number(lastConfirmed.status) === 3 ? "Confirmed" : "Completed",
			})
		: undefined;
	const history = compact({
		reservationsCount: usableReservations.length || undefined,
		confirmedCount: confirmed.length || undefined,
		quotedCount: quoted.length || undefined,
		lastConfirmedTrip,
		recentQuotes: recentQuotes.length ? recentQuotes : undefined,
	});
	const context = compact({
		version: "gb_travel_context_v1",
		party,
		preferences,
		history,
		operatorHighlights: highlights.length ? highlights.slice(0, 5) : undefined,
	});
	if (
		!context ||
		Object.keys(context).filter((k) => k !== "version").length === 0
	)
		return null;
	context.version = "gb_travel_context_v1";
	return context;
};

const supabaseHeaders = () => {
	const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
	const key =
		process.env.SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY;
	if (!url || !key) throw new Error("missing_supabase_env");
	return {
		url: url.replace(/\/$/, ""),
		headers: {
			apikey: key,
			Authorization: `Bearer ${key}`,
			"Content-Type": "application/json",
		},
	};
};

const fetchContacts = async (workspaceId, args) => {
	const { url, headers } = supabaseHeaders();
	let from = 0;
	const contacts = [];
	for (;;) {
		const params = new URLSearchParams({
			select: "id,metadata",
			workspace_id: `eq.${workspaceId}`,
			order: "id.asc",
		});
		if (args.contactId) params.set("id", `eq.${args.contactId}`);
		const response = await fetch(
			`${url}/rest/v1/contacts?${params.toString()}`,
			{
				headers: {
					...headers,
					Range: `${from}-${from + PAGE - 1}`,
				},
			},
		);
		if (!response.ok) {
			throw new Error(
				`contacts_read_failed:${response.status}:${(await response.text()).slice(0, 300)}`,
			);
		}
		const rows = await response.json();
		contacts.push(...rows);
		if (args.contactId || rows.length < PAGE) break;
		from += PAGE;
	}
	return contacts;
};

const psqlEnvFromDatabaseUrl = () => {
	const raw = process.env.DATABASE_URL;
	if (!raw) throw new Error("missing_DATABASE_URL");
	const url = new URL(raw);
	const env = { ...process.env };
	// Keep the connection string out of argv/process titles. libpq reads PG*
	// variables, so psql never needs the URL as a command-line argument.
	delete env.DATABASE_URL;
	env.PGHOST = url.hostname;
	env.PGPORT = url.port || "5432";
	env.PGDATABASE = decodeURIComponent(url.pathname.replace(/^\//, ""));
	env.PGUSER = decodeURIComponent(url.username);
	env["PG" + "PASSWORD"] = decodeURIComponent(url.password);
	env.PGSSLMODE = url.searchParams.get("sslmode") || "require";
	const channelBinding = url.searchParams.get("channel_binding");
	if (channelBinding) env.PGCHANNELBINDING = channelBinding;
	return env;
};

const metadataMasterDataId = (metadata) =>
	metadata.sourceClientMasterDataId ??
	metadata.client_master_data_id ??
	metadata.clientMasterDataId ??
	metadata.primaryTravioId;

export const resolveMasterDataId = (metadata, args) => {
	const fromMetadata = metadataMasterDataId(metadata);
	if (args.masterDataId) {
		if (!args.contactId) {
			throw new Error("master_data_id_override_requires_contact_id");
		}
		if (String(fromMetadata ?? "") !== String(args.masterDataId)) {
			throw new Error("master_data_id_override_mismatch");
		}
		return args.masterDataId;
	}
	return fromMetadata;
};

const queryUdb = (masterDataId) => {
	const id = Number(masterDataId);
	if (!Number.isSafeInteger(id) || id <= 0)
		return { reservations: [], paxRows: [] };
	const sql = `
with r as (
  select travio_id, status, status_name, departure_date, return_date, destination, pax_count
  from reservations
  where client_master_data_id = ${id}
    and status in (0,3,4)
  order by departure_date desc nulls last
  limit 12
), p as (
  select
    reservation_travio_id,
    source_payload::jsonb ->> 'cat' as cat,
    age,
    birth_date,
    notes,
    source_payload
  from reservation_pax
  where reservation_travio_id in (select travio_id from r)
)
select jsonb_build_object(
  'reservations', coalesce((select jsonb_agg(to_jsonb(r)) from r), '[]'::jsonb),
  'paxRows', coalesce((select jsonb_agg(to_jsonb(p)) from p), '[]'::jsonb)
)::text;
`;
	const stdout = execFileSync(
		"psql",
		["-At", "-v", "ON_ERROR_STOP=1", "-c", sql],
		{
			encoding: "utf8",
			env: psqlEnvFromDatabaseUrl(),
			maxBuffer: 10 * 1024 * 1024,
		},
	);
	return JSON.parse(stdout.trim() || '{"reservations":[],"paxRows":[]}');
};

const main = async () => {
	const args = parseArgs(process.argv.slice(2));
	if (!process.env.DATABASE_URL) throw new Error("missing_DATABASE_URL");
	const out = createWriteStream(args.out, { flags: "w" });
	let read = 0;
	let written = 0;
	try {
		const contacts = await fetchContacts(args.workspace, args);
		for (const row of contacts) {
			read += 1;
			const metadata =
				row.metadata && typeof row.metadata === "object" ? row.metadata : {};
			const masterDataId = resolveMasterDataId(metadata, args);
			if (!MASTER_ID_RE.test(String(masterDataId ?? ""))) continue;
			const { reservations, paxRows } = queryUdb(masterDataId);
			if (!Array.isArray(reservations) || reservations.length === 0) continue;
			const context = buildContextFromUdbRows({
				reservations,
				paxRows: Array.isArray(paxRows) ? paxRows : [],
			});
			if (!context) continue;
			out.write(
				`${JSON.stringify({
					workspaceId: args.workspace,
					contactId: row.id,
					clientMasterDataId: String(masterDataId),
					sourceHash: args.sourceHash,
					dataFreshness: new Date().toISOString().slice(0, 10),
					context,
				})}\n`,
			);
			written += 1;
			if (args.limit && written >= args.limit) break;
		}
	} finally {
		await new Promise((resolve) => out.end(resolve));
	}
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

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
	main().catch((error) => {
		console.error(error instanceof Error ? error.message : error);
		process.exit(1);
	});
}
