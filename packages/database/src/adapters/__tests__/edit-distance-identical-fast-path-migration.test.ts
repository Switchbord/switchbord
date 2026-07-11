import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const migration = () =>
	readFileSync(
		join(
			process.cwd(),
			"../../supabase/migrations/20260711220000_edit_distance_identical_fast_path.sql",
		),
		"utf8",
	);

describe("responder_text_edit_distance identical-input fast-path fix migration", () => {
	it("adds an O(1) early return for identical (already-truncated) inputs", () => {
		const sql = migration();

		expect(sql).toContain("if s = t then");
		expect(sql).toContain("return 0;");
	});

	it("places the fast path AFTER truncation and the zero-length guards, so it operates on the same s/t the DP loop would have used", () => {
		const sql = migration();
		const truncationIdx = sql.indexOf("s text := left(coalesce(a, ''), 2000);");
		const zeroGuardIdx = sql.indexOf("if m = 0 then");
		const fastPathIdx = sql.indexOf("if s = t then");
		const dpLoopIdx = sql.indexOf("for i in 1..m loop");

		expect(truncationIdx).toBeGreaterThan(-1);
		expect(zeroGuardIdx).toBeGreaterThan(truncationIdx);
		expect(fastPathIdx).toBeGreaterThan(zeroGuardIdx);
		expect(dpLoopIdx).toBeGreaterThan(fastPathIdx);
	});

	it("keeps the 2000-char truncation and the m=0/n=0 guards byte-identical", () => {
		const sql = migration();

		expect(sql).toContain("left(coalesce(a, ''), 2000)");
		expect(sql).toContain("left(coalesce(b, ''), 2000)");
		expect(sql).toContain("if m = 0 then");
		expect(sql).toContain("if n = 0 then");
	});

	it("keeps the DP loop itself untouched for non-identical inputs", () => {
		const sql = migration();

		expect(sql).toContain("for i in 1..m loop");
		expect(sql).toContain("for j in 1..n loop");
		expect(sql).toContain("curr[j] + 1,        -- insertion");
		expect(sql).toContain("prev[j + 1] + 1,    -- deletion");
		expect(sql).toContain("prev[j] + cost      -- substitution");
		expect(sql).toContain("return prev[n + 1];");
	});

	it("keeps grants scoped to service_role only, same signature", () => {
		const sql = migration();

		expect(sql).toContain(
			"grant execute on function public.responder_text_edit_distance(text, text) to service_role;",
		);
		expect(sql).toContain(
			"revoke all on function public.responder_text_edit_distance(text, text) from public;",
		);
	});
});
