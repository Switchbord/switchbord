import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const migration = () =>
	readFileSync(
		join(
			process.cwd(),
			"../../supabase/migrations/20260708000000_accept_draft_supersede_stale_siblings.sql",
		),
		"utf8",
	);

describe("accept-draft stale-sibling supersession migration", () => {
	it("expires older pending ai_agent sibling drafts inside the accept transaction", () => {
		const sql = migration();

		expect(sql).toContain("superseded_by_accepted_sibling");
		expect(sql).toContain("'supersededBy', p_draft_id::text");
		expect(sql).toContain("and id <> p_draft_id");
		expect(sql).toContain("and source = 'ai_agent'");
		// Only OLDER siblings are expired — newer drafts answering newer
		// inbounds must survive the accept.
		expect(sql).toContain("and proposed_at < v_draft.proposed_at");
	});

	it("backfills historical stale pending siblings", () => {
		const sql = migration();

		expect(sql).toContain("superseded_by_accepted_sibling_backfill");
		expect(sql).toContain("a.status = 'accepted'");
		expect(sql).toContain("a.proposed_at > p.proposed_at");
	});

	it("keeps the previous critical accept RPC guards", () => {
		const sql = migration();

		expect(sql).toContain("if p_user_id is not null and not exists");
		expect(sql).toContain("if v_draft.route = 'human_review' then");
		expect(sql).toContain("duplicate_outbound_already_sent");
		expect(sql).toContain(
			"grant execute on function public.accept_message_draft_for_dispatch",
		);
		expect(sql).toContain("security definer");
	});
});
