import { describe, expect, it } from "vitest";
import { safeMetaImageUrl } from "../webhook";

describe("safeMetaImageUrl (CTWA referral image allowlist)", () => {
	it("accepts a Meta scontent CDN URL", () => {
		const url =
			"https://scontent.xx.fbcdn.net/v/t45.1600-4/697783190_1023.jpg?stp=c3.41";
		expect(safeMetaImageUrl(url)).toBe(url);
	});

	it("accepts a CDN Instagram URL (Reels-style referrals)", () => {
		const url = "https://cdninstagram.com/v/t51/foo.jpg";
		expect(safeMetaImageUrl(url)).toBe(url);
	});

	it("accepts a deeper Facebook subdomain", () => {
		const url = "https://i.fbsbx.com/abc.jpg";
		expect(safeMetaImageUrl(url)).toBe(url);
	});

	it("drops a non-Meta host", () => {
		expect(
			safeMetaImageUrl("https://attacker.example.com/track.gif"),
		).toBeNull();
	});

	it("drops javascript: pseudo-URL", () => {
		expect(safeMetaImageUrl("javascript:alert('xss')")).toBeNull();
	});

	it("drops a host that pretends to end with fbcdn.net", () => {
		expect(
			safeMetaImageUrl("https://attacker.com/fbcdn.net/track.gif"),
		).toBeNull();
	});

	it("drops insecure http", () => {
		expect(safeMetaImageUrl("http://scontent.xx.fbcdn.net/x.jpg")).toBeNull();
	});

	it("returns null for null/undefined/empty/non-string", () => {
		expect(safeMetaImageUrl(null)).toBeNull();
		expect(safeMetaImageUrl(undefined)).toBeNull();
		expect(safeMetaImageUrl("")).toBeNull();
		// biome-ignore lint/suspicious/noExplicitAny: deliberate non-string test
		expect(safeMetaImageUrl(42 as any)).toBeNull();
	});

	it("trims whitespace before validating", () => {
		expect(safeMetaImageUrl("  https://scontent.fbcdn.net/x.jpg  ")).toBe(
			"https://scontent.fbcdn.net/x.jpg",
		);
	});
});
