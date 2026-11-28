import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "../types";
import {
	isSingleTenantSelfHosted,
	resetDeploymentModeCache,
} from "./deployment-mode";

const adminWithWorkspaces = (
	count: number | null,
	error: { message: string } | null = null,
) => {
	const select = vi.fn(async () => ({ count, error, data: null }));
	return {
		admin: {
			from: vi.fn(() => ({ select })),
		} as unknown as SupabaseClient<Database>,
		select,
	};
};

beforeEach(() => {
	resetDeploymentModeCache();
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

describe("isSingleTenantSelfHosted (fail safe)", () => {
	it("is false without SELF_HOSTED=true, with no database read", async () => {
		const { admin, select } = adminWithWorkspaces(1);
		await expect(isSingleTenantSelfHosted(admin)).resolves.toBe(false);
		expect(select).not.toHaveBeenCalled();
	});

	it("is true for SELF_HOSTED=true with at most one workspace", async () => {
		vi.stubEnv("SELF_HOSTED", "true");
		await expect(
			isSingleTenantSelfHosted(adminWithWorkspaces(1).admin),
		).resolves.toBe(true);
		resetDeploymentModeCache();
		await expect(
			isSingleTenantSelfHosted(adminWithWorkspaces(0).admin),
		).resolves.toBe(true);
	});

	it("refuses SELF_HOSTED=true on a multi-tenant database", async () => {
		vi.stubEnv("SELF_HOSTED", "true");
		await expect(
			isSingleTenantSelfHosted(adminWithWorkspaces(2).admin),
		).resolves.toBe(false);
	});

	it("refuses when the workspaces cannot be counted", async () => {
		vi.stubEnv("SELF_HOSTED", "true");
		await expect(
			isSingleTenantSelfHosted(
				adminWithWorkspaces(null, { message: "boom" }).admin,
			),
		).resolves.toBe(false);
		resetDeploymentModeCache();
		const throwing = {
			from: () => {
				throw new Error("network");
			},
		} as unknown as SupabaseClient<Database>;
		await expect(isSingleTenantSelfHosted(throwing)).resolves.toBe(false);
	});

	it("caches the answer", async () => {
		vi.stubEnv("SELF_HOSTED", "true");
		const { admin, select } = adminWithWorkspaces(1);
		await isSingleTenantSelfHosted(admin);
		await isSingleTenantSelfHosted(admin);
		expect(select).toHaveBeenCalledTimes(1);
	});
});
