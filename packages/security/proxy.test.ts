import { describe, expect, it } from "vitest";
import { noseconeOptions } from "./proxy";

describe("securityMiddleware report-only CSP", () => {
	it("does not report allowed Supabase realtime websocket connections", () => {
		const contentSecurityPolicy = noseconeOptions.contentSecurityPolicy;

		expect(contentSecurityPolicy).toBeTruthy();
		expect(contentSecurityPolicy).not.toBe(true);
		expect(contentSecurityPolicy).not.toBe(false);

		if (
			!contentSecurityPolicy ||
			typeof contentSecurityPolicy !== "object" ||
			!("directives" in contentSecurityPolicy)
		) {
			throw new Error("Expected object CSP configuration with directives");
		}

		expect(contentSecurityPolicy.directives?.connectSrc).toEqual(
			expect.arrayContaining(["'self'", "https:", "wss://*.supabase.co"]),
		);
	});
});
