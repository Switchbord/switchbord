// BORD-353: Async Contacts CSV import processor.
//
// Flow:
//   1. HTTP route uploads the CSV to the object store and inserts a row in
//      public.contact_import_jobs with status='pending'.
//   2. A `contacts.import.process` outbox job is queued with the importId.
//   3. The worker claims that job and calls `processContactImportJob` which:
//        - marks the row processing
//        - downloads the CSV
//        - parses + normalises rows
//        - inserts contacts in chunks, tracking per-row success/failure
//        - writes back total/processed/successful/failed counters + error report
//        - marks the row completed (or failed on catastrophic errors)
//
// Generated Supabase types don't yet know about `contact_import_jobs` — we use
// `(admin as any).from("contact_import_jobs")` until types are regenerated.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";
import { createContactInSupabase, normalizePhoneNumber } from "./contacts";
import { nowIso } from "./shared";

const DEFAULT_BUCKET = "contact-imports";
const FALLBACK_BUCKET = "workspace-attachments";
const CHUNK_SIZE = 100;
const ERROR_REPORT_CAP = 500;

export const CONTACT_IMPORTS_DEFAULT_BUCKET = DEFAULT_BUCKET;
export const CONTACT_IMPORTS_FALLBACK_BUCKET = FALLBACK_BUCKET;

export type ImportErrorEntry = {
	row: number;
	reason: string;
	name?: string;
	phone?: string;
};

type RawRow = Record<string, string>;

type ParsedRow = {
	rowNumber: number; // 1-based, header is row 1; first data row is 2
	name: string;
	phone: string;
	tags?: string[];
	email?: string;
};

const E164_REGEX = /^\+[1-9]\d{1,14}$/;

/**
 * Minimal CSV parser — handles quoted fields, escaped quotes (""), commas
 * inside quotes, and \r\n or \n line endings. We intentionally avoid pulling
 * in a heavy csv-parse dependency; the input is operator-supplied contacts,
 * typically <=50k rows and UTF-8.
 */
export const parseCsv = (text: string): RawRow[] => {
	// Strip BOM
	const cleaned = text.replace(/^\uFEFF/, "");
	const rows: string[][] = [];
	let field = "";
	let row: string[] = [];
	let inQuotes = false;

	for (let i = 0; i < cleaned.length; i++) {
		const ch = cleaned[i];
		if (inQuotes) {
			if (ch === '"') {
				if (cleaned[i + 1] === '"') {
					field += '"';
					i++;
				} else {
					inQuotes = false;
				}
			} else {
				field += ch;
			}
			continue;
		}
		if (ch === '"') {
			inQuotes = true;
			continue;
		}
		if (ch === ",") {
			row.push(field);
			field = "";
			continue;
		}
		if (ch === "\n" || ch === "\r") {
			if (ch === "\r" && cleaned[i + 1] === "\n") i++;
			row.push(field);
			rows.push(row);
			row = [];
			field = "";
			continue;
		}
		field += ch;
	}
	if (field.length > 0 || row.length > 0) {
		row.push(field);
		rows.push(row);
	}

	if (rows.length === 0) return [];

	const headers = rows[0].map((h) =>
		h
			.trim()
			.toLowerCase()
			.replace(/^\ufeff/, ""),
	);
	return rows.slice(1).map((cols) => {
		const record: RawRow = {};
		for (let i = 0; i < headers.length; i++) {
			record[headers[i]] = (cols[i] ?? "").trim();
		}
		return record;
	});
};

const pickField = (row: RawRow, keys: string[]): string => {
	for (const k of keys) {
		const v = row[k];
		if (v != null && v.length > 0) return v;
	}
	return "";
};

export const normaliseRow = (
	raw: RawRow,
	rowNumber: number,
):
	| { ok: true; row: ParsedRow }
	| { ok: false; reason: string; name?: string; phone?: string } => {
	const name = pickField(raw, [
		"name",
		"display_name",
		"displayname",
		"full_name",
	]);
	const phoneRaw = pickField(raw, [
		"phone",
		"phone_e164",
		"phonee164",
		"phone_number",
		"mobile",
	]);
	const tagsRaw = pickField(raw, ["tags", "tag"]);
	const email = pickField(raw, ["email", "email_address"]);

	if (!name) {
		return { ok: false, reason: "missing name", phone: phoneRaw || undefined };
	}
	if (!phoneRaw) {
		return { ok: false, reason: "missing phone", name };
	}

	const phone = normalizePhoneNumber(phoneRaw);
	if (!E164_REGEX.test(phone)) {
		return {
			ok: false,
			reason: `invalid phone format (expected E.164, got "${phoneRaw}")`,
			name,
			phone: phoneRaw,
		};
	}

	const tags = tagsRaw
		? tagsRaw
				.split(";")
				.map((t) => t.trim())
				.filter(Boolean)
		: undefined;

	return {
		ok: true,
		row: {
			rowNumber,
			name,
			phone,
			tags: tags && tags.length > 0 ? tags : undefined,
			email: email || undefined,
		},
	};
};

type JobRow = {
	id: string;
	workspace_id: string;
	file_bucket: string;
	file_key: string;
	status: string;
};

export const processContactImportJob = async (
	admin: SupabaseClient<Database>,
	input: { importId: string },
): Promise<{
	processed: number;
	successful: number;
	failed: number;
	status: string;
}> => {
	const { importId } = input;

	// biome-ignore lint/suspicious/noExplicitAny: contact_import_jobs pending generated-types refresh
	const loadResult = await (admin as any)
		.from("contact_import_jobs")
		.select("id, workspace_id, file_bucket, file_key, status")
		.eq("id", importId)
		.maybeSingle();

	if (loadResult.error) {
		throw new Error(
			`processContactImportJob: load row ${importId}: ${loadResult.error.message}`,
		);
	}

	const job = loadResult.data as JobRow | null;
	if (!job) {
		throw new Error(`processContactImportJob: import ${importId} not found`);
	}

	// Idempotent: already finished or in-flight.
	if (job.status !== "pending") {
		return {
			processed: 0,
			successful: 0,
			failed: 0,
			status: job.status,
		};
	}

	// Mark processing
	// biome-ignore lint/suspicious/noExplicitAny: contact_import_jobs pending generated-types refresh
	await (admin as any)
		.from("contact_import_jobs")
		.update({
			status: "processing",
			started_at: nowIso(),
			updated_at: nowIso(),
		})
		.eq("id", importId);

	try {
		const { downloadFile } = await import("@repo/storage");
		const buffer = await downloadFile(job.file_bucket, job.file_key);
		const text = buffer.toString("utf8");
		const rawRows = parseCsv(text);
		const totalRows = rawRows.length;

		// biome-ignore lint/suspicious/noExplicitAny: contact_import_jobs pending generated-types refresh
		await (admin as any)
			.from("contact_import_jobs")
			.update({ total_rows: totalRows, updated_at: nowIso() })
			.eq("id", importId);

		let processed = 0;
		let successful = 0;
		let failed = 0;
		const errorReport: ImportErrorEntry[] = [];

		const appendError = (entry: ImportErrorEntry) => {
			if (errorReport.length < ERROR_REPORT_CAP) errorReport.push(entry);
		};

		for (let i = 0; i < rawRows.length; i += CHUNK_SIZE) {
			const chunk = rawRows.slice(i, i + CHUNK_SIZE);
			for (let j = 0; j < chunk.length; j++) {
				const rowNumber = i + j + 2; // +2: skip header, rows are 1-based
				const normalised = normaliseRow(chunk[j], rowNumber);
				processed++;

				if (!normalised.ok) {
					failed++;
					appendError({
						row: rowNumber,
						reason: normalised.reason,
						name: normalised.name,
						phone: normalised.phone,
					});
					continue;
				}

				const row = normalised.row;
				try {
					await createContactInSupabase(admin, job.workspace_id, {
						displayName: row.name,
						phoneE164: row.phone,
						tags: row.tags,
					});
					successful++;
				} catch (err) {
					const reason = err instanceof Error ? err.message : String(err);
					// Treat duplicates as failed (already exists) but with a clearer reason.
					// This keeps the import idempotent-ish: re-running on the same file
					// won't crash, it'll just report duplicates.
					if (reason === "contact_phone_duplicate") {
						failed++;
						appendError({
							row: rowNumber,
							reason: "duplicate phone number (contact already exists)",
							name: row.name,
							phone: row.phone,
						});
					} else {
						failed++;
						appendError({
							row: rowNumber,
							reason,
							name: row.name,
							phone: row.phone,
						});
					}
				}
			}

			// Progress update after each chunk.
			// biome-ignore lint/suspicious/noExplicitAny: contact_import_jobs pending generated-types refresh
			await (admin as any)
				.from("contact_import_jobs")
				.update({
					processed_rows: processed,
					successful_rows: successful,
					failed_rows: failed,
					error_report: errorReport,
					updated_at: nowIso(),
				})
				.eq("id", importId);
		}

		// Final completion update.
		// biome-ignore lint/suspicious/noExplicitAny: contact_import_jobs pending generated-types refresh
		await (admin as any)
			.from("contact_import_jobs")
			.update({
				status: "completed",
				processed_rows: processed,
				successful_rows: successful,
				failed_rows: failed,
				error_report: errorReport,
				completed_at: nowIso(),
				updated_at: nowIso(),
			})
			.eq("id", importId);

		return {
			processed,
			successful,
			failed,
			status: "completed",
		};
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		// biome-ignore lint/suspicious/noExplicitAny: contact_import_jobs pending generated-types refresh
		await (admin as any)
			.from("contact_import_jobs")
			.update({
				status: "failed",
				last_error: message,
				completed_at: nowIso(),
				updated_at: nowIso(),
			})
			.eq("id", importId);
		throw error;
	}
};
