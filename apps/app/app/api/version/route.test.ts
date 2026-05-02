import { describe, expect, it } from "vitest";
import { APP_PACKAGE_VERSION, getAppVersionTag } from "@/lib/app-version";
import { GET } from "./route";

describe("GET /api/version", () => {
	it("returns the current app version with no-store cache headers", async () => {
		const response = GET();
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
