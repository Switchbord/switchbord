/**
 * BORD-1112 PR B2: the cognito branch of /auth/callback (ADR §3.5).
 * Our Cognito email links carry `token_hash = base64url(username).code`
 * (PR C). `type=signup` confirms and sends the user to sign in; `type=recovery`
 * stores the code in the httpOnly recovery cookie (no Cognito call on GET);
 * anything else fails. The Supabase branch must never run in this mode.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const createServerSupabaseClientMock = vi.hoisted(() => vi.fn());
const confirmSignUpMock = vi.hoisted(() => vi.fn());
const createCognitoFlowDepsMock = vi.hoisted(() => vi.fn());
const resolveOperatorWorkspaceAccessMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/auth/server", () => ({
	createServerSupabaseClient: createServerSupabaseClientMock,
}));

vi.mock("@repo/auth/cognito/flows", () => ({
	confirmSignUp: confirmSignUpMock,
	createCognitoFlowDeps: createCognitoFlowDepsMock,
}));

vi.mock("@repo/analytics/server", () => ({
	analytics: { capture: vi.fn(), shutdown: vi.fn() },
}));

vi.mock("@repo/database", () => ({
	resolveOperatorWorkspaceAccess: resolveOperatorWorkspaceAccessMock,
}));

import { GET } from "./route";

const ORIGIN = "http://localhost:3000";
const USERNAME = "0bc02321-1509-4e19-a267-26c34e6352b2";
const CODE = "123456";
const DEPS = { deps: "fake" };

const tokenHash = (username = USERNAME, code = CODE) =>
	`${Buffer.from(username, "utf8").toString("base64url")}.${code}`;

const callback = (params: Record<string, string>) => {
	const url = new URL("/auth/callback", ORIGIN);
	for (const [name, value] of Object.entries(params)) {
		url.searchParams.set(name, value);
	}
	return GET(
		new Request(url.toString()) as unknown as Parameters<typeof GET>[0],
	);
};

const location = (response: Response) =>
	new URL(response.headers.get("location") ?? "", ORIGIN);

const expectFailed = (response: Response) => {
	expect(response.status).toBe(307);
	const url = location(response);
	expect(url.origin).toBe(ORIGIN);
	expect(url.pathname).toBe("/sign-in");
	expect(url.searchParams.get("error")).toBe("auth_callback_failed");
	expect(response.headers.get("set-cookie")).toBeNull();
};

beforeEach(() => {
	vi.clearAllMocks();
	vi.stubEnv("AUTH_BACKEND", "cognito");
	confirmSignUpMock.mockResolvedValue({ ok: true });
	createCognitoFlowDepsMock.mockResolvedValue(DEPS);
	vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

describe("GET /auth/callback with AUTH_BACKEND=cognito", () => {
	describe("type=signup", () => {
		it("confirms the sign-up and sends the user to /sign-in", async () => {
			const response = await callback({
				token_hash: tokenHash(),
				type: "signup",
			});

			expect(confirmSignUpMock).toHaveBeenCalledWith(DEPS, {
				username: USERNAME,
				code: CODE,
			});
			expect(response.status).toBe(307);
			const url = location(response);
			expect(url.pathname).toBe("/sign-in");
			expect(url.search).toBe("");
			expect(createServerSupabaseClientMock).not.toHaveBeenCalled();
		});

		it("keeps a safe invite next from redirect_to (the confirmation email's link)", async () => {
			const response = await callback({
				token_hash: tokenHash(),
				type: "signup",
				redirect_to: `${ORIGIN}/auth/callback?next=%2Finvite%2Finvite-123`,
			});

			const url = location(response);
			expect(url.pathname).toBe("/sign-in");
			expect(url.searchParams.get("next")).toBe("/invite/invite-123");
		});

		it("keeps a safe next parameter", async () => {
			const response = await callback({
				token_hash: tokenHash(),
				type: "signup",
				next: "/inbox",
			});
			expect(location(response).searchParams.get("next")).toBe("/inbox");
		});

		it.each([
			"https://evil.com/phish",
			"/\\evil.com",
			"/%2fevil.com",
			"/invite/../admin",
			"/invite/%2e%2e/admin",
			"/invite/%2e%2e%2fadmin",
			"//evil.com",
		])("drops unsafe next %s (open-redirect corpus)", async (next) => {
			const variants: Record<string, string>[] = [
				{ next },
				{
					redirect_to: `${ORIGIN}/auth/callback?next=${encodeURIComponent(next)}`,
				},
				{ redirect_to: `https://evil.com/auth/callback?next=%2Finbox` },
			];
			for (const params of variants) {
				const response = await callback({
					token_hash: tokenHash(),
					type: "signup",
					...params,
				});
				expect(response.status).toBe(307);
				const url = location(response);
				expect(url.origin).toBe(ORIGIN);
				expect(url.pathname).toBe("/sign-in");
				expect(url.searchParams.has("next")).toBe(false);
			}
		});

		it.each([
			"link_invalid",
			"over_request_rate_limit",
			"unexpected",
		])("fails when Cognito refuses the code (%s: expired, mismatch, ...)", async (error) => {
			confirmSignUpMock.mockResolvedValue({ ok: false, error });
			expectFailed(await callback({ token_hash: tokenHash(), type: "signup" }));
		});

		it("fails when Cognito is misconfigured or throws", async () => {
			createCognitoFlowDepsMock.mockRejectedValue(
				new Error("CognitoConfigError"),
			);
			expectFailed(await callback({ token_hash: tokenHash(), type: "signup" }));
			createCognitoFlowDepsMock.mockResolvedValue(DEPS);
			confirmSignUpMock.mockRejectedValue(new Error("boom"));
			expectFailed(await callback({ token_hash: tokenHash(), type: "signup" }));
		});
	});

	describe("type=recovery", () => {
		it("stores the code in the httpOnly recovery cookie and goes to /update-password without calling Cognito", async () => {
			const response = await callback({
				token_hash: tokenHash(USERNAME, "654321"),
				type: "recovery",
				next: "/update-password",
			});

			expect(response.status).toBe(307);
			expect(location(response).pathname).toBe("/update-password");
			expect(confirmSignUpMock).not.toHaveBeenCalled();
			expect(createCognitoFlowDepsMock).not.toHaveBeenCalled();

			const cookie = response.headers.get("set-cookie") ?? "";
			expect(cookie).toMatch(/^sb-recovery=[\w-]+;/);
			expect(cookie).toMatch(/Path=\//);
			expect(cookie).toMatch(/Max-Age=900/);
			expect(cookie).toMatch(/HttpOnly/i);
			expect(cookie).toMatch(/SameSite=lax/i);
			const value = cookie.split(";")[0].split("=")[1];
			expect(
				JSON.parse(Buffer.from(value, "base64url").toString("utf8")),
			).toEqual({
				u: USERNAME,
				c: "654321",
			});
		});

		it("uses the __Host- prefix and Secure in production", async () => {
			vi.stubEnv("NODE_ENV", "production");
			const response = await callback({
				token_hash: tokenHash(),
				type: "recovery",
			});
			const cookie = response.headers.get("set-cookie") ?? "";
			expect(cookie).toMatch(/^__Host-sb-recovery=/);
			expect(cookie).toMatch(/Secure/);
		});

		it("refuses a username the session layer would not store", async () => {
			expectFailed(
				await callback({
					token_hash: tokenHash("not-a-uuid"),
					type: "recovery",
				}),
			);
		});
	});

	it.each([
		["no parameters", {}],
		["a PKCE code", { code: "pkce-code" }],
		[
			"a code next to a valid token_hash",
			{ code: "pkce-code", token_hash: tokenHash(), type: "signup" },
		],
		["type=invite", { token_hash: tokenHash(), type: "invite" }],
		["type=magiclink", { token_hash: tokenHash(), type: "magiclink" }],
		["type=email_change", { token_hash: tokenHash(), type: "email_change" }],
		["type=email", { token_hash: tokenHash(), type: "email" }],
		["no type", { token_hash: tokenHash() }],
		[
			"a GoTrue token_hash",
			{ token_hash: "pkce_gotrue-style-hash", type: "signup" },
		],
		[
			"an unsubstituted code",
			{ token_hash: tokenHash(USERNAME, "{####}"), type: "signup" },
		],
		[
			"a short code",
			{ token_hash: tokenHash(USERNAME, "123"), type: "recovery" },
		],
		["garbage", { token_hash: "%%%", type: "recovery" }],
	])("fails for %s", async (_label, params) => {
		expectFailed(await callback(params));
		expect(confirmSignUpMock).not.toHaveBeenCalled();
		expect(createServerSupabaseClientMock).not.toHaveBeenCalled();
		expect(resolveOperatorWorkspaceAccessMock).not.toHaveBeenCalled();
	});
});

describe("flag-off parity", () => {
	it.each([
		undefined,
		"",
		"supabase",
		"cognitox",
	])("AUTH_BACKEND=%s keeps the Supabase verifyOtp path and never loads the Cognito flows", async (backend) => {
		vi.stubEnv("AUTH_BACKEND", backend);
		const verifyOtp = vi.fn().mockResolvedValue({ error: null });
		createServerSupabaseClientMock.mockResolvedValue({ auth: { verifyOtp } });

		const response = await callback({
			token_hash: "token-hash",
			type: "recovery",
			next: "/update-password",
		});

		expect(verifyOtp).toHaveBeenCalledWith({
			type: "recovery",
			token_hash: "token-hash",
		});
		expect(location(response).pathname).toBe("/update-password");
		expect(response.headers.get("set-cookie")).toBeNull();
		expect(createCognitoFlowDepsMock).not.toHaveBeenCalled();
		expect(confirmSignUpMock).not.toHaveBeenCalled();
	});
});
