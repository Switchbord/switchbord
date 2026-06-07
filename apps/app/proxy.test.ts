import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const updateSessionMock = vi.hoisted(() => vi.fn());
const mergeProxyResponsesMock = vi.hoisted(() => vi.fn());
const securityMiddlewareMock = vi.hoisted(() => vi.fn());
const resolveLocaleServerMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/auth/proxy", () => ({
	mergeProxyResponses: mergeProxyResponsesMock,
	updateSession: updateSessionMock,
}));

vi.mock("@repo/security/proxy", () => ({
	noseconeOptions: {},
	noseconeOptionsWithToolbar: {},
	securityMiddleware: securityMiddlewareMock,
}));

vi.mock("@/lib/language-detection", () => ({
	resolveLocaleServer: resolveLocaleServerMock,
}));

vi.mock("./env", () => ({
	env: { FLAGS_SECRET: undefined },
}));

const requestFor = (pathname: string) =>
	new NextRequest(new URL(pathname, "https://app.switchbord.ai"));

describe("app proxy", () => {
	beforeEach(() => {
		vi.resetModules();
		updateSessionMock.mockReset();
		mergeProxyResponsesMock.mockReset();
		securityMiddlewareMock.mockReset();
		resolveLocaleServerMock.mockReset();

		resolveLocaleServerMock.mockReturnValue("en");
		securityMiddlewareMock.mockReturnValue(() => {
			const response = new NextResponse(null, { status: 200 });
			response.headers.set("x-security", "applied");
			return response;
		});
		mergeProxyResponsesMock.mockImplementation(
			(baseResponse: NextResponse, overlayResponse: Response) => {
				for (const [key, value] of overlayResponse.headers.entries()) {
					baseResponse.headers.set(key, value);
				}
				return baseResponse;
			},
		);
		updateSessionMock.mockResolvedValue({
			response: NextResponse.next(),
			userId: null,
		});
	});

	it("does not call Supabase auth for unprotected API routes", async () => {
		const { default: proxy } = await import("./proxy");

		const response = await proxy(requestFor("/api/inbox/conversations"));

		expect(updateSessionMock).not.toHaveBeenCalled();
		expect(response.headers.get("x-security")).toBe("applied");
		expect(response.headers.get("x-locale")).toBe("en");
	});

	it("does not treat lookalike public prefixes as public auth routes", async () => {
		const { default: proxy } = await import("./proxy");

		const response = await proxy(requestFor("/sign-in-extra"));

		expect(updateSessionMock).not.toHaveBeenCalled();
		expect(response.headers.get("x-security")).toBe("applied");
	});

	it("still calls Supabase auth for protected app routes", async () => {
		const { default: proxy } = await import("./proxy");

		const response = await proxy(requestFor("/inbox"));

		expect(updateSessionMock).toHaveBeenCalledTimes(1);
		expect(response.status).toBe(307);
		expect(response.headers.get("location")).toBe(
			"https://app.switchbord.ai/sign-in?next=%2Finbox",
		);
	});

	it("still calls Supabase auth for less-common protected app pages", async () => {
		const { default: proxy } = await import("./proxy");

		for (const path of [
			"/agents",
			"/workflows/runs",
			"/insights",
			"/utilities",
			"/user/settings",
		]) {
			updateSessionMock.mockClear();
			const response = await proxy(requestFor(path));

			expect(updateSessionMock).toHaveBeenCalledTimes(1);
			expect(response.status).toBe(307);
			expect(response.headers.get("location")).toBe(
				`https://app.switchbord.ai/sign-in?next=${encodeURIComponent(path)}`,
			);
		}
	});

	it("still calls Supabase auth for sign-in so logged-in users can redirect home", async () => {
		updateSessionMock.mockResolvedValue({
			response: NextResponse.next(),
			userId: "user-1",
		});
		const { default: proxy } = await import("./proxy");

		const response = await proxy(requestFor("/sign-in"));

		expect(updateSessionMock).toHaveBeenCalledTimes(1);
		expect(response.status).toBe(307);
		expect(response.headers.get("location")).toBe("https://app.switchbord.ai/");
	});
});
