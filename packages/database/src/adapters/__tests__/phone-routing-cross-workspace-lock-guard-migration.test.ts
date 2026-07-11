import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const migration = () =>
	readFileSync(
		join(
			process.cwd(),
			"../../supabase/migrations/20260711000100_phone_routing_cross_workspace_lock_guard.sql",
		),
		"utf8",
	);

describe("phone routing cross-workspace lock guard migration", () => {
	it("serializes channel-trigger routing syncs by Meta phone number", () => {
		const sql = migration();

		expect(sql).toContain(
			"create or replace function public.sync_phone_routing_from_meta_channel()",
		);
		expect(sql).toContain("pg_advisory_xact_lock");
		expect(sql).toContain(
			"hashtextextended('phone_number_routing:' || new.phone_number_id, 0)",
		);
	});

	it("checks inactive routing rows before the channel trigger upsert can update them", () => {
		const sql = migration();

		expect(sql).toMatch(
			/select r\.workspace_id, r\.channel_id, r\.is_active[\s\S]*where r\.phone_number_id = new\.phone_number_id[\s\S]*for update;/,
		);
		expect(sql).toContain("routing workspace conflict for phone_number_id=%");
		expect(sql).toContain(
			"conflict_workspace_id is distinct from new.workspace_id",
		);
	});

	it("keeps ON CONFLICT updates scoped to the existing workspace", () => {
		const sql = migration();

		expect(sql).toContain("on conflict (phone_number_id)");
		expect(sql).toContain(
			"where public.phone_number_routing.workspace_id = excluded.workspace_id",
		);
		expect(sql).toContain(
			"public.phone_number_routing.channel_id = excluded.channel_id",
		);
		expect(sql).toContain("public.phone_number_routing.is_active = false");
	});

	it("also guards direct routing updates from cross-workspace reassignment", () => {
		const sql = migration();

		expect(sql).toContain(
			"create or replace function public.enforce_active_phone_routing_consistency()",
		);
		expect(sql).toContain("old.workspace_id is distinct from new.workspace_id");
		expect(sql).toContain(
			"phone_number_routing workspace reassignment forbidden",
		);
	});
});
