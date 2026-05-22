import { describe, expect, it } from "vitest";
import { buildAppContentSecurityPolicy } from "@/lib/app-csp";

describe("app CSP media-src", () => {
	it("allows browser audio/video players to load HTTPS inbox media", () => {
		const csp = buildAppContentSecurityPolicy("frame-src 'self'");

		expect(csp).toContain("media-src 'self' blob: https:");
	});
});
