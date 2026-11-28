/**
 * The browser Supabase client must not load `keys()` (createEnv + zod): it is
 * reached from the root layout, so zod (~264 KB raw) shipped to every route.
 * It reads the inlined NEXT_PUBLIC_* values directly, with keys()'s defaults
 * and checks.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keys, resolveSupabasePublicKey } from "./keys";
import {
	DEFAULT_SUPABASE_PUBLISHABLE_KEY,
	DEFAULT_SUPABASE_URL,
	readBrowserSupabaseConfig,
} from "./public-env";

const { createBrowserClientMock, importedFromClient } = vi.hoisted(() => ({
	createBrowserClientMock: vi.fn((url: string, key: string) => ({ url, key })),
	importedFromClient: new Set<string>(),
}));

vi.mock("@supabase/ssr", () => ({
	createBrowserClient: createBrowserClientMock,
}));
// The user button pulls in server actions; it is not under test here.
vi.mock("./components/user-button", () => ({ UserButton: () => null }));

const SUPABASE_URL = "https://client-test.supabase.test";
const PUBLISHABLE_KEY = "sb_publishable_client_test";
const ANON_KEY = "anon-client-test";

const ENV_NAMES = [
	"NEXT_PUBLIC_SUPABASE_URL",
	"NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
	"NEXT_PUBLIC_SUPABASE_ANON_KEY",
] as const;

// Fresh module per test: client.ts caches its client in module scope.
const loadClient = async () => {
	vi.resetModules();
	return import("./client");
};

beforeEach(() => {
	createBrowserClientMock.mockClear();
	importedFromClient.clear();
	for (const name of ENV_NAMES) {
		vi.stubEnv(name, undefined);
	}
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.doUnmock("zod");
	vi.doUnmock("@t3-oss/env-nextjs");
	vi.doUnmock("./keys");
});

describe("createBrowserSupabaseClient", () => {
	it("never loads zod, createEnv or keys()", async () => {
		for (const id of ["zod", "@t3-oss/env-nextjs", "./keys"]) {
			vi.doMock(id, () => {
				importedFromClient.add(id);
				throw new Error(`the browser client must not import ${id}`);
			});
		}
		vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", SUPABASE_URL);

		const { createBrowserSupabaseClient } = await loadClient();
		createBrowserSupabaseClient();

		expect([...importedFromClient]).toEqual([]);
		expect(createBrowserClientMock).toHaveBeenCalledTimes(1);
	});

	it("uses the inlined URL and publishable key, trimmed", async () => {
		vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", ` ${SUPABASE_URL} `);
		vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", ` ${PUBLISHABLE_KEY}\n`);
		vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", ANON_KEY);

		const { createBrowserSupabaseClient } = await loadClient();
		const client = createBrowserSupabaseClient();

		expect(createBrowserClientMock).toHaveBeenCalledWith(
			SUPABASE_URL,
			PUBLISHABLE_KEY,
		);
		// One client per page.
		expect(createBrowserSupabaseClient()).toBe(client);
		expect(createBrowserClientMock).toHaveBeenCalledTimes(1);
	});

	it("falls back to the anon key, then to the local defaults", async () => {
		vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", SUPABASE_URL);
		vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", ANON_KEY);
		(await loadClient()).createBrowserSupabaseClient();
		expect(createBrowserClientMock).toHaveBeenLastCalledWith(
			SUPABASE_URL,
			ANON_KEY,
		);

		vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", undefined);
		vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", undefined);
		(await loadClient()).createBrowserSupabaseClient();
		expect(createBrowserClientMock).toHaveBeenLastCalledWith(
			DEFAULT_SUPABASE_URL,
			DEFAULT_SUPABASE_PUBLISHABLE_KEY,
		);
	});

	it("throws a clear error naming the variable when a value is empty or invalid", async () => {
		vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "   ");
		await expect(
			loadClient().then((m) => m.createBrowserSupabaseClient()),
		).rejects.toThrow(/NEXT_PUBLIC_SUPABASE_URL is set but empty/);

		vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "not a url");
		await expect(
			loadClient().then((m) => m.createBrowserSupabaseClient()),
		).rejects.toThrow(/NEXT_PUBLIC_SUPABASE_URL is not a valid URL/);

		vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", SUPABASE_URL);
		vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "");
		await expect(
			loadClient().then((m) => m.createBrowserSupabaseClient()),
		).rejects.toThrow(/NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY is set but empty/);
		expect(createBrowserClientMock).not.toHaveBeenCalled();
	});
});

describe("readBrowserSupabaseConfig matches keys()", () => {
	const cases: Record<
		string,
		Partial<Record<(typeof ENV_NAMES)[number], string>>
	> = {
		"nothing set": {},
		"URL and publishable key": {
			NEXT_PUBLIC_SUPABASE_URL: SUPABASE_URL,
			NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE_KEY,
		},
		"anon key only, padded": {
			NEXT_PUBLIC_SUPABASE_URL: `${SUPABASE_URL}\n`,
			NEXT_PUBLIC_SUPABASE_ANON_KEY: ` ${ANON_KEY} `,
		},
		"both keys": {
			NEXT_PUBLIC_SUPABASE_URL: SUPABASE_URL,
			NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE_KEY,
			NEXT_PUBLIC_SUPABASE_ANON_KEY: ANON_KEY,
		},
	};

	it.each(Object.entries(cases))("%s", (_name, values) => {
		for (const [name, value] of Object.entries(values)) {
			vi.stubEnv(name, value);
		}
		const env = keys();
		expect(readBrowserSupabaseConfig()).toEqual({
			url: env.NEXT_PUBLIC_SUPABASE_URL,
			publicKey: resolveSupabasePublicKey(env),
		});
	});

	it.each([
		["NEXT_PUBLIC_SUPABASE_URL", "not a url"],
		["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", " "],
		["NEXT_PUBLIC_SUPABASE_ANON_KEY", ""],
	])("rejects %s=%j like keys() does", (name, value) => {
		vi.stubEnv(name, value);
		expect(() => keys()).toThrow();
		expect(() => readBrowserSupabaseConfig()).toThrow(name);
	});
});
