import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
	join(
		process.cwd(),
		"../../supabase/migrations/20260530000005_template_send_version_attribution.sql",
	),
	"utf8",
);

describe("template send version attribution migration integrity", () => {
	it("adds nullable template_version_id attribution columns and indexes", () => {
		expect(migration).toContain(
			"alter table public.messages\n  add column if not exists template_version_id uuid",
		);
		expect(migration).toContain(
			"alter table public.campaign_recipients\n  add column if not exists template_version_id uuid",
		);
		expect(migration).toContain("idx_messages_workspace_template_version_id");
		expect(migration).toContain(
			"idx_campaign_recipients_workspace_template_version_id",
		);
		expect(migration).toContain("on delete set null");
	});

	it("validates template version attribution is scoped to the same workspace", () => {
		expect(migration).toContain(
			"create or replace function app.validate_message_template_version_scope()",
		);
		expect(migration).toMatch(
			/where tv\.id = new\.template_version_id\s+and tv\.workspace_id = new\.workspace_id/s,
		);
		expect(migration).toContain("trg_messages_template_version_scope");
		expect(migration).toContain(
			"trg_campaign_recipients_template_version_scope",
		);
	});
});
