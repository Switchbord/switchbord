// BORD-1120: DELETE /api/v1/keys/[keyId] must authorize every request with a
// verified credential. Client-supplied x-workspace-id / x-actor-id headers
// must never authorize a revoke or hard delete.
//
// The middleware lets /api/v1/* skip the shared INTERNAL_API_KEY check, so
// this route is the only gate. The app's settings UI does not call it: it
// uses apps/app/app/api/settings/api-keys/[keyId] (session-checked, direct
// database call), covered by that route's own tests.

import type { ApiKey } from "@repo/domain";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { DELETE as deleteKey } from "../app/api/v1/keys/[keyId]/route";
import { middleware } from "../middleware";

const db = await import("@repo/database");

const WORKSPACE_A = "ws-a";
const WORKSPACE_B = "ws-b";
const INTERNAL_KEY = "test-internal-key";

const managementKey = (workspaceId: string): ApiKey => ({
	id: `key-mgmt-${workspaceId}`,
	keyPrefix: "test-prefix-a",
	workspaceId,
	name: "Management key",
	scope: "management",
	createdBy: "user-1",
	createdAt: "2026-01-01T00:00:00.000Z",
});

const revokedKey = (keyId: string, workspaceId: string): ApiKey => ({
	id: keyId,
	keyPrefix: "test-prefix-b",
	workspaceId,
	name: "Integration key",
	scope: "data_read",
	createdBy: "user-1",
	createdAt: "2026-01-01T00:00:00.000Z",
	revokedAt: "2026-01-02T00:00:00.000Z",
});

const forgedHeaders = {
	"x-workspace-id": WORKSPACE_B,
	"x-actor-id": "attacker",
};

const callDelete = (
	keyId: string,
	options: { readonly mode?: "delete"; readonly headers?: HeadersInit } = {},
) => {
	const url = new URL(`https://api.switchbord.ai/api/v1/keys/${keyId}`);
	if (options.mode) {
		url.searchParams.set("mode", options.mode);
	}
	return deleteKey(
		new Request(url, { method: "DELETE", headers: options.headers }),
		{ params: Promise.resolve({ keyId }) },
	);
};

const expectNoKeyMutation = () => {
	expect(db.revokeApiKey).not.toHaveBeenCalled();
	expect(db.deleteApiKey).not.toHaveBeenCalled();
};

beforeEach(() => {
	vi.mocked(db.validateApiKey).mockReset().mockResolvedValue(null);
	vi.mocked(db.revokeApiKey)
		.mockReset()
		.mockImplementation(async (keyId, workspaceId) =>
			revokedKey(keyId, workspaceId),
		);
	vi.mocked(db.deleteApiKey).mockReset().mockResolvedValue(undefined);
	vi.stubEnv("INTERNAL_API_KEY", INTERNAL_KEY);
});

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("DELETE /api/v1/keys/[keyId] without a verified credential", () => {
	test("forged workspace/actor headers without a bearer token cannot revoke", async () => {
		const response = await callDelete("key-victim", {
			headers: forgedHeaders,
		});

		expect(response.status).toBe(401);
		expect(await response.json()).toEqual({ error: "missing_authorization" });
		expectNoKeyMutation();
	});

	test("forged workspace/actor headers without a bearer token cannot hard-delete", async () => {
		const response = await callDelete("key-victim", {
			mode: "delete",
			headers: forgedHeaders,
		});

		expect(response.status).toBe(401);
		expect(await response.json()).toEqual({ error: "missing_authorization" });
		expectNoKeyMutation();
	});

	test("a wrong internal key in x-api-key plus forged headers is rejected with 401", async () => {
		for (const mode of [undefined, "delete"] as const) {
			const response = await callDelete("key-victim", {
				mode,
				headers: { ...forgedHeaders, "x-api-key": "wrong-internal-key" },
			});

			expect(response.status).toBe(401);
		}
		expectNoKeyMutation();
	});

	test("the shared INTERNAL_API_KEY does not unlock the header path on the public route", async () => {
		for (const mode of [undefined, "delete"] as const) {
			const response = await callDelete("key-victim", {
				mode,
				headers: { ...forgedHeaders, "x-api-key": INTERNAL_KEY },
			});

			expect(response.status).toBe(401);
		}
		expectNoKeyMutation();
	});

	test("an unknown bearer token (e.g. a wrong internal key) is rejected before any mutation", async () => {
		const response = await callDelete("key-victim", {
			mode: "delete",
			headers: {
				...forgedHeaders,
				authorization: "Bearer wrong-internal-key",
			},
		});

		expect(response.status).toBe(403);
		expect(await response.json()).toEqual({
			error: "invalid_or_insufficient_key",
		});
		expect(db.validateApiKey).toHaveBeenCalledWith("wrong-internal-key");
		expectNoKeyMutation();
	});

	test("a non-management API key cannot revoke or delete", async () => {
		vi.mocked(db.validateApiKey).mockResolvedValue({
			...managementKey(WORKSPACE_A),
			scope: "data_write",
		});

		for (const mode of [undefined, "delete"] as const) {
			const response = await callDelete("key-1", {
				mode,
				headers: { authorization: "Bearer test-data-write-token" },
			});

			expect(response.status).toBe(403);
		}
		expectNoKeyMutation();
	});

	test("middleware lets /api/v1/keys through without INTERNAL_API_KEY, so the route is the only gate", async () => {
		const response = await middleware(
			new NextRequest("https://api.switchbord.ai/api/v1/keys/key-victim", {
				method: "DELETE",
				headers: forgedHeaders,
			}),
		);

		expect(response.status).toBe(200);
		expect(response.headers.get("x-middleware-next")).toBe("1");
	});
});

describe("DELETE /api/v1/keys/[keyId] with a management API key", () => {
	test("revokes a key in the caller's workspace", async () => {
		vi.mocked(db.validateApiKey).mockResolvedValue(managementKey(WORKSPACE_A));

		const response = await callDelete("key-1", {
			headers: { authorization: "Bearer test-management-token" },
		});

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			key: revokedKey("key-1", WORKSPACE_A),
		});
		expect(db.validateApiKey).toHaveBeenCalledWith("test-management-token");
		expect(db.revokeApiKey).toHaveBeenCalledWith("key-1", WORKSPACE_A);
		expect(db.deleteApiKey).not.toHaveBeenCalled();
	});

	test("hard-deletes a key in the caller's workspace with ?mode=delete", async () => {
		vi.mocked(db.validateApiKey).mockResolvedValue(managementKey(WORKSPACE_A));

		const response = await callDelete("key-1", {
			mode: "delete",
			headers: { authorization: "Bearer test-management-token" },
		});

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ deleted: true });
		expect(db.deleteApiKey).toHaveBeenCalledWith("key-1", WORKSPACE_A);
		expect(db.revokeApiKey).not.toHaveBeenCalled();
	});

	test("a workspace A key cannot touch workspace B's key, even with forged workspace headers", async () => {
		vi.mocked(db.validateApiKey).mockResolvedValue(managementKey(WORKSPACE_A));
		// Mirror the adapter: revoke is filtered by (id, workspace_id) and throws
		// when no row in the caller's workspace matches.
		vi.mocked(db.revokeApiKey).mockImplementation(
			async (keyId, workspaceId) => {
				if (workspaceId !== WORKSPACE_B) {
					throw new Error("Failed to revoke API key: not found");
				}
				return revokedKey(keyId, workspaceId);
			},
		);

		const revoke = await callDelete("key-of-b", {
			headers: {
				...forgedHeaders,
				authorization: "Bearer test-management-token",
			},
		});
		const hardDelete = await callDelete("key-of-b", {
			mode: "delete",
			headers: {
				...forgedHeaders,
				authorization: "Bearer test-management-token",
			},
		});

		expect(revoke.status).not.toBe(200);
		expect(db.revokeApiKey).toHaveBeenCalledTimes(1);
		expect(db.revokeApiKey).toHaveBeenCalledWith("key-of-b", WORKSPACE_A);
		expect(hardDelete.status).toBe(200);
		expect(db.deleteApiKey).toHaveBeenCalledTimes(1);
		expect(db.deleteApiKey).toHaveBeenCalledWith("key-of-b", WORKSPACE_A);
		for (const call of [
			...vi.mocked(db.revokeApiKey).mock.calls,
			...vi.mocked(db.deleteApiKey).mock.calls,
		]) {
			expect(call[1]).not.toBe(WORKSPACE_B);
		}
	});
});
