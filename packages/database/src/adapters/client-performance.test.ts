import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import type { Database } from "../../types";
import {
	type ClientPerformanceEventInput,
	insertClientPerformanceEvents,
} from "./client-performance";

// Minimal Supabase admin fake: captures the rows passed to
// `.from("client_performance_events").insert(rows)`.
const createFakeAdmin = (options?: { error?: { message: string } }) => {
	const inserted: Record<string, unknown>[][] = [];
	const insert = vi.fn(async (rows: Record<string, unknown>[]) => {
		inserted.push(rows);
		return { error: options?.error ?? null };
	});
	const admin = {
		from: vi.fn(() => ({ insert })),
	} as unknown as SupabaseClient<Database>;
	return { admin, inserted, insert };
};

describe("insertClientPerformanceEvents", () => {
	it("maps camelCase input to snake_case columns matching the migration", async () => {
		const { admin, inserted } = createFakeAdmin();
		const events: ClientPerformanceEventInput[] = [
			{
				workspaceId: "ws-1",
				route: "/inbox",
				metric: "lcp",
				value: 4200,
				unit: "ms",
				rating: "poor",
				navType: "navigate",
				deviceKind: "desktop",
				connectionType: "4g",
				appVersion: "0.18.90",
				pageViewId: "pv-1",
			},
		];

		const result = await insertClientPerformanceEvents(admin, events);

		expect(result).toEqual({ inserted: 1 });
		expect(inserted[0][0]).toEqual({
			workspace_id: "ws-1",
			route: "/inbox",
			metric: "lcp",
			value: 4200,
			unit: "ms",
			rating: "poor",
			nav_type: "navigate",
			device_kind: "desktop",
			connection_type: "4g",
			app_version: "0.18.90",
			page_view_id: "pv-1",
		});
	});

	it("caps the batch at 50 events, silently dropping the extras", async () => {
		const { admin, inserted } = createFakeAdmin();
		const events: ClientPerformanceEventInput[] = Array.from(
			{ length: 60 },
			() => ({ workspaceId: "ws-1", route: "/inbox", metric: "fcp", value: 1 }),
		);

		const result = await insertClientPerformanceEvents(admin, events);

		expect(result).toEqual({ inserted: 50 });
		expect(inserted[0]).toHaveLength(50);
	});

	it("drops rows that violate migration invariants without throwing", async () => {
		const { admin, inserted } = createFakeAdmin();
		const events: ClientPerformanceEventInput[] = [
			{ workspaceId: "ws-1", route: "/inbox", metric: "bogus", value: 1 },
			{ workspaceId: "ws-1", route: "   ", metric: "lcp", value: 1 },
			{
				workspaceId: "ws-1",
				route: "/inbox",
				metric: "lcp",
				value: Number.NaN,
			},
			{ workspaceId: "ws-1", route: "/inbox", metric: "cls", value: 0.1 },
		];

		const result = await insertClientPerformanceEvents(admin, events);

		expect(result).toEqual({ inserted: 1 });
		expect(inserted[0]).toHaveLength(1);
		expect(inserted[0][0]).toMatchObject({ metric: "cls", value: 0.1 });
	});

	it("accepts the live captureInboxPerformance marks (inbox_mount + siblings)", async () => {
		// Regression: v0.18.92 emitted inbox_mount client-side, v0.18.94
		// route-allowlisted it, but the adapter vocabulary never learned it
		// so the diagnostic never landed for a full week. Keep these four in.
		const { admin, inserted } = createFakeAdmin();
		const liveMarks = [
			"inbox_mount",
			"inbox_render_model",
			"inbox_thread_direct_fetch",
			"inbox_thread_state_apply",
		] as const;
		const events: ClientPerformanceEventInput[] = liveMarks.map((metric) => ({
			workspaceId: "ws-1",
			route: "/inbox",
			metric,
			value: 1234,
			unit: "ms",
			appVersion: "0.18.124",
			pageViewId: "pv-live",
		}));

		const result = await insertClientPerformanceEvents(admin, events);

		expect(result).toEqual({ inserted: 4 });
		expect(inserted[0].map((r) => r.metric)).toEqual([...liveMarks]);
	});

	it("accepts BORD-995 hardening companions (delta/path/visibility/longtask)", async () => {
		const { admin, inserted } = createFakeAdmin();
		const hardening = [
			"conversation_open_delta",
			"thread_shell_rendered_delta",
			"cache_paint_delta",
			"thread_hydrated_delta",
			"thread_hydrated_cache",
			"thread_hydrated_network",
			"thread_hydrated_reconcile",
			"boot_hidden",
			"boot_longtask_count",
			"boot_longtask_max",
		] as const;
		const events: ClientPerformanceEventInput[] = hardening.map((metric) => ({
			workspaceId: "ws-1",
			route: "/inbox",
			metric,
			value: metric === "boot_hidden" ? 1 : 42,
			unit: "ms",
			appVersion: "0.18.134",
			pageViewId: "pv-hard",
		}));

		const result = await insertClientPerformanceEvents(admin, events);
		expect(result).toEqual({ inserted: hardening.length });
		expect(inserted[0].map((r) => r.metric)).toEqual([...hardening]);
	});

	it("clamps negative values to 0 and truncates an over-long route", async () => {
		const { admin, inserted } = createFakeAdmin();
		const longRoute = `/x/${"a".repeat(400)}`;
		const events: ClientPerformanceEventInput[] = [
			{ workspaceId: "ws-1", route: longRoute, metric: "inp", value: -50 },
		];

		await insertClientPerformanceEvents(admin, events);

		const row = inserted[0][0] as { route: string; value: number };
		expect(row.value).toBe(0);
		expect(row.route.length).toBe(256);
	});

	it("does not call insert when every row is invalid", async () => {
		const { admin, insert } = createFakeAdmin();
		const result = await insertClientPerformanceEvents(admin, [
			{ workspaceId: "ws-1", route: "/inbox", metric: "bogus", value: 1 },
		]);
		expect(result).toEqual({ inserted: 0 });
		expect(insert).not.toHaveBeenCalled();
	});

	it("throws a wrapped error when the insert fails", async () => {
		const { admin } = createFakeAdmin({ error: { message: "boom" } });
		await expect(
			insertClientPerformanceEvents(admin, [
				{ workspaceId: "ws-1", route: "/inbox", metric: "lcp", value: 1 },
			]),
		).rejects.toThrow(/insert client performance events failed: boom/);
	});
});
