import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
	join(
		process.cwd(),
		"../../supabase/migrations/20260710000000_inbox_flags.sql",
	),
	"utf8",
);

describe("inbox flags migration integrity", () => {
	it("creates workspace-scoped rules and active instances with fixed safe behavior", () => {
		expect(migration).toContain(
			"CREATE TABLE IF NOT EXISTS public.inbox_flag_rules",
		);
		expect(migration).toContain("behavior = 'send_to_top'");
		expect(migration).toContain(
			"color IN ('amber', 'rose', 'violet', 'sky', 'emerald')",
		);
		expect(migration).toContain(
			"CREATE TABLE IF NOT EXISTS public.conversation_flag_instances",
		);
		expect(migration).toContain(
			"conversation_flag_instances_one_active_rule_idx",
		);
		expect(migration).toContain("WHERE deactivated_at IS NULL");
	});

	it("enforces same-workspace relationships and indexes the bounded active overlay", () => {
		expect(migration).toContain("inbox_flag_rules_workspace_id_id_unique");
		expect(migration).toContain("messages_workspace_id_id_unique");
		expect(migration).toContain(
			"conversation_flag_instances_workspace_conversation_fkey",
		);
		expect(migration).toContain(
			"REFERENCES public.conversations(workspace_id, id)",
		);
		expect(migration).toContain(
			"conversation_flag_instances_workspace_rule_fkey",
		);
		expect(migration).toContain(
			"REFERENCES public.inbox_flag_rules(workspace_id, id)",
		);
		expect(migration).toContain(
			"conversation_flag_instances_workspace_activated_message_fkey",
		);
		expect(migration).toContain("REFERENCES public.messages(workspace_id, id)");
		expect(migration).toContain(
			"conversation_flag_instances_active_overlay_idx",
		);
		expect(migration).toContain(
			"(workspace_id, activated_at DESC, conversation_id)",
		);
	});

	it("activates only matching inbound messages, preserves active flags, and permits reactivation after explicit Unflag", () => {
		expect(migration).toContain("NEW.direction <> 'inbound'");
		expect(migration).toContain(
			"position(lower(rule.match_text) IN lower(NEW.body)) > 0",
		);
		expect(migration).toContain(
			"ON CONFLICT (conversation_id, rule_id) WHERE deactivated_at IS NULL DO NOTHING",
		);
		expect(migration).toContain("AFTER INSERT ON public.messages");
		expect(migration).toContain(
			"FOR EACH ROW EXECUTE FUNCTION public.activate_inbox_flags_for_inbound_message()",
		);
	});
});
