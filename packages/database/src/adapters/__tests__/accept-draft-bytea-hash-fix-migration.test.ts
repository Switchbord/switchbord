import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const migration = () =>
	readFileSync(
		join(
			process.cwd(),
			"../../supabase/migrations/20260711200000_accept_draft_bytea_hash_fix.sql",
		),
		"utf8",
	);

describe("accept-draft bytea telemetry-hash crash fix migration", () => {
	it("hashes UTF-8 bytes via convert_to instead of casting text to bytea", () => {
		const sql = migration();

		// The bug: `text::bytea` invokes Postgres's escape-format bytea TEXT
		// parser (not a UTF-8 byte encode) and throws 22P02 on any backslash
		// that isn't a valid octal escape — e.g. markdown "4\*" star ratings.
		// Only the two ASSIGNMENT lines matter here — the migration's own
		// explanatory comments legitimately mention the old `::bytea` cast by
		// name when describing the bug, so assert on the executable statement
		// shape, not a blanket substring absence.
		expect(sql).not.toContain("digest(v_draft_content::bytea");
		expect(sql).not.toContain("digest(v_final_content::bytea");

		// The fix: convert_to(..., 'UTF8') always succeeds for any TEXT value.
		expect(sql).toContain(
			"encode(extensions.digest(convert_to(v_draft_content, 'UTF8'), 'sha256'), 'hex')",
		);
		expect(sql).toContain(
			"encode(extensions.digest(convert_to(v_final_content, 'UTF8'), 'sha256'), 'hex')",
		);
	});

	it("keeps every other Slice 4 telemetry computation byte-identical", () => {
		const sql = migration();

		expect(sql).toContain("v_draft_chars := char_length(v_draft_content);");
		expect(sql).toContain("v_accepted_chars := char_length(v_final_content);");
		expect(sql).toContain(
			"v_edited := v_final_content is distinct from v_draft_content;",
		);
		expect(sql).toContain(
			"v_edit_distance := public.responder_text_edit_distance(v_draft_content, v_final_content);",
		);
	});

	it("keeps every previous critical accept RPC guard and behavior", () => {
		const sql = migration();

		// BORD-792 human_review hard-block.
		expect(sql).toContain("if v_draft.route = 'human_review' then");
		expect(sql).toContain("'human_review_not_sendable'");
		// Workspace-membership guard (non-NULL callers only).
		expect(sql).toContain("if p_user_id is not null and not exists");
		// Auto-send duplicate guard.
		expect(sql).toContain("duplicate_outbound_already_sent");
		// Stale-sibling supersession (v0.18.84, most recent prior migration).
		expect(sql).toContain("superseded_by_accepted_sibling");
		expect(sql).toContain("and proposed_at < v_draft.proposed_at");
		// Send-eligibility gates.
		expect(sql).toContain("send_eligibility_failed: opted_out");
		expect(sql).toContain("send_eligibility_failed: service_window_expired");
		// Grants/security unchanged.
		expect(sql).toContain("security definer");
		expect(sql).toContain(
			"grant execute on function public.accept_message_draft_for_dispatch",
		);
		expect(sql).toContain("to service_role;");
	});

	it("does not touch draft_content_sha256/accepted_content_sha256 column wiring", () => {
		const sql = migration();

		expect(sql).toContain("draft_content_sha256 = v_draft_sha");
		expect(sql).toContain("accepted_content_sha256 = v_accepted_sha");
	});
});
