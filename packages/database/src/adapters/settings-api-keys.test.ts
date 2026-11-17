// BORD-1120: API-key revoke/delete are scoped to the caller's workspace at the
// data layer. A caller authenticated for workspace A must not be able to
// revoke or hard-delete a key that belongs to workspace B, whatever key id it
// sends. The fake client below applies the same (column = value) filters a
// PostgREST update/delete would, so dropping the workspace filter in the
// adapter makes these tests fail.

import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "../../types";

const writeAuditLogMock = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock("./messages", () => ({
	writeAuditLogInSupabase: writeAuditLogMock,
}));

import {
	type ApiKeyRow,
	deleteApiKeyFromSupabase,
	revokeApiKeyInSupabase,
} from "./settings";

type Filter = readonly [column: string, value: unknown];

const createFakeAdmin = (rows: ApiKeyRow[]) => {
	const from = (table: string) => {
		if (table !== "api_keys") {
			throw new Error(`unexpected table ${table}`);
		}
		const filters: Filter[] = [];
		let operation:
			| { readonly kind: "update"; readonly values: Partial<ApiKeyRow> }
			| { readonly kind: "delete" }
			| undefined;

		const execute = (single: boolean) => {
			const hits = rows.filter((row) =>
				filters.every(
					([column, value]) =>
						(row as unknown as Record<string, unknown>)[column] === value,
				),
			);
			if (operation?.kind === "update") {
				for (const row of hits) {
					Object.assign(row, operation.values);
				}
			}
			if (operation?.kind === "delete") {
				for (const row of hits) {
					rows.splice(rows.indexOf(row), 1);
				}
			}
			if (!single) {
				return { data: hits.map((row) => ({ ...row })), error: null };
			}
			return hits.length === 1
				? { data: { ...hits[0] }, error: null }
				: {
						data: null,
						error: new Error(
							"JSON object requested, multiple (or no) rows returned",
						),
					};
		};

		const builder = {
			update(values: Partial<ApiKeyRow>) {
				operation = { kind: "update", values };
				return builder;
			},
			delete() {
				operation = { kind: "delete" };
				return builder;
			},
			eq(column: string, value: unknown) {
				filters.push([column, value]);
				return builder;
			},
			select() {
				return builder;
			},
			single() {
				return Promise.resolve(execute(true));
			},
			// biome-ignore lint/suspicious/noThenProperty: mimics PostgREST's awaitable query builder
			then<T>(
				onFulfilled: (value: ReturnType<typeof execute>) => T,
				onRejected?: (reason: unknown) => T,
			) {
				return Promise.resolve(execute(false)).then(onFulfilled, onRejected);
			},
		};
		return builder;
	};

	return { from } as unknown as SupabaseClient<Database>;
};

const keyRow = (id: string, workspaceId: string): ApiKeyRow => ({
	id,
	workspace_id: workspaceId,
	name: "Integration key",
	key_prefix: "test-prefix-a",
	key_hash: "hash",
	scope: "data_read",
	last_used_at: null,
	expires_at: null,
	revoked_at: null,
	created_at: "2026-01-01T00:00:00.000Z",
	created_by: "user-1",
});

describe("API key revoke/delete workspace scoping", () => {
	let rows: ApiKeyRow[];

	beforeEach(() => {
		writeAuditLogMock.mockClear();
		rows = [keyRow("key-a", "ws-a"), keyRow("key-b", "ws-b")];
	});

	it("does not revoke another workspace's key", async () => {
		const admin = createFakeAdmin(rows);

		await expect(
			revokeApiKeyInSupabase(admin, "key-b", "ws-a"),
		).rejects.toThrow(/Failed to revoke API key/);

		expect(rows.find((row) => row.id === "key-b")?.revoked_at).toBeNull();
		expect(writeAuditLogMock).not.toHaveBeenCalled();
	});

	it("does not hard-delete another workspace's key", async () => {
		const admin = createFakeAdmin(rows);

		await deleteApiKeyFromSupabase(admin, "key-b", "ws-a");

		expect(rows.map((row) => row.id)).toEqual(["key-a", "key-b"]);
	});

	it("revokes a key in the caller's own workspace and audits it", async () => {
		const admin = createFakeAdmin(rows);

		const revoked = await revokeApiKeyInSupabase(admin, "key-b", "ws-b");

		expect(revoked.id).toBe("key-b");
		expect(revoked.workspaceId).toBe("ws-b");
		expect(revoked.revokedAt).toEqual(expect.any(String));
		expect(rows.find((row) => row.id === "key-a")?.revoked_at).toBeNull();
		expect(writeAuditLogMock).toHaveBeenCalledWith(
			admin,
			expect.objectContaining({
				workspaceId: "ws-b",
				action: "api_key.revoke",
				resourceId: "key-b",
			}),
		);
	});

	it("hard-deletes a key in the caller's own workspace only", async () => {
		const admin = createFakeAdmin(rows);

		await deleteApiKeyFromSupabase(admin, "key-b", "ws-b");

		expect(rows.map((row) => row.id)).toEqual(["key-a"]);
	});
});
