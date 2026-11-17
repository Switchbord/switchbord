/**
 * PR #1617 review N1: the singleton admin client (and the auth-js 30 s
 * auto-refresh interval it registers at construction) must not capture the
 * request scope of whichever request happened to create it first.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	createRequestScope,
	getRequestScope,
	runInRequestScope,
	runOutsideRequestScope,
} from "./request-scope";

const seen: { atConstruction: unknown; inTimer: unknown } = {
	atConstruction: "unset",
	inTimer: "unset",
};
const timers: ReturnType<typeof setInterval>[] = [];

vi.mock("@supabase/supabase-js", () => ({
	createClient: () => {
		seen.atConstruction = getRequestScope()?.label;
		// Stand-in for GoTrueClient's auto-refresh ticker.
		timers.push(
			setInterval(() => {
				seen.inTimer = getRequestScope()?.label;
			}, 5),
		);
		return { from: () => ({}) };
	},
}));

afterEach(() => {
	for (const t of timers.splice(0)) clearInterval(t);
	vi.unstubAllEnvs();
});

describe("admin client is created outside any request scope (N1)", () => {
	it("does not see the creating request's scope at construction or in its timers", async () => {
		vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
		vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-service-role-key");
		const { createAdminClient } = await import("./admin-client");
		const scope = createRequestScope("tenant-A-request");
		runInRequestScope(scope, () => {
			expect(getRequestScope()?.label).toBe("tenant-A-request");
			createAdminClient();
		});
		await new Promise((resolve) => setTimeout(resolve, 30));
		expect(seen.atConstruction).toBeUndefined();
		expect(seen.inTimer).toBeUndefined();
	});

	it("runOutsideRequestScope hides the active scope only inside its callback", () => {
		const scope = createRequestScope("outer");
		runInRequestScope(scope, () => {
			expect(runOutsideRequestScope(() => getRequestScope())).toBeUndefined();
			expect(getRequestScope()?.label).toBe("outer");
		});
	});
});
