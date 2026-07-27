import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
	join(
		process.cwd(),
		"../../supabase/migrations/20260726000000_twenty_crm_foundation.sql",
	),
	"utf8",
);

describe("Twenty CRM foundation migration source shape", () => {
	it("creates settings and ledger tables", () => {
		expect(migration).toContain(
			"create table if not exists public.twenty_crm_settings",
		);
		expect(migration).toContain(
			"create table if not exists public.twenty_crm_sync_events",
		);
		expect(migration).toContain("begin;");
		expect(migration).toContain("commit;");
		expect(migration).not.toContain("create index concurrently");
	});

	it("stores API keys via Vault secret_kind, not bytea ciphertext columns", () => {
		expect(migration).toContain("'twenty-crm-api-key'");
		expect(migration).toContain("workspace_secret_bindings_secret_kind_check");
		// Reject real column definitions (comments may mention the rejected plan shape).
		expect(migration).not.toMatch(/^\s*api_key_ciphertext\b/m);
		expect(migration).not.toMatch(/^\s*api_key_nonce\b/m);
		expect(migration).not.toContain("bytea not null");
	});

	it("allows nullable conversation/message + source check constraint", () => {
		expect(migration).toContain("conversation_id uuid null");
		expect(migration).toContain("message_id uuid null");
		expect(migration).toContain(
			"check (source in ('whatsapp_message', 'call', 'identity_backfill', 'manual'))",
		);
		expect(migration).toContain("unique (workspace_id, event_id)");
	});

	it("enforces status and action checks for the ledger", () => {
		expect(migration).toContain(
			"check (status in ('pending', 'in_flight', 'completed', 'failed', 'dry_run', 'skipped'))",
		);
		expect(migration).toContain(
			"check (action in ('create', 'update', 'note_only', 'skip_duplicate'))",
		);
		expect(migration).toContain(
			"check (mode in ('disabled', 'dry_run', 'live'))",
		);
	});

	it("adds workspace indexes and RLS matching sibling tables", () => {
		expect(migration).toContain(
			"create index if not exists twenty_crm_sync_events_workspace_status_idx",
		);
		expect(migration).toContain(
			"create index if not exists twenty_crm_sync_events_workspace_contact_idx",
		);
		expect(migration).toContain(
			"alter table public.twenty_crm_settings enable row level security",
		);
		expect(migration).toContain(
			"alter table public.twenty_crm_sync_events enable row level security",
		);
		expect(migration).toContain("app.has_workspace_access(workspace_id)");
		expect(migration).toContain("twenty_crm_settings_workspace_access");
		expect(migration).toContain("twenty_crm_sync_events_workspace_access");
	});
});
