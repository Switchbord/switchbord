import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
	join(
		process.cwd(),
		"../../supabase/migrations/20260530000006_template_version_performance_rollups.sql",
	),
	"utf8",
);

describe("template version performance rollups migration integrity", () => {
	it("defines a workspace-scoped RPC grouped by version, channel, campaign, and day", () => {
		expect(migration).toContain(
			"create or replace function public.get_template_version_performance_rollups(",
		);
		expect(migration).toContain("p_workspace_id uuid");
		expect(migration).toContain("p_start_date date default null");
		expect(migration).toContain("p_end_date date default null");
		expect(migration).toMatch(
			/returns table\s*\([\s\S]*workspace_id uuid[\s\S]*template_id uuid[\s\S]*template_version_id uuid[\s\S]*channel_id uuid[\s\S]*campaign_id uuid[\s\S]*rollup_date date/s,
		);
		expect(migration).toMatch(
			/group by\s+base\.workspace_id,\s+base\.template_id,\s+base\.template_version_id,\s+base\.template_name,\s+base\.version_number,\s+base\.channel_id,\s+base\.campaign_id,\s+base\.rollup_date/s,
		);
	});

	it("uses pinned outbound template sends and campaign recipient statuses without name inference", () => {
		expect(migration).toContain("m.direction = 'outbound'");
		expect(migration).toContain("m.send_mode = 'template'");
		expect(migration).toContain("m.template_version_id is not null");
		expect(migration).toContain("tv.id = m.template_version_id");
		expect(migration).toContain("cr.message_id = m.id");
		expect(migration).not.toContain("t.name = m.template_name");
		expect(migration).toContain("count(*)::integer as send_count");
		expect(migration).toContain("status in ('delivered', 'read')");
		expect(migration).toContain("recipient_rollup.responded_at is not null");
		expect(migration).toContain(
			"recipient_rollup.response_inbound_message_id is not null",
		);
		expect(migration).toContain(
			"recipient_rollup.response_button_id is not null",
		);
	});

	it("correlates same-day status and quality events as JSON and documents caveats", () => {
		expect(migration).toContain("status_events jsonb");
		expect(migration).toContain("quality_events jsonb");
		expect(migration).toContain("jsonb_agg(");
		expect(migration).toContain(
			"event_type = 'template.webhook.message_template_status_update'",
		);
		expect(migration).toContain(
			"event.field = 'message_template_status_update'",
		);
		expect(migration).toContain(
			"event_type = 'template.webhook.message_template_quality_update'",
		);
		expect(migration).toContain(
			"event.field = 'message_template_quality_update'",
		);
		expect(migration).not.toContain("event_type = 'status'");
		expect(migration).not.toContain("event_type = 'quality'");
		expect(migration).toContain("Caveats:");
		expect(migration).toContain(
			"replied_count and conversion_proxy_count are campaign-recipient response proxies",
		);
		expect(migration).toContain(
			"Provider delivery/read/failed webhooks can arrive after the send day",
		);
	});

	it("adds supporting indexes without volatile now() predicates", () => {
		expect(migration).toContain(
			"idx_messages_workspace_template_version_created",
		);
		expect(migration).toContain(
			"on public.messages(workspace_id, template_version_id, created_at)",
		);
		expect(migration).toContain(
			"idx_campaign_recipients_workspace_template_version_campaign",
		);
		expect(migration).toContain(
			"on public.campaign_recipients(workspace_id, template_version_id, campaign_id)",
		);
		expect(migration).toContain(
			"idx_campaign_recipients_workspace_message_template_version",
		);
		expect(migration).toContain(
			"on public.campaign_recipients(workspace_id, message_id, template_version_id)",
		);
		expect(migration).toContain(
			"where message_id is not null and template_version_id is not null",
		);
		expect(migration).toContain(
			"idx_template_version_events_workspace_version_type_created",
		);
		expect(migration).toContain(
			"on public.template_version_events(workspace_id, template_version_id, event_type, created_at)",
		);
		expect(migration).not.toMatch(/where[\s\S]*now\(\)/i);
	});
});
