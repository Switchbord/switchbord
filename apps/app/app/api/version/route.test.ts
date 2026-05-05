import { describe, expect, it, vi } from "vitest";
import { APP_PACKAGE_VERSION, getAppVersionTag } from "@/lib/app-version";

vi.mock("@repo/database", () => ({
	createAdminClient: () => ({
		from: () => ({
			upsert: vi.fn().mockResolvedValue({ data: null, error: null }),
		}),
	}),
}));

const { GET } = await import("./route");

describe("GET /api/version", () => {
	it("returns the current app version with no-store cache headers", async () => {
		const response = await GET();
		const payload = await response.json();

		expect(payload).toEqual({
			version: getAppVersionTag(),
			packageVersion: APP_PACKAGE_VERSION,
		});
		expect(response.headers.get("Cache-Control")).toContain("no-store");
		expect(response.headers.get("CDN-Cache-Control")).toBe("no-store");
		expect(response.headers.get("Vercel-CDN-Cache-Control")).toBe("no-store");
	});
});
