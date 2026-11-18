// Identity endpoint client (ADR impl/adr/auth.md §3.7): HMAC headers, shared
// golden vector with PR D, timeout, secret cache, response validation.
import { afterEach, describe, expect, test, vi } from "vitest";
import { GENERIC_ERROR_MESSAGE, IDENTITY_TIMEOUT_MS } from "../src/handler";
import { signIdentityRequest } from "../src/hmac";
import { parseIdentitySecret } from "../src/secret";
import { LEGACY_UID, migrationEvent, NEW_UID, preSignUpEvent } from "./events";
import {
	createHarness,
	GOLDEN_SECRET,
	hangUntilAborted,
	IDENTITY_ENDPOINT,
	jsonResponse,
	SECRET_ARN,
} from "./harness";

// Shared contract (impl/adr/auth-tasks.md "Common rules"); PR D tests the same.
const GOLDEN_BODY = '{"op":"lookup","email":"operator@example.test"}';
const GOLDEN_HEADER =
	"v1=5bf8317c4ba4d94d7323af3a76c9d0dae889f0a14c713888d763d3ad20c4afcb";

afterEach(() => {
	vi.useRealTimers();
});

describe("HMAC signing", () => {
	test("matches the shared golden vector", () => {
		expect(signIdentityRequest(GOLDEN_SECRET, 1_700_000_000, GOLDEN_BODY)).toBe(
			GOLDEN_HEADER,
		);
	});

	test("a forgot-password lookup sends exactly the golden request", async () => {
		const h = createHarness({
			reply: () => jsonResponse({ ok: true, uid: LEGACY_UID }),
		});
		await h.handler(migrationEvent("UserMigration_ForgotPassword"));

		expect(h.calls).toHaveLength(1);
		const [call] = h.calls;
		expect(call.url).toBe(IDENTITY_ENDPOINT);
		expect(call.method).toBe("POST");
		expect(call.redirect).toBe("error");
		expect(call.body).toBe(GOLDEN_BODY);
		expect(call.headers).toEqual({
			"content-type": "application/json",
			"x-sb-identity-timestamp": "1700000000",
			"x-sb-identity-signature": GOLDEN_HEADER,
		});
		expect(h.secretLoads).toEqual([SECRET_ARN]);
	});

	test("a sign-up check signs custom:uid into the body (C-only vector, openssl)", async () => {
		const h = createHarness({
			reply: () => jsonResponse({ ok: true, allowed: true }),
		});
		await h.handler(preSignUpEvent("PreSignUp_SignUp"));

		expect(h.calls).toHaveLength(1);
		const [call] = h.calls;
		expect(call.body).toBe(
			`{"op":"signup-check","email":"operator@example.test","uid":"${NEW_UID}"}`,
		);
		// printf '%s' "1700000000.<body>" | openssl dgst -sha256 -hmac <GOLDEN_SECRET>
		expect(call.headers).toEqual({
			"content-type": "application/json",
			"x-sb-identity-timestamp": "1700000000",
			"x-sb-identity-signature":
				"v1=b44d584a1e279a13b59033101334c4f0c0076f66e30a79c1ee0c6eff2e6f5d1e",
		});
	});

	test("adds x-vercel-protection-bypass only when the secret has one", async () => {
		const h = createHarness({
			secretJson: JSON.stringify({
				hmacSecret: GOLDEN_SECRET,
				vercelProtectionBypass: "fixture-bypass-value",
			}),
			reply: () => jsonResponse({ ok: true, uid: LEGACY_UID }),
		});
		await h.handler(migrationEvent("UserMigration_ForgotPassword"));
		expect(h.calls[0].headers["x-vercel-protection-bypass"]).toBe(
			"fixture-bypass-value",
		);
	});
});

describe("timeouts and failures", () => {
	test(`aborts after ${IDENTITY_TIMEOUT_MS} ms and fails closed`, async () => {
		vi.useFakeTimers();
		const h = createHarness({ reply: hangUntilAborted });
		const result = h.handler(migrationEvent("UserMigration_Authentication"));
		const settled = expect(result).rejects.toThrow(GENERIC_ERROR_MESSAGE);

		await vi.advanceTimersByTimeAsync(IDENTITY_TIMEOUT_MS - 1);
		expect(h.calls[0].signal?.aborted).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		await settled;

		expect(IDENTITY_TIMEOUT_MS).toBe(3_500);
		expect(h.calls[0].signal?.aborted).toBe(true);
		expect(h.logs).toEqual([
			'{"triggerSource":"UserMigration_Authentication","outcome":"timeout"}',
		]);
	});

	test("a slow secret load counts against the same deadline", async () => {
		vi.useFakeTimers();
		const h = createHarness({ loadSecret: () => new Promise(() => {}) });
		const settled = expect(
			h.handler(migrationEvent("UserMigration_Authentication")),
		).rejects.toThrow(GENERIC_ERROR_MESSAGE);
		await vi.advanceTimersByTimeAsync(IDENTITY_TIMEOUT_MS);
		await settled;
		expect(h.calls).toHaveLength(0);
		expect(h.logs).toEqual([
			'{"triggerSource":"UserMigration_Authentication","outcome":"timeout"}',
		]);
	});

	test.each([
		["HTTP 500", () => new Response("upstream", { status: 500 })],
		["HTTP 404 (endpoint dark)", () => new Response("", { status: 404 })],
		["HTTP 302", () => new Response("", { status: 302 })],
		["invalid JSON", () => new Response("{nope", { status: 200 })],
		["JSON without ok", () => jsonResponse({ uid: LEGACY_UID })],
		["network error", () => Promise.reject(new TypeError("fetch failed"))],
	])("%s → the one generic error", async (_label, reply) => {
		const h = createHarness({ reply });
		await expect(
			h.handler(migrationEvent("UserMigration_ForgotPassword")),
		).rejects.toThrow(new Error(GENERIC_ERROR_MESSAGE));
	});

	test("the secret is cached per container and reloaded after a 401", async () => {
		const statuses = [200, 401, 200, 200];
		const h = createHarness({
			reply: () => {
				const status = statuses.shift() ?? 200;
				return status === 200
					? jsonResponse({ ok: true, uid: LEGACY_UID })
					: new Response("", { status });
			},
		});
		const run = () => h.handler(migrationEvent("UserMigration_ForgotPassword"));
		await run();
		await expect(run()).rejects.toThrow(GENERIC_ERROR_MESSAGE);
		await run();
		await run();
		expect(h.secretLoads).toEqual([SECRET_ARN, SECRET_ARN]);
		expect(h.logs.map((line) => JSON.parse(line).outcome)).toEqual([
			"migrated",
			"unauthorized",
			"migrated",
			"migrated",
		]);
	});
});

describe("identity secret", () => {
	test("parses the Secrets Manager JSON", () => {
		expect(
			parseIdentitySecret(JSON.stringify({ hmacSecret: GOLDEN_SECRET })),
		).toEqual({ hmacSecret: GOLDEN_SECRET });
	});

	test.each([
		["not JSON", "hmacSecret"],
		["missing hmacSecret", JSON.stringify({ other: GOLDEN_SECRET })],
		["shorter than 32 bytes", JSON.stringify({ hmacSecret: "too-short" })],
		["non-string", JSON.stringify({ hmacSecret: 12345 })],
	])("rejects %s without echoing the value", (_label, raw) => {
		const error = (() => {
			try {
				parseIdentitySecret(raw);
			} catch (caught) {
				return caught as Error;
			}
		})();
		expect(error).toBeInstanceOf(Error);
		expect(error?.message).not.toMatch(/too-short|hmac-secret|12345/);
	});

	test("an invalid secret fails closed with the generic error", async () => {
		const h = createHarness({ secretJson: '{"hmacSecret":"short"}' });
		await expect(
			h.handler(migrationEvent("UserMigration_ForgotPassword")),
		).rejects.toThrow(GENERIC_ERROR_MESSAGE);
		expect(h.calls).toHaveLength(0);
		expect(JSON.parse(h.logs[0]).outcome).toBe("config_error");
	});
});
