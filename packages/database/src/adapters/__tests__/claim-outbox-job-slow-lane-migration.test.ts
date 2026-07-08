import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
	join(
		process.cwd(),
		"../../supabase/migrations/20260708170000_claim_outbox_job_slow_lane.sql",
	),
	"utf8",
);

describe("claim_next_outbox_job slow-lane migration integrity", () => {
	it("adds the optional p_include_job_types argument with a NULL default, keeping prior args", () => {
		expect(migration).toContain(
			"create or replace function public.claim_next_outbox_job(",
		);
		expect(migration).toContain("p_workspace_id uuid default null");
		expect(migration).toContain("p_exclude_job_types text[] default null");
		expect(migration).toContain("p_include_job_types text[] default null");
	});

	it("include filter wins over exclude and preserves (priority, scheduled_at) ordering", () => {
		expect(migration).toContain("job_type = any(p_include_job_types)");
		expect(migration).toContain("job_type <> all(p_exclude_job_types)");
		expect(migration).toContain("order by priority asc, scheduled_at asc");
		// NULL / empty array must behave exactly like the prior behaviour.
		expect(migration).toContain("when p_include_job_types is not null");
		expect(migration).toContain(
			"array_length(p_include_job_types, 1) is not null",
		);
		expect(migration).toContain("else true");
	});

	it("keeps the atomic SKIP LOCKED claim semantics", () => {
		expect(migration).toContain("for update skip locked");
		expect(migration).toContain("status       = 'running'");
	});

	it("drops stale narrower overloads and grants execute on the 3-arg signature", () => {
		// Avoid PGRST203 named-arg ambiguity between distinct signatures.
		expect(migration).toContain(
			"drop function public.claim_next_outbox_job(uuid);",
		);
		expect(migration).toContain(
			"drop function public.claim_next_outbox_job(uuid, text[]);",
		);
		expect(migration).toContain(
			"grant execute on function public.claim_next_outbox_job(uuid, text[], text[]) to service_role;",
		);
	});
});
