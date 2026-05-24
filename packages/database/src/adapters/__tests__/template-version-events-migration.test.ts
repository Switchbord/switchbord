import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
	join(
		process.cwd(),
		"../../supabase/migrations/20260530000004_template_version_events.sql",
	),
	"utf8",
);

describe("template_version_events migration integrity", () => {
	it("validates related template_versions and webhook_events are workspace scoped", () => {
		expect(migration).toContain(
			"create or replace function app.validate_template_version_event_scope()",
		);
		expect(migration).toMatch(
			/where tv\.id = new\.template_version_id\s+and tv\.workspace_id = new\.workspace_id\s+and tv\.template_id = new\.template_id/s,
		);
		expect(migration).toMatch(
			/where we\.id = new\.webhook_event_id\s+and we\.workspace_id = new\.workspace_id/s,
		);
		expect(migration).toContain("trg_template_version_events_scope");
	});

	it("defines a single transactional RPC that updates templates and appends the event", () => {
		expect(migration).toContain(
			"create or replace function public.apply_template_update_event(",
		);
		expect(migration).toContain("for update");
		expect(migration).toContain("update public.templates");
		expect(migration).toContain("insert into public.template_version_events");
		expect(migration).toContain(
			"on conflict (workspace_id, event_key) do nothing",
		);
	});
});
