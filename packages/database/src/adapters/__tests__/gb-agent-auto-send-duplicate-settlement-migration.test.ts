import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const migration = () =>
	readFileSync(
		join(
			process.cwd(),
			"../../supabase/migrations/20260704000200_gb_agent_auto_send_duplicate_settlement.sql",
		),
		"utf8",
	);

describe("GB-Agent auto-send duplicate settlement migration", () => {
	it("settles duplicate-skipped auto-send drafts instead of leaving them pending", () => {
		const sql = migration();

		expect(sql).toContain("duplicate_outbound_already_sent");
		expect(sql).toContain("duplicateSkippedMessageId");
		expect(sql).toContain("update public.message_drafts");
		expect(sql).toContain("set status = 'accepted'");
		expect(sql).toContain("outbound_message_id = v_duplicate_message_id");
	});

	it("keeps the previous critical accept RPC guards", () => {
		const sql = migration();

		expect(sql).toContain("if p_user_id is not null and not exists");
		expect(sql).toContain("if v_draft.route = 'human_review' then");
		expect(sql).toContain(
			"grant execute on function public.accept_message_draft_for_dispatch",
		);
		expect(sql).toContain("security definer");
	});
});
