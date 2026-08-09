import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
	join(
		process.cwd(),
		"../../supabase/migrations/20260809000000_conversation_inbound_blocked_at.sql",
	),
	"utf8",
);

describe("conversation inbound_blocked_at migration source shape", () => {
	it("adds nullable inbound_blocked_at with operator kill-switch comment", () => {
		expect(migration).toContain("begin;");
		expect(migration).toContain("commit;");
		expect(migration).toContain(
			"add column if not exists inbound_blocked_at timestamptz null",
		);
		expect(migration).toContain(
			"comment on column public.conversations.inbound_blocked_at",
		);
		expect(migration.toLowerCase()).toContain("inbound");
		expect(migration.toLowerCase()).toContain("download");
		// Must not touch consent / subscriber status.
		expect(migration.toLowerCase()).not.toContain("subscriber_status");
		expect(migration.toLowerCase()).not.toContain("consent_state");
	});

	it("creates a partial workspace index for blocked conversations", () => {
		expect(migration).toContain("idx_conversations_workspace_inbound_blocked");
		expect(migration).toContain("on public.conversations (workspace_id)");
		expect(migration).toContain("where inbound_blocked_at is not null");
		expect(migration).not.toContain("create index concurrently");
	});
});
