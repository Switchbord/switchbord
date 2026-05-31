import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const constraintMigration = readFileSync(
	join(
		process.cwd(),
		"../../supabase/migrations/20260531010000_responder_run_outcome_constraint.sql",
	),
	"utf8",
);

const telemetryMigration = readFileSync(
	join(
		process.cwd(),
		"../../supabase/migrations/20260531020000_accept_draft_outcome_telemetry.sql",
	),
	"utf8",
);

describe("responder_run_outcome_constraint migration integrity", () => {
	it("adds the three new terminal outcomes to the review_outcome check", () => {
		expect(constraintMigration).toContain("alter table public.responder_runs");
		expect(constraintMigration).toContain(
			"drop constraint if exists responder_runs_review_outcome_check",
		);
		expect(constraintMigration).toContain(
			"add constraint responder_runs_review_outcome_check",
		);
		expect(constraintMigration).toContain("'dismissed'");
		expect(constraintMigration).toContain("'timeout'");
		expect(constraintMigration).toContain("'failed'");
	});

	it("is isolated — it does not redefine the accept RPC or touch other objects", () => {
		expect(constraintMigration).not.toContain(
			"accept_message_draft_for_dispatch",
		);
		expect(constraintMigration).not.toContain("create or replace function");
		expect(constraintMigration).not.toContain("create table");
	});
});

describe("accept_draft_outcome_telemetry migration integrity", () => {
	it("re-creates the 6-arg RPC and drops the legacy 5-arg signature", () => {
		expect(telemetryMigration).toContain(
			"create or replace function public.accept_message_draft_for_dispatch(",
		);
		// 6-arg signature: the new p_final_content defaults to null.
		expect(telemetryMigration).toMatch(
			/p_final_content\s+text\s+default\s+null/,
		);
		// S3: the old 5-arg signature is dropped in the SAME migration.
		expect(telemetryMigration).toContain(
			"drop function if exists public.accept_message_draft_for_dispatch(uuid, uuid, uuid, uuid, text)",
		);
	});

	it("schema-qualifies pgcrypto digest() for both content hashes (B1)", () => {
		const matches = telemetryMigration.match(/extensions\.digest\(/g) ?? [];
		expect(matches.length).toBeGreaterThanOrEqual(2);
		expect(telemetryMigration).toContain(
			"encode(extensions.digest(v_draft_content::bytea, 'sha256'), 'hex')",
		);
		expect(telemetryMigration).toContain(
			"encode(extensions.digest(v_final_content::bytea, 'sha256'), 'hex')",
		);
	});

	it("sends the resolved final content as the outbound message body", () => {
		expect(telemetryMigration).toContain("v_final_content");
		// The message insert uses v_final_content for both column and payload body.
		expect(telemetryMigration).toMatch(/'body',\s*v_final_content/);
	});

	it("clamps the edit_distance_ratio and guards division-by-zero (S5)", () => {
		expect(telemetryMigration).toContain("least(");
		expect(telemetryMigration).toContain("round(");
		expect(telemetryMigration).toContain("nullif(greatest(");
	});

	it("adds time_to_action_ms and records it from responder_runs.started_at (N1)", () => {
		expect(telemetryMigration).toContain(
			"add column if not exists time_to_action_ms",
		);
		expect(telemetryMigration).toContain("started_at into v_started_at");
		expect(telemetryMigration).toContain(
			"time_to_action_ms = v_time_to_action_ms",
		);
	});

	it("runs a telemetry UPDATE touching only telemetry columns last (S1)", () => {
		expect(telemetryMigration).toContain("update public.responder_runs");
		expect(telemetryMigration).toContain(
			"accepted_content_sha256 = v_accepted_sha",
		);
		expect(telemetryMigration).toContain("edit_distance = v_edit_distance");
		expect(telemetryMigration).toContain("review_outcome = v_outcome");
	});

	it("re-enqueues the existing message body (not stale draft content) on already_accepted (S2)", () => {
		expect(telemetryMigration).toContain("v_existing_body");
		expect(telemetryMigration).toMatch(/'body',\s*v_existing_body/);
	});

	it("grants execute on the 6-arg signature to service_role", () => {
		expect(telemetryMigration).toContain(
			"grant execute on function public.accept_message_draft_for_dispatch(uuid, uuid, uuid, uuid, text, text) to service_role",
		);
	});
});
