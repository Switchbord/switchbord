import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchActiveConversationFlags } from "../inbox-flags";

// BORD-1125: conversation_flag_instances has two FKs to inbox_flag_rules
// (rule_id, and the tenant-scoped (workspace_id, rule_id)). An unhinted
// `inbox_flag_rules!inner(...)` embed is ambiguous, so PostgREST answers
// PGRST201 (HTTP 300) and flag hydration always fails open to "no flags".

const WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";
const CONVERSATION_ID = "00000000-0000-4000-8000-0000000000c1";

const createAdmin = (rows: unknown[]) => {
	const calls: { table?: string; select?: string } = {};
	const builder = {
		select: vi.fn((columns: string) => {
			calls.select = columns;
			return builder;
		}),
		eq: vi.fn(() => builder),
		in: vi.fn(() => builder),
		is: vi.fn(() => builder),
		order: vi.fn(async () => ({ data: rows, error: null })),
	};
	const admin = {
		from: vi.fn((table: string) => {
			calls.table = table;
			return builder;
		}),
	};
	return {
		admin: admin as unknown as Parameters<
			typeof fetchActiveConversationFlags
		>[0],
		calls,
	};
};

describe("fetchActiveConversationFlags", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("names the tenant-scoped FK in the inbox_flag_rules embed", async () => {
		const { admin, calls } = createAdmin([]);

		await fetchActiveConversationFlags(admin, WORKSPACE_ID, [CONVERSATION_ID]);

		expect(calls.table).toBe("conversation_flag_instances");
		expect(calls.select).toContain(
			"inbox_flag_rules!conversation_flag_instances_workspace_rule_fkey!inner(match_text, color, behavior)",
		);
		// Every embed of inbox_flag_rules must carry an FK hint.
		expect(calls.select).not.toMatch(/inbox_flag_rules!inner\(/);
		expect(calls.select).not.toMatch(/inbox_flag_rules\(/);
	});

	it("keeps the inbox_flag_rules response key and maps active flags", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const { admin, calls } = createAdmin([
			{
				id: "flag-instance-1",
				conversation_id: CONVERSATION_ID,
				rule_id: "rule-1",
				activated_at: "2026-11-17T09:00:00.000Z",
				inbox_flag_rules: {
					match_text: "refund",
					color: "red",
					behavior: "send_to_top",
				},
			},
		]);

		const flags = await fetchActiveConversationFlags(admin, WORKSPACE_ID, [
			CONVERSATION_ID,
		]);

		// The alias pins the key the mapper reads.
		expect(calls.select).toMatch(/(^|[\s,])inbox_flag_rules:inbox_flag_rules!/);
		expect(flags.get(CONVERSATION_ID)).toEqual([
			{
				id: "flag-instance-1",
				conversationId: CONVERSATION_ID,
				ruleId: "rule-1",
				matchText: "refund",
				color: "red",
				behavior: "send_to_top",
				activatedAt: "2026-11-17T09:00:00.000Z",
			},
		]);
		expect(warn).not.toHaveBeenCalled();
	});
});
