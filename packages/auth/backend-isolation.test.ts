/**
 * BORD-1112 flag-off parity: with AUTH_BACKEND unset (or anything but
 * `cognito`) auth(), updateSession() and getSessionAccessToken() must not load
 * any Cognito module, fetch a JWKS, or read Cognito env. Production stays on
 * Supabase Auth byte-for-byte.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { updateSession } from "./proxy";
import { auth, getSessionAccessToken } from "./server";

const { evaluated } = vi.hoisted(() => ({ evaluated: [] as string[] }));

vi.mock("aws-jwt-verify", () => {
	evaluated.push("aws-jwt-verify");
	return {};
});
vi.mock("@aws-sdk/client-cognito-identity-provider", () => {
	evaluated.push("@aws-sdk/client-cognito-identity-provider");
	return {};
});
vi.mock("./cognito/config", () => {
	evaluated.push("cognito/config");
	return {};
});
vi.mock("./cognito/cookies", () => {
	evaluated.push("cognito/cookies");
	return {};
});
vi.mock("./cognito/client", () => {
	evaluated.push("cognito/client");
	return {};
});
vi.mock("./cognito/verify", () => {
	evaluated.push("cognito/verify");
	return {};
});
vi.mock("./cognito/tokens", () => {
	evaluated.push("cognito/tokens");
	return {};
});
vi.mock("./cognito/user", () => {
	evaluated.push("cognito/user");
	return {};
});
vi.mock("./cognito/session", () => {
	evaluated.push("cognito/session");
	return {
		resolveCognitoSession: async () => ({
			identity: null,
			accessToken: null,
			cookieWrites: [],
			degradedReason: null,
			outcome: "none",
		}),
	};
});

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
	cookies: async () => ({
		get: () => undefined,
		getAll: () => [],
		set: () => undefined,
	}),
}));
vi.mock("@supabase/ssr", () => ({
	createServerClient: () => ({
		auth: {
			getUser: async () => ({
				data: { user: { id: "supabase-user" } },
				error: null,
			}),
		},
	}),
}));

const PACKAGE_ROOT = path.dirname(fileURLToPath(import.meta.url));
const source = (file: string) =>
	readFileSync(path.join(PACKAGE_ROOT, file), "utf8");

/** A value (non-type) static import of a ./cognito module. */
const STATIC_COGNITO_IMPORT =
	/^\s*import\s+(?!type\b)[^;]*?from\s+["']\.\/cognito\//m;
const STATIC_AWS_IMPORT =
	/^\s*import\s+[^;]*?from\s+["'](?:aws-jwt-verify|@aws-sdk\/)/m;

const recordEnvReads = () => {
	const original = process.env;
	const reads = new Set<string>();
	process.env = new Proxy(original, {
		get(target, property, receiver) {
			if (typeof property === "string") {
				reads.add(property);
			}
			return Reflect.get(target, property, receiver);
		},
	});
	return {
		reads,
		restore: () => {
			process.env = original;
		},
	};
};

beforeEach(() => {
	vi.stubGlobal(
		"fetch",
		vi.fn(() => {
			throw new Error("network access is not allowed in this test");
		}),
	);
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

describe("AUTH_BACKEND off: nothing Cognito runs (BORD-1112)", () => {
	it("server.ts, proxy.ts and backend.ts never import Cognito code statically", () => {
		for (const file of ["server.ts", "proxy.ts", "backend.ts"]) {
			expect(source(file)).not.toMatch(STATIC_COGNITO_IMPORT);
			expect(source(file)).not.toMatch(STATIC_AWS_IMPORT);
		}
		expect(source("backend.ts")).not.toMatch(/^\s*import\s/m);
	});

	it("detects static Cognito imports (detector self-test)", () => {
		expect('import { verify } from "./cognito/verify";').toMatch(
			STATIC_COGNITO_IMPORT,
		);
		expect('import { CognitoJwtVerifier } from "aws-jwt-verify";').toMatch(
			STATIC_AWS_IMPORT,
		);
		expect('import type { CookieWrite } from "./cognito/cookies";').not.toMatch(
			STATIC_COGNITO_IMPORT,
		);
		expect('const m = await import("./cognito/session");').not.toMatch(
			STATIC_COGNITO_IMPORT,
		);
	});

	it.each([
		["unset", undefined],
		["supabase", "supabase"],
		["a typo", "cognitox"],
		["empty", ""],
	])("with AUTH_BACKEND %s: Supabase path, no Cognito module, JWKS fetch or env read", async (_label, value) => {
		if (value !== undefined) {
			vi.stubEnv("AUTH_BACKEND", value);
		}
		const env = recordEnvReads();
		try {
			await expect(auth()).resolves.toMatchObject({ userId: "supabase-user" });
			const result = await updateSession(
				new NextRequest(new URL("https://app.switchbord.test/inbox")),
			);
			expect(result.userId).toBe("supabase-user");
			await expect(getSessionAccessToken()).resolves.toBeNull();
		} finally {
			env.restore();
		}

		expect(evaluated).toEqual([]);
		expect(fetch).not.toHaveBeenCalled();
		expect(env.reads.has("AUTH_BACKEND")).toBe(true);
		expect([...env.reads].filter((name) => /COGNITO/i.test(name))).toEqual([]);
	});

	it("loads the Cognito session module only when AUTH_BACKEND=cognito (positive control)", async () => {
		vi.stubEnv("AUTH_BACKEND", "cognito");
		await expect(auth()).resolves.toEqual({ userId: null, user: null });
		expect(evaluated).toContain("cognito/session");
	});
});
