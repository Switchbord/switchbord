/**
 * BORD-1119: `auth()` must take the request identity only from a verified
 * Supabase JWT, never from the cookie session.
 *
 * These tests drive the real `@supabase/ssr` + auth-js stack. A cookie jar
 * stands in for `next/headers`, and a stubbed `fetch` plays Supabase Auth
 * (GoTrue). That reproduces the forged-cookie bypass end to end: auth-js only
 * shape-checks the cookie session, so its `user` is whatever the client wrote.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { auth } from "./server";

const { cookieJar } = vi.hoisted(() => ({
	cookieJar: {
		cookies: [] as { name: string; value: string }[],
		readFails: false,
	},
}));

vi.mock("server-only", () => ({}));

vi.mock("next/headers", () => ({
	cookies: async () => {
		if (cookieJar.readFails) {
			throw new Error("cookies() called outside a request scope");
		}
		return {
			getAll: () => cookieJar.cookies,
			set: () => undefined,
		};
	},
}));

const SUPABASE_URL = "https://bord1119.supabase.test";
// auth-js storage key: `sb-<first host label>-auth-token`.
const AUTH_COOKIE = "sb-bord1119-auth-token";
const GOTRUE_USER_URL = `${SUPABASE_URL}/auth/v1/user`;

const FORGED_USER_ID = "00000000-0000-4000-8000-000000001119";
const VERIFIED_USER_ID = "00000000-0000-4000-8000-00000000a11c";
const WORKSPACE_ID = "00000000-0000-4000-8000-00000000beef";

const nowSeconds = () => Math.floor(Date.now() / 1000);
const base64url = (value: string) =>
	Buffer.from(value, "utf8").toString("base64url");

/**
 * A JWT-shaped access token. Nothing verifies it locally; the stubbed Supabase
 * Auth decides whether it is valid, exactly like production.
 */
const accessTokenFor = (sub: string) =>
	[
		base64url(JSON.stringify({ alg: "HS256", typ: "JWT" })),
		base64url(
			JSON.stringify({
				sub,
				aud: "authenticated",
				role: "authenticated",
				exp: nowSeconds() + 3600,
			}),
		),
		base64url("not-a-real-signature"),
	].join(".");

const userRecord = (id: string, email: string) => ({
	id,
	aud: "authenticated",
	role: "authenticated",
	email,
	email_confirmed_at: "2026-01-01T00:00:00.000Z",
	app_metadata: { provider: "email", workspace_id: WORKSPACE_ID },
	user_metadata: {},
	created_at: "2026-01-01T00:00:00.000Z",
});

/** Writes a session cookie the way @supabase/ssr does (`base64-` + base64url JSON). */
const setSessionCookie = (input: {
	readonly cookieUserId: string;
	readonly accessToken: string;
}) => {
	const session = {
		access_token: input.accessToken,
		refresh_token: "test-refresh-token",
		token_type: "bearer",
		expires_in: 3600,
		expires_at: nowSeconds() + 3600,
		user: userRecord(input.cookieUserId, "cookie-user@example.test"),
	};
	cookieJar.cookies = [
		{
			name: AUTH_COOKIE,
			value: `base64-${base64url(JSON.stringify(session))}`,
		},
	];
};

interface GoTrueRequest {
	readonly url: string;
	readonly authorization: string | null;
}

let goTrueRequests: GoTrueRequest[] = [];

const stubGoTrue = (
	reply: (request: GoTrueRequest) => Response | Promise<Response>,
) => {
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url =
				typeof input === "string"
					? input
					: input instanceof URL
						? input.href
						: input.url;
			const request = {
				url,
				authorization: new Headers(init?.headers).get("authorization"),
			};
			goTrueRequests.push(request);
			return reply(request);
		}),
	);
};

const json = (status: number, body: unknown) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});

const rejectJwt = () =>
	json(403, {
		code: 403,
		error_code: "bad_jwt",
		msg: "invalid JWT: unable to parse or verify signature",
	});

describe("auth() derives identity only from a verified JWT (BORD-1119)", () => {
	beforeEach(() => {
		vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", SUPABASE_URL);
		vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "test-publishable-key");
		cookieJar.cookies = [];
		cookieJar.readFails = false;
		goTrueRequests = [];
		vi.spyOn(console, "warn").mockImplementation(() => undefined);
		// auth-js logs the raw fetch failure itself.
		vi.spyOn(console, "error").mockImplementation(() => undefined);
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it("rejects a forged session cookie when Supabase Auth rejects its JWT", async () => {
		const forgedToken = accessTokenFor(FORGED_USER_ID);
		setSessionCookie({
			cookieUserId: FORGED_USER_ID,
			accessToken: forgedToken,
		});
		stubGoTrue(rejectJwt);

		const state = await auth();

		expect(state.userId).toBeNull();
		expect(state.user).toBeNull();
		// The forged token did reach Supabase Auth, which is the verifier.
		expect(goTrueRequests).toContainEqual({
			url: GOTRUE_USER_URL,
			authorization: `Bearer ${forgedToken}`,
		});
	});

	it("returns a null identity without throwing when Supabase Auth is unreachable", async () => {
		const token = accessTokenFor(FORGED_USER_ID);
		setSessionCookie({ cookieUserId: FORGED_USER_ID, accessToken: token });
		stubGoTrue(() => {
			throw new TypeError("fetch failed");
		});

		await expect(auth()).resolves.toMatchObject({
			userId: null,
			user: null,
		});
		const warnings = vi.mocked(console.warn).mock.calls.flat().join("\n");
		expect(warnings).toContain("[auth/server]");
		expect(warnings).not.toContain(token);
	});

	it("returns a null identity when Supabase Auth answers 503", async () => {
		setSessionCookie({
			cookieUserId: FORGED_USER_ID,
			accessToken: accessTokenFor(FORGED_USER_ID),
		});
		stubGoTrue(() => json(503, { message: "upstream unavailable" }));

		await expect(auth()).resolves.toMatchObject({
			userId: null,
			user: null,
		});
	});

	it("returns the verified user for a token Supabase Auth accepts", async () => {
		const token = accessTokenFor(VERIFIED_USER_ID);
		setSessionCookie({ cookieUserId: VERIFIED_USER_ID, accessToken: token });
		stubGoTrue(({ url }) =>
			url === GOTRUE_USER_URL
				? json(200, userRecord(VERIFIED_USER_ID, "operator@example.test"))
				: json(500, { message: "unexpected request" }),
		);

		const state = await auth();

		expect(state.userId).toBe(VERIFIED_USER_ID);
		expect(state.user?.id).toBe(VERIFIED_USER_ID);
		expect(state.user?.email).toBe("operator@example.test");
		expect(goTrueRequests).toEqual([
			{ url: GOTRUE_USER_URL, authorization: `Bearer ${token}` },
		]);
	});

	it("takes the user from Supabase Auth, not from the cookie's user object", async () => {
		// A genuine token for one account, with the cookie's `user` edited to
		// claim another account.
		setSessionCookie({
			cookieUserId: FORGED_USER_ID,
			accessToken: accessTokenFor(VERIFIED_USER_ID),
		});
		stubGoTrue(() =>
			json(200, userRecord(VERIFIED_USER_ID, "operator@example.test")),
		);

		const state = await auth();

		expect(state.userId).toBe(VERIFIED_USER_ID);
		expect(state.user?.email).toBe("operator@example.test");
		// The cookie session (and its unverified `user`) is not exposed at all.
		expect(state).not.toHaveProperty("session");
	});

	it("is signed out without calling Supabase Auth when there is no session cookie", async () => {
		stubGoTrue(() => json(500, { message: "unexpected request" }));

		await expect(auth()).resolves.toMatchObject({
			userId: null,
			user: null,
		});
		expect(goTrueRequests).toEqual([]);
	});

	it("returns a null identity without throwing when reading cookies fails", async () => {
		cookieJar.readFails = true;
		stubGoTrue(() => json(500, { message: "unexpected request" }));

		await expect(auth()).resolves.toMatchObject({
			userId: null,
			user: null,
		});
	});

	it("no longer exports the unverified getWorkspaceIdFromSession helper", async () => {
		const serverModule = await import("./server");

		expect(serverModule).not.toHaveProperty("getWorkspaceIdFromSession");
	});
});
