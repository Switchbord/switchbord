import { describe, expect, it } from "vitest";
import { noseconeOptions } from "./proxy";

function getDirectives() {
	const csp = noseconeOptions.contentSecurityPolicy;
	if (
		!csp ||
		typeof csp !== "object" ||
		!("directives" in csp) ||
		!csp.directives
	) {
		throw new Error("Expected object CSP configuration with directives");
	}
	return csp.directives;
}

describe("securityMiddleware report-only CSP", () => {
	it("does not report allowed Supabase realtime websocket connections", () => {
		const { connectSrc } = getDirectives();
		expect(connectSrc).toEqual(
			expect.arrayContaining(["'self'", "https:", "wss://*.supabase.co"]),
		);
	});

	it("includes scriptSrcElem with required third-party domains (Chrome 148+)", () => {
		const { scriptSrcElem } = getDirectives();
		expect(scriptSrcElem).toEqual(
			expect.arrayContaining([
				"'self'",
				"'unsafe-inline'",
				"https://eu-assets.i.posthog.com",
				"https://fpnpmcdn.net",
				"https://fpjscdn.net",
				"https://browser.sentry-cdn.com",
				"https://js.sentry-cdn.com",
				"https://connect.facebook.net",
			]),
		);
		// scriptSrcElem must NOT contain 'unsafe-eval' (not needed for <script> tags)
		expect(scriptSrcElem).not.toContain("'unsafe-eval'");
	});

	it("includes scriptSrc with the same third-party domains as scriptSrcElem", () => {
		const { scriptSrc, scriptSrcElem } = getDirectives();
		const thirdParty = [
			"https://eu-assets.i.posthog.com",
			"https://fpnpmcdn.net",
			"https://fpjscdn.net",
			"https://browser.sentry-cdn.com",
			"https://js.sentry-cdn.com",
			"https://connect.facebook.net",
		];
		// Every domain in scriptSrcElem must also be in scriptSrc (adversarial check)
		for (const domain of thirdParty) {
			expect(scriptSrc).toContain(domain);
			expect(scriptSrcElem).toContain(domain);
		}
	});

	it("allows blob: web workers (PostHog and Fingerprint)", () => {
		const { workerSrc } = getDirectives();
		expect(workerSrc).toEqual(expect.arrayContaining(["'self'", "blob:"]));
	});
});
