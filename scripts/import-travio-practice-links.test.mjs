import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SCRIPT = new URL("./import-travio-practice-links.mjs", import.meta.url)
	.pathname;
const UUIDS = {
	workspaceId: "11111111-1111-4111-8111-111111111111",
	campaignId: "22222222-2222-4222-8222-222222222222",
	campaignRecipientId: "33333333-3333-4333-8333-333333333333",
	contactId: "44444444-4444-4444-8444-444444444444",
};

const run = (rows) => {
	const dir = mkdtempSync(join(tmpdir(), "travio-links-"));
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

describe("import-travio-practice-links", () => {
	it("rejects rows containing rich Travio/customer payload fields", () => {
		const report = run([
			{
				...UUIDS,
				travioPraticaIds: ["1066600"],
				family: { childrenAges: [7] },
				grossPriceCents: 428000,
			},
		]);

		expect(report.validRows).toBe(0);
		expect(report.skippedRows).toBe(1);
		expect(report.errors[0].errors).toContain(
			"unexpected_fields:family,grossPriceCents",
		);
	});

	it("normalizes practice ids in dry run before recipient ownership checks", () => {
		const report = run([
			{
				...UUIDS,
				travioPraticaIds: ["1066600", "1066600", "abc", "1066500"],
			},
		]);

		expect(report.invalidPracticeIdsStripped).toBe(1);
		expect(report.validRows).toBe(1);
		expect(report.skippedRows).toBe(0);
	});
});
