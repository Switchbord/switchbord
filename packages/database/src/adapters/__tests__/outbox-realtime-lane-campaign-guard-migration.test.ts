import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
	join(
		process.cwd(),
		"../../supabase/migrations/20260721000000_outbox_realtime_lane_campaign_guard.sql",
	),
	"utf8",
);
const indexMigration = readFileSync(
	join(
		process.cwd(),
		"../../supabase/migrations/20260721000001_outbox_realtime_lane_index.sql",
	),
	"utf8",
);

describe("outbox realtime lane and campaign activation guard migration", () => {
	it("adds an atomic realtime-only claim function", () => {
		expect(migration).toContain(
			"create or replace function public.claim_next_realtime_outbox_job(",
		);
		expect(migration).toContain(
			"payload->>'topic' in ('messages', 'user_preferences')",
		);
		expect(migration).toContain("payload->>'sendMode' <> 'template'");
		expect(migration).toContain("payload ? 'campaignRecipientId'");
		expect(migration).toContain("payload ? 'batchKey'");
		expect(migration).toContain(
			"lower(coalesce(payload->>'macroTag', '')) = 'campaign'",
		);
		expect(migration).toContain("job_type = 'message.reaction.dispatch'");
		expect(migration).toContain("for update skip locked");
		expect(migration).not.toContain("create index concurrently");
		expect(migration).toContain("commit;");
		expect(migration).toContain(
			"revoke all on function public.claim_next_realtime_outbox_job(uuid) from public",
		);
		expect(migration).toContain(
			"revoke all on function public.claim_next_realtime_outbox_job(uuid) from anon, authenticated",
		);
	});

	it("keeps the realtime partial index in a standalone non-transactional migration", () => {
		expect(indexMigration).toContain(
			"create index concurrently if not exists idx_outbox_jobs_realtime_due",
		);
		expect(indexMigration).toContain(
			"payload->>'topic' in ('messages', 'user_preferences')",
		);
		expect(indexMigration).toContain("payload ? 'batchKey'");
		expect(indexMigration).not.toContain("begin;");
		expect(indexMigration).not.toContain("commit;");
		expect(indexMigration).not.toContain("create or replace function");
	});

	it("quarantines invalid/inactive current campaign rows before normalizing active campaigns", () => {
		expect(migration).toContain(
			"campaign_paused_during_realtime_guard_rollout",
		);
		expect(migration).toContain(
			"campaign_reference_invalid_during_realtime_guard_rollout",
		);
		expect(migration).toContain("c.status not in ('scheduled', 'running')");
		expect(migration).toContain("status = 'cancelled'");
		expect(migration).toContain("greatest(j.priority, 40)");
		expect(migration).toContain("j.status = 'running'");
	});

	it("rejects future priority inversion for campaign-owned templates", () => {
		expect(migration).toContain("outbox_campaign_template_priority_floor");
		expect(migration).toContain("priority >= 40");
		expect(migration).toContain("payload ? 'campaignId'");
		expect(migration).toContain("payload ? 'campaignRecipientId'");
		expect(migration).toContain(
			"lower(coalesce(payload->>'macroTag', '')) = 'campaign'",
		);
		expect(migration).toContain("campaign_dispatch_requires_campaign_id");
		expect(migration).toContain(
			"validate constraint outbox_campaign_template_priority_floor",
		);
	});

	it("guards status, priority, payload, and workspace campaign mutations", () => {
		expect(migration).toContain("guard_campaign_dispatch_activation");
		expect(migration).toContain("campaign_dispatch_requires_active_campaign");
		expect(migration).toContain("c.status in ('scheduled', 'running')");
		expect(migration).toContain(
			"new.status not in ('pending', 'running', 'rate_limited')",
		);
		expect(migration).toContain(
			"before insert or update of job_type, status, priority, payload, workspace_id",
		);
		expect(migration).toContain(
			"new.job_type is not distinct from old.job_type",
		);
		expect(migration).toContain(
			"new.priority is not distinct from old.priority",
		);
		expect(migration).toContain("new.payload is not distinct from old.payload");
		expect(migration).toContain("set search_path = pg_catalog, public");
	});

	it("cancels eligible dispatch rows when a campaign is paused or cancelled", () => {
		expect(migration).toContain("cancel_inactive_campaign_dispatches");
		expect(migration).toContain("after update of status on public.campaigns");
		expect(migration).toContain("new.status not in ('scheduled', 'running')");
		expect(migration).toContain("campaign_became_inactive");
		expect(migration).toContain("old.status = 'running'");
		expect(migration).toContain("new.status := 'cancelled'");
	});
});
