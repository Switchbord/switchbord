import type { NextRequest } from "next/server";
import {
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	type MockedFunction,
	vi,
} from "vitest";

// Stub @supabase/ssr.createServerClient so we can drive auth.getUser() per-test
// without touching the network. The proxy module is imported AFTER the mock is
// declared so the mock wins resolution.
const getUserMock = vi.fn();

vi.mock("@supabase/ssr", () => ({
	createServerClient: () => ({
		auth: { getUser: getUserMock },
	}),
}));

// Build a minimal NextRequest-like stub. updateSession only reads cookies and
// passes the request reference into NextResponse.next(); jsdom's URL/Request
// is enough.
const makeRequest = (): NextRequest => {
	const req = new Request("https://app.switchbord.test/inbox", {
		headers: { cookie: "" },
	});
	// Attach a minimal `cookies` API shaped like NextRequest's RequestCookies.
	const cookies = {
		getAll: () => [],
		set: () => undefined,
	};
	return Object.assign(req, { cookies }) as unknown as NextRequest;
};

describe("@repo/auth/proxy updateSession", () => {
	beforeEach(() => {
		getUserMock.mockReset();
		// Tight timeout so timeout cases run fast under fake timers.
		process.env.AUTH_PROXY_GETUSER_TIMEOUT_MS = "500";
	});

	afterEach(() => {
		vi.useRealTimers();
		delete process.env.AUTH_PROXY_GETUSER_TIMEOUT_MS;
	});

	it("returns the user id when getUser resolves in time", async () => {
		(getUserMock as MockedFunction<typeof getUserMock>).mockResolvedValueOnce({
			data: { user: { id: "user-1" } },
		});

		const { updateSession } = await import("@repo/auth/proxy");
		const result = await updateSession(makeRequest());

		expect(result.userId).toBe("user-1");
		expect(result.degraded).toBe(false);
		expect(result.degradedReason).toBeNull();
		expect(result.response.headers.get("x-auth-degraded")).toBeNull();
	});

	it("treats request as unauthenticated and stamps the degraded header when getUser hangs past the timeout", async () => {
		vi.useFakeTimers();
		const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

		// Never resolves -> exercises the Promise.race timeout branch.
		(getUserMock as MockedFunction<typeof getUserMock>).mockImplementationOnce(
			() => new Promise(() => undefined),
		);

		const { updateSession } = await import("@repo/auth/proxy");
		const pending = updateSession(makeRequest());

		// Advance past the configured 500ms hard timeout.
		await vi.advanceTimersByTimeAsync(600);

		const result = await pending;

		expect(result.userId).toBeNull();
		expect(result.degraded).toBe(true);
		expect(result.degradedReason).toBe("timeout");
		expect(result.response.headers.get("x-auth-degraded")).toBe("1");
		expect(result.response.headers.get("x-auth-degraded-reason")).toBe(
			"timeout",
		);
		expect(warnSpy).toHaveBeenCalledOnce();

		warnSpy.mockRestore();
	});

	it("treats request as unauthenticated and stamps the degraded header when getUser throws", async () => {
		const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

		(getUserMock as MockedFunction<typeof getUserMock>).mockRejectedValueOnce(
			new Error("network down"),
		);

		const { updateSession } = await import("@repo/auth/proxy");
		const result = await updateSession(makeRequest());

		expect(result.userId).toBeNull();
		expect(result.degraded).toBe(true);
		expect(result.degradedReason).toBe("error");
		expect(result.response.headers.get("x-auth-degraded")).toBe("1");
		expect(result.response.headers.get("x-auth-degraded-reason")).toBe("error");
		expect(warnSpy).toHaveBeenCalledOnce();

		warnSpy.mockRestore();
	});

	it("clamps the configured timeout into the safe range", async () => {
		// Way too low -> clamps up; the call should still resolve normally because
		// the mocked getUser returns synchronously.
		process.env.AUTH_PROXY_GETUSER_TIMEOUT_MS = "5";
		(getUserMock as MockedFunction<typeof getUserMock>).mockResolvedValueOnce({
			data: { user: { id: "user-2" } },
		});

		const { updateSession } = await import("@repo/auth/proxy");
		const result = await updateSession(makeRequest());

		expect(result.userId).toBe("user-2");
		expect(result.degraded).toBe(false);
	});
});
