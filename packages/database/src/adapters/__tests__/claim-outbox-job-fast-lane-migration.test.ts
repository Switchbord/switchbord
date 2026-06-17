import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
	join(
		process.cwd(),
		"../../supabase/migrations/20260617090000_claim_outbox_job_fast_lane.sql",
	),
	"utf8",
);

describe("claim_next_outbox_job fast-lane migration integrity", () => {
	it("adds the optional p_exclude_job_types argument with a NULL default", () => {
		expect(migration).toContain(
			"create or replace function public.claim_next_outbox_job(",
		);
		expect(migration).toContain("p_workspace_id uuid default null");
		expect(migration).toContain("p_exclude_job_types text[] default null");
	});

	it("excludes the listed job types while preserving (priority, scheduled_at) ordering", () => {
		// The exclusion is additive in the WHERE clause; ordering is unchanged.
		expect(migration).toContain("job_type <> all(p_exclude_job_types)");
		expect(migration).toContain("order by priority asc, scheduled_at asc");
		// NULL / empty array must behave exactly like the prior "claim anything".
		expect(migration).toContain("p_exclude_job_types is null");
		expect(migration).toContain("array_length(p_exclude_job_types, 1) is null");
	});

	it("keeps the atomic SKIP LOCKED claim semantics", () => {
		expect(migration).toContain("for update skip locked");
		expect(migration).toContain("status       = 'running'");
	});

	it("drops the stale single-arg overload and re-grants execute", () => {
		// Avoid PGRST203 named-arg ambiguity between a 1-arg and 2-arg signature.
		expect(migration).toContain(
			"drop function public.claim_next_outbox_job(uuid);",
		);
		expect(migration).toContain(
			"grant execute on function public.claim_next_outbox_job(uuid, text[]) to service_role;",
		);
	});
});
