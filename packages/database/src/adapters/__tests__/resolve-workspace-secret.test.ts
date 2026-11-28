// v0.18.210: resolveWorkspaceSecretInSupabase runs on every Meta webhook POST
// (signing secret) and GET verify. It read the full workspaces row first and
// only then the secret. The workspace read is now an id-only existence check.
// - An id from the request (default; `?w=`, route params, sessions) is checked
//   first, as before: a missing workspace never reaches the secret store,
//   where the KMS backend audits every read and a self-hosted env fallback
//   would be cached under the bogus id.
// - An id read from a routing row (`workspaceIdFromRow`) is checked in the
//   same wave as the secret read; a missing workspace still throws first.
// Synthetic ids only.
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Database } from "../../../types";
import { resolveWorkspaceSecretInSupabase } from "../channels";

const { readWorkspaceSecret } = vi.hoisted(() => ({
	readWorkspaceSecret: vi.fn(),
}));
vi.mock("../../vault-store", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../vault-store")>()),
	readWorkspaceSecret,
}));

const WS = "0b9c1d2e-3f40-4a5b-8c6d-7e8f90a1b2c3";
const MISSING = { data: null, error: { message: "no rows", code: "PGRST116" } };
const FOUND = { data: { id: WS }, error: null };

type WorkspaceRead = { data: { id: string } | null; error: unknown };

/** A workspaces read the test settles by hand; records each query. */
const fakeAdmin = () => {
	const reads: Array<{ table: string; columns: string; eq: unknown[] }> = [];
	let settle: (value: WorkspaceRead) => void = () => undefined;
	const pending = new Promise<WorkspaceRead>((resolve) => {
		settle = resolve;
	});
	const admin = {
		from: (table: string) => {
			const read = { table, columns: "", eq: [] as unknown[] };
			reads.push(read);
			const query = {
				select: (columns: string) => {
					read.columns = columns;
					return query;
				},
				eq: (column: string, value: unknown) => {
					read.eq.push([column, value]);
					return query;
				},
				single: () => pending,
				maybeSingle: () => pending,
			};
			return query;
		},
	} as unknown as SupabaseClient<Database>;
	return { admin, reads, settle };
};

const resolve = (admin: SupabaseClient<Database>, workspaceIdFromRow?: true) =>
	resolveWorkspaceSecretInSupabase(admin, {
		workspaceId: WS,
		kind: "webhook-signing-secret",
		fallbackValue: "env-fallback",
		workspaceIdFromRow,
	});

const flush = async () => {
	for (let hop = 0; hop < 5; hop += 1) await Promise.resolve();
};

afterEach(() => {
	readWorkspaceSecret.mockReset();
});

describe("resolveWorkspaceSecretInSupabase, request-supplied id (default)", () => {
	it("reads the secret only after the workspace check returns", async () => {
		readWorkspaceSecret.mockResolvedValue("tenant-signing-value");
		const { admin, reads, settle } = fakeAdmin();

		const result = resolve(admin);
		await flush();
		expect(readWorkspaceSecret).not.toHaveBeenCalled();

		settle(FOUND);
		await expect(result).resolves.toBe("tenant-signing-value");
		expect(readWorkspaceSecret).toHaveBeenCalledWith({
			workspaceId: WS,
			kind: "webhook-signing-secret",
			fallbackValue: "env-fallback",
		});
		// One id-only workspaces read (was: id, slug, name, locale, timezone, metadata).
		expect(reads).toEqual([
			{ table: "workspaces", columns: "id", eq: [["id", WS]] },
		]);
	});

	it("a missing workspace throws the same TypeError and never reaches the secret store", async () => {
		readWorkspaceSecret.mockResolvedValue("env-fallback");
		const { admin, settle } = fakeAdmin();
		const result = resolve(admin);
		settle(MISSING);

		const error = await result.catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(TypeError);
		expect((error as Error).message).toBe(
			"Cannot read properties of null (reading 'id')",
		);
		expect(readWorkspaceSecret).not.toHaveBeenCalled();
	});

	it("an existing workspace surfaces the secret read's error or undefined, as before", async () => {
		readWorkspaceSecret.mockRejectedValueOnce(
			new Error("vault_secret_missing: synthetic"),
		);
		const first = fakeAdmin();
		const failed = resolve(first.admin);
		first.settle(FOUND);
		await expect(failed).rejects.toThrow("vault_secret_missing: synthetic");

		readWorkspaceSecret.mockResolvedValueOnce(undefined);
		const second = fakeAdmin();
		const empty = resolve(second.admin);
		second.settle(FOUND);
		await expect(empty).resolves.toBeUndefined();
	});
});

describe("resolveWorkspaceSecretInSupabase, id from a routing row", () => {
	it("starts the secret read without waiting for the workspace read (one wave)", async () => {
		readWorkspaceSecret.mockResolvedValue("tenant-signing-value");
		const { admin, reads, settle } = fakeAdmin();

		const result = resolve(admin, true);
		await Promise.resolve();
		// The workspace read is still pending.
		expect(readWorkspaceSecret).toHaveBeenCalledTimes(1);

		settle(FOUND);
		await expect(result).resolves.toBe("tenant-signing-value");
		expect(reads).toEqual([
			{ table: "workspaces", columns: "id", eq: [["id", WS]] },
		]);
	});

	it("a missing workspace still throws the same TypeError, even when the secret read answers", async () => {
		readWorkspaceSecret.mockResolvedValue("env-fallback");
		const { admin, settle } = fakeAdmin();
		const result = resolve(admin, true);
		settle(MISSING);

		const error = await result.catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(TypeError);
		expect((error as Error).message).toBe(
			"Cannot read properties of null (reading 'id')",
		);
	});

	it("a missing workspace wins over a failed secret read (no unhandled rejection)", async () => {
		readWorkspaceSecret.mockRejectedValue(
			new Error("vault_secret_missing: synthetic"),
		);
		const { admin, settle } = fakeAdmin();
		const result = resolve(admin, true);
		settle({ data: null, error: { message: "fetch failed" } });

		await expect(result).rejects.toBeInstanceOf(TypeError);
	});

	it("an existing workspace surfaces the secret read's error", async () => {
		readWorkspaceSecret.mockRejectedValue(
			new Error("vault_secret_missing: synthetic"),
		);
		const { admin, settle } = fakeAdmin();
		const result = resolve(admin, true);
		settle(FOUND);

		await expect(result).rejects.toThrow("vault_secret_missing: synthetic");
	});
});
