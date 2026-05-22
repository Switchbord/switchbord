import { describe, expect, it } from "vitest";
import {
	appConnectSrcDirective,
	buildAppContentSecurityPolicy,
} from "@/lib/app-csp";

describe("app Content-Security-Policy", () => {
	it("allows Supabase realtime websocket connections", () => {
		const csp = buildAppContentSecurityPolicy("frame-src 'self'");

		expect(csp).toContain(appConnectSrcDirective);
		expect(appConnectSrcDirective).toContain("connect-src 'self'");
		expect(appConnectSrcDirective).toContain("https://*.supabase.co");
		expect(appConnectSrcDirective).toContain("wss://*.supabase.co");
		expect(appConnectSrcDirective).toContain(
			"wss://jazlpcbhkjtsbxeevesq.supabase.co",
		);
	});
});
