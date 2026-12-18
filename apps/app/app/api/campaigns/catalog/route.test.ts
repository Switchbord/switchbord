import { beforeEach, describe, expect, it, vi } from "vitest";

const requireSettingsAccess = vi.hoisted(() => vi.fn());
const listCampaignCatalog = vi.hoisted(() => vi.fn());
vi.mock("@/lib/settings-auth", () => ({ requireSettingsAccess }));
vi.mock("@repo/database", () => ({ listCampaignCatalog }));
vi.mock("@repo/observability/error", () => ({ captureException: vi.fn() }));

import { GET } from "./route";

describe("GET /api/campaigns/catalog", () => {
	beforeEach(() => {
		vi.resetAllMocks();
		requireSettingsAccess.mockResolvedValue({ workspaceId: "current" });
	});

	it("returns the private catalog for the authenticated workspace", async () => {
		const senders = [
			{ id: "sender", label: "Sender", wabaId: "123", templates: [] },
		];
		listCampaignCatalog.mockResolvedValue(senders);
		const response = await GET();
		expect(requireSettingsAccess).toHaveBeenCalledWith({
			existingMembershipOnly: true,
			preloadAppShell: false,
		});
		expect(listCampaignCatalog).toHaveBeenCalledWith("current");
		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toBe("private, no-store");
		expect(await response.json()).toEqual({ senders });
	});

	it.each([
		["unauthenticated", 401],
		["forbidden", 403],
	] as const)("rejects %s before reading the catalog", async (error, status) => {
		requireSettingsAccess.mockRejectedValueOnce(new Error(error));
		const response = await GET();
		expect(response.status).toBe(status);
		expect(response.headers.get("cache-control")).toBe("private, no-store");
		expect(listCampaignCatalog).not.toHaveBeenCalled();
	});

	it("distinguishes upstream failure from an empty catalog without exposing details", async () => {
		listCampaignCatalog.mockRejectedValueOnce(new Error("internal detail"));
		const response = await GET();
		expect(response.status).toBe(500);
		expect(response.headers.get("cache-control")).toBe("private, no-store");
		expect(await response.json()).toEqual({ error: "campaign_catalog_failed" });
	});
});
