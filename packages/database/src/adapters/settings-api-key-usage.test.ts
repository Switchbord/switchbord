// validateApiKeyInSupabase records last_used_at. postgrest-js only sends a
// request when the builder's then() runs, so the fake below applies an
// update only then, like the real client: the old `void builder` never wrote.
// The write is throttled to once per API_KEY_LAST_USED_WRITE_INTERVAL_MS per
// key. Synthetic keys only.

import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "../../types";

vi.mock("./messages", () => ({
	writeAuditLogInSupabase: vi.fn(async () => undefined),
}));

import {
	API_KEY_LAST_USED_RETRY_BACKOFF_MS,
	API_KEY_LAST_USED_WRITE_INTERVAL_MS,
	type ApiKeyRow,
	hashApiKey,
	resetApiKeyLastUsedWrites,
	validateApiKeyInSupabase,
} from "./settings";

const FULL_KEY = `sk_live_${"0123456789abcdef".repeat(2)}`;
const NOW = Date.parse("2026-11-28T12:00:00.000Z");

const keyRow = (lastUsedAt: string | null): ApiKeyRow => ({
	id: "0d1e2f3a-4b5c-4d6e-8f7a-8b9c0d1e2f3a",
	workspace_id: "1e2f3a4b-5c6d-4e7f-9a8b-9c0d1e2f3a4b",
	name: "Integration key",
	key_prefix: FULL_KEY.slice(0, 16),
	key_hash: hashApiKey(FULL_KEY),
	scope: "data_read",
	last_used_at: lastUsedAt,
	expires_at: null,
	revoked_at: null,
	created_at: "2026-01-01T00:00:00.000Z",
	created_by: "user-1",
});

const createFakeAdmin = (
	rows: ApiKeyRow[],
	options: { readonly updateError?: string } = {},
) => {
	const sentUpdates: Array<Partial<ApiKeyRow>> = [];
	const from = (table: string) => {
		if (table !== "api_keys") throw new Error(`unexpected table ${table}`);
		const filters: Array<readonly [string, unknown]> = [];
		let patch: Partial<ApiKeyRow> | null = null;
		const execute = () => {
			const hits = rows.filter((row) =>
				filters.every(
					([column, value]) =>
						(row as unknown as Record<string, unknown>)[column] === value,
				),
			);
			if (patch) {
				sentUpdates.push(patch);
				if (options.updateError) {
					return { data: null, error: { message: options.updateError } };
				}
				for (const row of hits) Object.assign(row, patch);
				return { data: null, error: null };
			}
			return { data: hits.map((row) => ({ ...row })), error: null };
		};
		const builder = {
			select() {
				return builder;
			},
			update(values: Partial<ApiKeyRow>) {
				patch = values;
				return builder;
			},
			eq(column: string, value: unknown) {
				filters.push([column, value]);
				return builder;
			},
			// biome-ignore lint/suspicious/noThenProperty: mimics PostgREST's lazy, awaitable query builder
			then<T>(
				onFulfilled: (value: ReturnType<typeof execute>) => T,
				onRejected?: (reason: unknown) => T,
			) {
				return Promise.resolve().then(execute).then(onFulfilled, onRejected);
			},
		};
		return builder;
	};
	return {
		admin: { from } as unknown as SupabaseClient<Database>,
		sentUpdates,
	};
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
	resetApiKeyLastUsedWrites();
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(NOW);
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("validateApiKeyInSupabase last_used_at", () => {
	it("actually writes last_used_at for a key never used before", async () => {
		const rows = [keyRow(null)];
		const fake = createFakeAdmin(rows);

		const key = await validateApiKeyInSupabase(fake.admin, FULL_KEY);
		await flush();

		expect(key?.id).toBe(rows[0]?.id);
		// Before: 0 (the update builder was never then()-ed, so never sent).
		expect(fake.sentUpdates).toHaveLength(1);
		expect(rows[0]?.last_used_at).toBe(new Date(NOW).toISOString());
	});

	it("skips the write while the stored value is newer than the interval", async () => {
		const recent = new Date(
			NOW - API_KEY_LAST_USED_WRITE_INTERVAL_MS + 1_000,
		).toISOString();
		const fake = createFakeAdmin([keyRow(recent)]);

		await validateApiKeyInSupabase(fake.admin, FULL_KEY);
		await flush();

		expect(fake.sentUpdates).toHaveLength(0);
	});

	it("writes again once the stored value is older than the interval", async () => {
		const stale = new Date(
			NOW - API_KEY_LAST_USED_WRITE_INTERVAL_MS - 1_000,
		).toISOString();
		const fake = createFakeAdmin([keyRow(stale)]);

		await validateApiKeyInSupabase(fake.admin, FULL_KEY);
		await flush();

		expect(fake.sentUpdates).toHaveLength(1);
	});

	it("concurrent requests that read the same old value write once", async () => {
		const fake = createFakeAdmin([keyRow(null)]);

		const keys = await Promise.all(
			Array.from({ length: 20 }, () =>
				validateApiKeyInSupabase(fake.admin, FULL_KEY),
			),
		);
		await flush();

		expect(keys.every((key) => key !== null)).toBe(true);
		expect(fake.sentUpdates).toHaveLength(1);
	});

	it("a failed write is logged, does not fail the request, and is retried after the backoff", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const fake = createFakeAdmin([keyRow(null)], {
			updateError: "permission denied",
		});

		const first = await validateApiKeyInSupabase(fake.admin, FULL_KEY);
		await flush();
		expect(first).not.toBeNull();
		expect(warn).toHaveBeenCalledWith(
			"[api-keys] last_used_at update failed:",
			"permission denied",
		);

		// A persistent failure does not retry (and warn) on every request.
		for (let request = 0; request < 5; request += 1) {
			await validateApiKeyInSupabase(fake.admin, FULL_KEY);
		}
		await flush();
		expect(fake.sentUpdates).toHaveLength(1);
		expect(warn).toHaveBeenCalledTimes(1);

		vi.setSystemTime(NOW + API_KEY_LAST_USED_RETRY_BACKOFF_MS - 1);
		await validateApiKeyInSupabase(fake.admin, FULL_KEY);
		await flush();
		expect(fake.sentUpdates).toHaveLength(1);

		vi.setSystemTime(NOW + API_KEY_LAST_USED_RETRY_BACKOFF_MS);
		await validateApiKeyInSupabase(fake.admin, FULL_KEY);
		await flush();
		expect(fake.sentUpdates).toHaveLength(2);
		expect(warn).toHaveBeenCalledTimes(2);
	});
});
