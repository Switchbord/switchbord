import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "../types";
import {
	isSingleTenantSelfHosted,
	resetDeploymentModeCache,
	resolveDeploymentMode,
} from "./deployment-mode";

/** workspace_members rows; `fail` makes every query error. */
const membersAdmin = (
	members: ReadonlyArray<{ readonly workspace_id: string }>,
	options: { readonly fail?: boolean } = {},
) => {
	const queries = vi.fn();
	const from = (table: string) => {
		expect(table).toBe("workspace_members");
		let excluded: string | undefined;
		const chain = {
			select: () => chain,
			neq: (_column: string, value: string) => {
				excluded = value;
				return chain;
			},
			limit: () => chain,
			maybeSingle: async () => {
				queries();
				if (options.fail) return { data: null, error: { message: "boom" } };
				const row = members.find((m) => m.workspace_id !== excluded) ?? null;
				return { data: row, error: null };
			},
		};
		return chain;
	};
	return {
		admin: { from } as unknown as SupabaseClient<Database>,
		queries,
	};
};

beforeEach(() => {
	resetDeploymentModeCache();
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

describe("resolveDeploymentMode (fail safe)", () => {
	it("is hosted without SELF_HOSTED=true, with no database read", async () => {
		const { admin, queries } = membersAdmin([{ workspace_id: "ws-1" }]);
		await expect(resolveDeploymentMode(admin)).resolves.toBe("hosted");
		expect(queries).not.toHaveBeenCalled();
	});

	it("a fresh install is single tenant: the seeded member-less workspace does not count", async () => {
		// 20260322120000 seeds "default" with no member; /create-workspace adds
		// the real one, so the database holds two workspaces but one with members.
		vi.stubEnv("SELF_HOSTED", "true");
		const { admin } = membersAdmin([
			{ workspace_id: "ws-real" },
			{ workspace_id: "ws-real" },
		]);
		await expect(isSingleTenantSelfHosted(admin, "ws-real")).resolves.toBe(
			true,
		);
		resetDeploymentModeCache();
		await expect(
			isSingleTenantSelfHosted(membersAdmin([]).admin),
		).resolves.toBe(true);
	});

	it("refuses SELF_HOSTED=true when two workspaces have members, and says so every time", async () => {
		vi.stubEnv("SELF_HOSTED", "true");
		const errors = vi
			.spyOn(console, "error")
			.mockImplementation(() => undefined);
		const { admin } = membersAdmin([
			{ workspace_id: "ws-a" },
			{ workspace_id: "ws-b" },
		]);

		await expect(resolveDeploymentMode(admin)).resolves.toBe(
			"self_hosted_refused",
		);
		await expect(resolveDeploymentMode(admin)).resolves.toBe(
			"self_hosted_refused",
		);
		expect(
			errors.mock.calls.filter(([line]) =>
				String(line).includes("deployment_mode.self_hosted_refused"),
			),
		).toHaveLength(2);
	});

	it("SELF_HOSTED_WORKSPACE_ID applies the relaxations to that workspace only", async () => {
		vi.stubEnv("SELF_HOSTED", "true");
		vi.stubEnv("SELF_HOSTED_WORKSPACE_ID", "ws-own");
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const { admin, queries } = membersAdmin([
			{ workspace_id: "ws-own" },
			{ workspace_id: "ws-other" },
		]);

		await expect(isSingleTenantSelfHosted(admin, "ws-own")).resolves.toBe(true);
		await expect(resolveDeploymentMode(admin, "ws-other")).resolves.toBe(
			"self_hosted_refused",
		);
		expect(queries).not.toHaveBeenCalled();
	});

	it("refuses when the members cannot be counted, and never caches that", async () => {
		vi.stubEnv("SELF_HOSTED", "true");
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const failing = membersAdmin([{ workspace_id: "ws-1" }], { fail: true });
		await expect(resolveDeploymentMode(failing.admin)).resolves.toBe(
			"self_hosted_refused",
		);
		await expect(resolveDeploymentMode(failing.admin)).resolves.toBe(
			"self_hosted_refused",
		);
		expect(failing.queries).toHaveBeenCalledTimes(2);

		const healthy = membersAdmin([{ workspace_id: "ws-1" }]);
		await expect(resolveDeploymentMode(healthy.admin)).resolves.toBe(
			"single_tenant",
		);
	});

	it("caches a successful count for a few seconds only", async () => {
		vi.useFakeTimers();
		try {
			vi.stubEnv("SELF_HOSTED", "true");
			const { admin, queries } = membersAdmin([{ workspace_id: "ws-1" }]);
			await resolveDeploymentMode(admin);
			await resolveDeploymentMode(admin);
			const afterFirst = queries.mock.calls.length;
			vi.advanceTimersByTime(6_000);
			await resolveDeploymentMode(admin);
			expect(queries.mock.calls.length).toBeGreaterThan(afterFirst);
		} finally {
			vi.useRealTimers();
		}
	});
});
