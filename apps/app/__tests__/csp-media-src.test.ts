import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("app CSP media-src", () => {
	it("allows browser audio/video players to load HTTPS inbox media", () => {
		const nextConfig = readFileSync(
			join(process.cwd(), "next.config.ts"),
			"utf8",
		);

		expect(nextConfig).toContain("\"media-src 'self' blob: https:\"");
	});
});
