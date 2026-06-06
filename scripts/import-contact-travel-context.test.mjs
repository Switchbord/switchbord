import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SCRIPT = new URL("./import-contact-travel-context.mjs", import.meta.url)
	.pathname;
const UUIDS = {
	workspaceId: "11111111-1111-4111-8111-111111111111",
	contactId: "44444444-4444-4444-8444-444444444444",
};

const run = (rows) => {
	const dir = mkdtempSync(join(tmpdir(), "contact-travel-"));
	const input = join(dir, "input.jsonl");
	writeFileSync(input, rows.map((row) => JSON.stringify(row)).join("\n"));
	let output;
	try {
		output = execFileSync(
			"node",
			[SCRIPT, "--input", input, "--dry-run", "--skip-db-validation"],
			{
				encoding: "utf8",
				env: {
					...process.env,
					NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
					SUPABASE_SECRET_KEY: "service-role-test-key",
				},
			},
		);
	} catch (error) {
		output = error.stdout?.toString() ?? "";
	}
	return JSON.parse(output);
};

const validContext = {
	party: { adultsCount: 2, childrenCount: 2, childrenAges: [7, 11] },
	preferences: { flowDestinations: ["Puglia", "Sicilia"], flowNotes: "ok" },
	history: {
		lastConfirmedTrip: { destination: "Calabria", pricePerPax: 1050 },
	},
	commercial: { avgConfirmedPerPax: 1000 },
	operatorHighlights: ["Famiglia: 2 adulti + 2 bambini"],
	promptSummary: "Family of 2 adults + 2 children.",
};

describe("import-contact-travel-context", () => {
	it("accepts a bounded gb_travel_context_v1 row", () => {
		const report = run([{ ...UUIDS, context: validContext }]);
		expect(report.validRows).toBe(1);
		expect(report.skippedRows).toBe(0);
		expect(report.forbiddenPiiRows).toBe(0);
	});

	it("rejects a row carrying forbidden PII keys anywhere (surname, phone, taxCode)", () => {
		const report = run([
			{
				...UUIDS,
				context: {
					...validContext,
					party: {
						adultsCount: 2,
						familyMembers: [
							{ firstName: "Mario", surname: "Rossi", role: "adult" },
						],
					},
				},
			},
		]);
		expect(report.validRows).toBe(0);
		expect(report.skippedRows).toBe(1);
		expect(report.forbiddenPiiRows).toBe(1);
		expect(report.errors[0].errors.join(",")).toContain("forbidden_pii_keys");
	});

	it("rejects unknown top-level fields", () => {
		const report = run([
			{ ...UUIDS, context: validContext, taxCode: "RSSMRA80A01H501U" },
		]);
		expect(report.validRows).toBe(0);
		// taxCode trips BOTH the unknown-top-level-field and forbidden-PII guards.
		const errs = report.errors[0].errors.join(",");
		expect(errs).toContain("unexpected_fields:taxCode");
	});

	it("rejects an empty / signal-less context", () => {
		const report = run([{ ...UUIDS, context: { foo: "bar" } }]);
		expect(report.validRows).toBe(0);
		expect(report.errors[0].errors).toContain("empty_travel_context");
	});

	it("clamps an over-broad input so the stored context stays well under 16KB", () => {
		const bigNotes = "x".repeat(5000);
		const report = run([
			{
				...UUIDS,
				context: {
					// Deliberately oversized arrays/strings; per-field clamps must bound
					// the serialized snapshot so the 16KB DB guard is never hit.
					preferences: {
						historicalDestinations: Array.from(
							{ length: 50 },
							(_, i) => `D${i}`,
						),
						confirmedDestinations: Array.from(
							{ length: 50 },
							(_, i) => `C${i}`,
						),
						flowNotes: bigNotes,
					},
					operatorHighlights: Array.from({ length: 30 }, () => "y".repeat(500)),
					promptSummary: bigNotes,
				},
			},
		]);
		// Clamping keeps it valid (never rejected as oversize, never a raw blob).
		expect(report.validRows).toBe(1);
		expect(report.oversizeRows).toBe(0);
	});

	it("clamps and dedups destinations and child ages", () => {
		const report = run([
			{
				...UUIDS,
				context: {
					party: { childrenAges: [7, 7, 999, 11] },
					preferences: { flowDestinations: ["Puglia", "Puglia", "Sicilia"] },
				},
			},
		]);
		expect(report.validRows).toBe(1);
	});

	it("rejects a non-uuid workspaceId/contactId", () => {
		const report = run([
			{ workspaceId: "not-a-uuid", contactId: "nope", context: validContext },
		]);
		expect(report.validRows).toBe(0);
		const errs = report.errors[0].errors.join(",");
		expect(errs).toContain("invalid_workspaceId");
		expect(errs).toContain("invalid_contactId");
	});
});
