// BORD-1120: the /internal/conversations/* handlers resolve their workspace
// from the x-workspace-id (or x-user-id) header. That is only acceptable
// because the middleware gates every /internal/* request behind the shared
// INTERNAL_API_KEY. Pin that gate so a header-trusting handler can never be
// reached with forged headers alone.

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { config, middleware } from "../middleware";

const INTERNAL_KEY = "test-internal-key";

const forgedHeaders = {
	"x-workspace-id": "ws-victim",
	"x-user-id": "user-victim",
};

const internalRoutes = [
	{ method: "GET", path: "/internal/conversations/conversation-1" },
	{ method: "GET", path: "/internal/conversations/conversation-1/messages" },
	{ method: "POST", path: "/internal/conversations/conversation-1/messages" },
] as const;

const callMiddleware = (
	method: string,
	path: string,
	headers: Record<string, string> = {},
) =>
	middleware(
		new NextRequest(`https://api.switchbord.ai${path}`, { method, headers }),
	);

const isPassthrough = (response: Response) =>
	response.status === 200 && response.headers.get("x-middleware-next") === "1";

beforeEach(() => {
	vi.stubEnv("INTERNAL_API_KEY", INTERNAL_KEY);
	vi.stubEnv("NODE_ENV", "production");
	vi.stubEnv("VERCEL_ENV", "production");
});

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("middleware gate for /internal/conversations/*", () => {
	test("the matcher covers /internal/*", () => {
		expect(config.matcher).toContain("/internal/:path*");
	});

	test.each(
		internalRoutes,
	)("$method $path rejects forged workspace headers without a key", async ({
		method,
		path,
	}) => {
		const response = await callMiddleware(method, path, forgedHeaders);

		expect(response.status).toBe(401);
		expect(await response.json()).toEqual({ error: "unauthorized" });
	});

	test.each(
		internalRoutes,
	)("$method $path rejects a wrong internal key (bearer and x-api-key)", async ({
		method,
		path,
	}) => {
		const bearer = await callMiddleware(method, path, {
			...forgedHeaders,
			authorization: "Bearer wrong-internal-key",
		});
		const xApiKey = await callMiddleware(method, path, {
			...forgedHeaders,
			"x-api-key": "wrong-internal-key",
		});

		expect(bearer.status).toBe(401);
		expect(xApiKey.status).toBe(401);
	});

	test.each(
		internalRoutes,
	)("$method $path passes through with the valid internal key", async ({
		method,
		path,
	}) => {
		const bearer = await callMiddleware(method, path, {
			...forgedHeaders,
			authorization: `Bearer ${INTERNAL_KEY}`,
		});
		const xApiKey = await callMiddleware(method, path, {
			...forgedHeaders,
			"x-api-key": INTERNAL_KEY,
		});

		expect(isPassthrough(bearer)).toBe(true);
		expect(isPassthrough(xApiKey)).toBe(true);
	});

	test("fails closed with 503 outside local dev when INTERNAL_API_KEY is unset", async () => {
		vi.stubEnv("INTERNAL_API_KEY", "");

		const response = await callMiddleware(
			"GET",
			"/internal/conversations/conversation-1",
			forgedHeaders,
		);

		expect(response.status).toBe(503);
		expect(await response.json()).toEqual({ error: "service_misconfigured" });
	});
});
