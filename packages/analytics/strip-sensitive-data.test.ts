import { describe, expect, it } from "vitest";
import { stripSensitiveData } from "./strip-sensitive-data";

const baseEvent = (url: string) => ({
	type: "pageview" as const,
	url,
});

describe("stripSensitiveData", () => {
	it("forwards a clean URL untouched", () => {
		const out = stripSensitiveData(
			baseEvent("https://app.switchbord.ai/inbox"),
		);
		expect(out?.url).toBe("https://app.switchbord.ai/inbox");
	});

	it("strips Supabase OAuth code query param", () => {
		const out = stripSensitiveData(
			baseEvent(
				"https://app.switchbord.ai/auth/callback?code=secret-code-abc123",
			),
		);
		expect(out?.url).toBe("https://app.switchbord.ai/auth/callback");
		expect(out?.url).not.toContain("secret-code-abc123");
	});

	it("strips token_hash and keeps benign params", () => {
		const out = stripSensitiveData(
			baseEvent(
				"https://app.switchbord.ai/inbox?token_hash=abc&workspace=demo",
			),
		);
		expect(out?.url).toBe("https://app.switchbord.ai/inbox?workspace=demo");
	});

	it("strips access_token and refresh_token from the fragment", () => {
		const out = stripSensitiveData(
			baseEvent(
				"https://app.switchbord.ai/inbox#access_token=jwt&refresh_token=rt",
			),
		);
		expect(out?.url).toBe("https://app.switchbord.ai/inbox");
		expect(out?.url).not.toContain("jwt");
		expect(out?.url).not.toContain("rt");
	});

	it("redacts opaque invite tokens in the path", () => {
		const out = stripSensitiveData(
			baseEvent("https://app.switchbord.ai/invite/abc123def456"),
		);
		expect(out?.url).toBe("https://app.switchbord.ai/invite/[token]");
	});

	it("drops events with malformed URLs rather than leaking them", () => {
		const out = stripSensitiveData(baseEvent("not-a-url"));
		expect(out).toBeNull();
	});

	it("strips every named sensitive query param", () => {
		const params = [
			"code",
			"token",
			"token_hash",
			"access_token",
			"refresh_token",
			"invite_token",
			"reset_token",
			"key",
			"secret",
		];
		const url = `https://app.switchbord.ai/x?${params
			.map((p) => `${p}=v`)
			.join("&")}&keep=ok`;
		const out = stripSensitiveData(baseEvent(url));
		expect(out?.url).toBe("https://app.switchbord.ai/x?keep=ok");
	});
});
