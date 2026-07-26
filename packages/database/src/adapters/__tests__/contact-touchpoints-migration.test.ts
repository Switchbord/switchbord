import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
	join(
		process.cwd(),
		"../../supabase/migrations/20260722000000_contact_touchpoints.sql",
	),
	"utf8",
);

describe("contact_touchpoints migration source shape", () => {
	it("creates the append-only contact_touchpoints table with required columns and checks", () => {
		expect(migration).toContain(
			"create table if not exists public.contact_touchpoints",
		);
		expect(migration).toContain("workspace_id uuid not null");
		expect(migration).toContain("contact_id uuid not null");
		expect(migration).toContain(
			"check (channel in ('whatsapp', 'call', 'email', 'sms', 'manual', 'system'))",
		);
		expect(migration).toContain(
			"check (direction in ('inbound', 'outbound', 'internal'))",
		);
		expect(migration).toContain("occurred_at timestamptz not null");
		expect(migration).toContain("summary text null");
		expect(migration).toContain("body_preview text null");
		expect(migration).toContain("conversation_id uuid null");
		expect(migration).toContain("message_id uuid null");
		expect(migration).toContain("call_event_id uuid null");
		expect(migration).toContain("external_id text null");
		expect(migration).toContain("metadata jsonb not null default '{}'::jsonb");
		expect(migration).toContain(
			"created_at timestamptz not null default timezone('utc', now())",
		);
		// Empty-table indexes — transactional is correct; CONCURRENTLY is not.
		expect(migration).not.toContain("create index concurrently");
		expect(migration).toContain("begin;");
		expect(migration).toContain("commit;");
	});

	it("enforces idempotent ingest via partial unique (workspace_id, channel, external_id)", () => {
		expect(migration).toContain(
			"contact_touchpoints_workspace_channel_external_id_uidx",
		);
		expect(migration).toContain(
			"on public.contact_touchpoints (workspace_id, channel, external_id)",
		);
		expect(migration).toContain("where external_id is not null");
	});

	it("indexes the primary newest-first per-contact read path with id tiebreak", () => {
		expect(migration).toContain(
			"contact_touchpoints_workspace_contact_occurred_at_idx",
		);
		expect(migration).toContain(
			"on public.contact_touchpoints (workspace_id, contact_id, occurred_at desc, id desc)",
		);
	});

	it("wires workspace RLS read policy and service_role write grants", () => {
		expect(migration).toContain(
			"alter table public.contact_touchpoints enable row level security",
		);
		expect(migration).toContain(
			'create policy "contact_touchpoints workspace read"',
		);
		expect(migration).toContain("for select");
		expect(migration).toContain("to authenticated");
		expect(migration).toContain("app.has_workspace_access(workspace_id)");
		expect(migration).toContain(
			"grant select on public.contact_touchpoints to authenticated",
		);
		expect(migration).toContain(
			"grant all on public.contact_touchpoints to service_role",
		);
	});

	it("cascades parent deletes and nulls optional source pointers", () => {
		expect(migration).toContain(
			"references public.workspaces(id) on delete cascade",
		);
		expect(migration).toContain(
			"references public.contacts(id) on delete cascade",
		);
		expect(migration).toContain(
			"references public.conversations(id) on delete set null",
		);
		expect(migration).toContain(
			"references public.messages(id) on delete set null",
		);
		expect(migration).toContain(
			"references public.call_events(id) on delete set null",
		);
	});
});
