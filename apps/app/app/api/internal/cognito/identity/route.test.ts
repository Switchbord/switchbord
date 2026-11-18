// @vitest-environment node
import { createHmac, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const createAuthIdentityStoreMock = vi.hoisted(() => vi.fn());
const adminClient = vi.hoisted(() => ({ service: "role" }));
const createAdminClientMock = vi.hoisted(() => vi.fn(() => adminClient));

vi.mock("@repo/database", () => ({
	createAdminClient: createAdminClientMock,
	createAuthIdentityStore: createAuthIdentityStoreMock,
}));

import * as routeModule from "./route";
import { POST } from "./route";

// Fixtures only (shared golden vector of impl/adr/auth-tasks.md "Common rules").
const SECRET = "fake-identity-hmac-secret-0123456789abcdef";
const GOLDEN_BODY = '{"op":"lookup","email":"operator@example.test"}';
const GOLDEN_SIGNATURE =
	"v1=5bf8317c4ba4d94d7323af3a76c9d0dae889f0a14c713888d763d3ad20c4afcb";
const URL = "http://localhost/api/internal/cognito/identity";

const sign = (timestamp: string, rawBody: string) =>
	`v1=${createHmac("sha256", SECRET).update(`${timestamp}.${rawBody}`).digest("hex")}`;

const post = (
	rawBody: string,
	headers: Record<string, string> = {
		"x-sb-identity-timestamp": "1700000000",
		"x-sb-identity-signature": sign("1700000000", rawBody),
	},
) =>
	new Request(URL, {
		method: "POST",
		headers: { "content-type": "application/json", ...headers },
		body: rawBody,
	});

const store = {
	findUserByEmail: vi.fn(),
	provisionUser: vi.fn(),
	getUserProfile: vi.fn(),
};

beforeEach(() => {
	createAuthIdentityStoreMock.mockReset().mockReturnValue(store);
	createAdminClientMock.mockClear();
	store.findUserByEmail.mockReset().mockResolvedValue(null);
	store.provisionUser.mockReset().mockResolvedValue("created");
	vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
	vi.stubEnv("AUTH_BACKEND", "cognito");
	vi.stubEnv("COGNITO_IDENTITY_HMAC_SECRET", SECRET);
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

describe("POST /api/internal/cognito/identity (BORD-1112)", () => {
	it("exports POST only", () => {
		const handlers = Object.keys(routeModule).filter((name) =>
			/^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(name),
		);
		expect(handlers).toEqual(["POST"]);
	});

	it.each([
		["AUTH_BACKEND unset", undefined, SECRET],
		["AUTH_BACKEND=supabase", "supabase", SECRET],
		["secret unset", "cognito", undefined],
		["secret shorter than 32 bytes", "cognito", "x".repeat(31)],
	])("dark (%s): 404, body unread, no store", async (_label, backend, secret) => {
		vi.stubEnv("AUTH_BACKEND", backend);
		vi.stubEnv("COGNITO_IDENTITY_HMAC_SECRET", secret);
		const request = post(GOLDEN_BODY);
		const response = await POST(request);
		expect(response.status).toBe(404);
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(await response.text()).toBe("");
		expect(request.bodyUsed).toBe(false);
		expect(createAuthIdentityStoreMock).not.toHaveBeenCalled();
		expect(createAdminClientMock).not.toHaveBeenCalled();
	});

	it("golden vector → 200 with no-store; the service-role store is injected", async () => {
		const uid = randomUUID();
		store.findUserByEmail.mockResolvedValue({
			id: uid,
			encryptedPassword: `$2a$10$${"c".repeat(53)}`,
			emailConfirmedAt: "2026-01-01T00:00:00+00:00",
			bannedUntil: null,
			deletedAt: null,
			userMetadata: { first_name: "Ada" },
		});
		const response = await POST(
			post(GOLDEN_BODY, {
				"x-sb-identity-timestamp": "1700000000",
				"x-sb-identity-signature": GOLDEN_SIGNATURE,
			}),
		);
		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(response.headers.get("content-type")).toContain("application/json");
		expect(await response.json()).toEqual({ ok: true, uid, firstName: "Ada" });
		expect(createAuthIdentityStoreMock).toHaveBeenCalledWith(adminClient);
		expect(store.findUserByEmail).toHaveBeenCalledWith("operator@example.test");
	});

	it("401 for a bad signature; 401 for stale timestamps; no store call", async () => {
		const bad = await POST(
			post(GOLDEN_BODY, {
				"x-sb-identity-timestamp": "1700000000",
				"x-sb-identity-signature": `v1=${"0".repeat(64)}`,
			}),
		);
		expect(bad.status).toBe(401);
		expect(bad.headers.get("cache-control")).toBe("no-store");
		const stale = await POST(
			post(GOLDEN_BODY, {
				"x-sb-identity-timestamp": "1699999000",
				"x-sb-identity-signature": sign("1699999000", GOLDEN_BODY),
			}),
		);
		expect(stale.status).toBe(401);
		expect(store.findUserByEmail).not.toHaveBeenCalled();
	});

	it("413 for a body over 4 KB (signed or not); no store call", async () => {
		const big = JSON.stringify({
			op: "lookup",
			email: "operator@example.test",
			pad: "x".repeat(4100),
		});
		const response = await POST(post(big));
		expect(response.status).toBe(413);
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(await response.json()).toEqual({
			ok: false,
			error: "payload_too_large",
		});
		expect(store.findUserByEmail).not.toHaveBeenCalled();
	});

	it("400 for a signed unknown op", async () => {
		const response = await POST(
			post(JSON.stringify({ op: "drop", email: "a@example.test" })),
		);
		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({ ok: false, error: "bad_request" });
	});

	it("migrate: identical 200 {ok:false} for unknown user and wrong password; nothing sensitive logged", async () => {
		const logged: string[] = [];
		for (const method of ["info", "log", "warn", "error", "debug"] as const) {
			vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
				logged.push(args.map(String).join(" "));
			});
		}
		const body = JSON.stringify({
			op: "migrate",
			email: "operator@example.test",
			password: "fixture-pw-wrong",
		});
		const unknown = await POST(post(body));
		store.findUserByEmail.mockResolvedValue({
			id: randomUUID(),
			// bcrypt of a different throwaway string: the compare fails
			encryptedPassword:
				"$2b$04$9mNNNLJhpbIqHB1ccYRjI.pLlUxFwyRFQRVnNz9qVbIUzzGJ2cdXK",
			emailConfirmedAt: "2026-01-01T00:00:00+00:00",
			bannedUntil: null,
			deletedAt: null,
			userMetadata: null,
		});
		const wrong = await POST(post(body));
		expect([unknown.status, wrong.status]).toEqual([200, 200]);
		expect(await unknown.text()).toBe(await wrong.text());
		expect(logged).toHaveLength(2);
		for (const line of logged) {
			expect(line).not.toContain("operator@example.test");
			expect(line).not.toContain("fixture-pw-wrong");
			expect(line).not.toContain("$2b$");
		}
	});
});
