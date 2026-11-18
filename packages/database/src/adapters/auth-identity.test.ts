import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createProvenanceChecker } from "./__tests__/rpc-client-provenance";
import {
	AuthIdentityStoreError,
	createAuthIdentityStore,
} from "./auth-identity";

const EMAIL = "operator@example.test";
const HASH = `$2a$10$${"b".repeat(53)}`;

const fakeClient = (result: { data: unknown; error: unknown }) => {
	const rpc = vi.fn(
		async (_fn: string, _args: Record<string, unknown>) => result,
	);
	// only .rpc is used by the adapter
	return { client: { rpc } as never, rpc };
};

describe("createAuthIdentityStore (BORD-1112)", () => {
	it("findUserByEmail calls sb12_auth_user_by_email and maps the row", async () => {
		const id = randomUUID();
		const { client, rpc } = fakeClient({
			data: [
				{
					id,
					encrypted_password: HASH,
					email_confirmed_at: "2026-01-02T03:04:05.123456+00:00",
					raw_user_meta_data: { first_name: "Ada" },
					banned_until: null,
					deleted_at: null,
				},
			],
			error: null,
		});
		const row = await createAuthIdentityStore(client).findUserByEmail(EMAIL);
		expect(rpc).toHaveBeenCalledWith("sb12_auth_user_by_email", {
			p_email: EMAIL,
		});
		expect(row).toEqual({
			id,
			encryptedPassword: HASH,
			emailConfirmedAt: "2026-01-02T03:04:05.123456+00:00",
			bannedUntil: null,
			deletedAt: null,
			userMetadata: { first_name: "Ada" },
		});
	});

	it("no row → null; more than one row or a non-UUID id → store error", async () => {
		expect(
			await createAuthIdentityStore(
				fakeClient({ data: [], error: null }).client,
			).findUserByEmail(EMAIL),
		).toBeNull();
		for (const data of [
			[{ id: randomUUID() }, { id: randomUUID() }],
			[{ id: "not-a-uuid" }],
			{ id: randomUUID() },
		]) {
			await expect(
				createAuthIdentityStore(
					fakeClient({ data, error: null }).client,
				).findUserByEmail(EMAIL),
			).rejects.toThrow("auth_identity_lookup_failed");
		}
	});

	it("PostgREST errors become a fixed message with the code only (no email, no detail)", async () => {
		const { client } = fakeClient({
			data: null,
			error: {
				code: "42501",
				message: `permission denied for function, input ${EMAIL}`,
			},
		});
		let failure: unknown;
		try {
			await createAuthIdentityStore(client).findUserByEmail(EMAIL);
		} catch (error) {
			failure = error;
		}
		expect(failure).toBeInstanceOf(AuthIdentityStoreError);
		const { message, code } = failure as AuthIdentityStoreError;
		expect(message).toBe("auth_identity_lookup_failed");
		expect(code).toBe("42501");
		expect(`${message} ${JSON.stringify(failure)}`).not.toContain(EMAIL);
	});

	it("provisionUser passes p_id/p_email/p_meta and accepts only the three statuses", async () => {
		const uid = randomUUID();
		for (const status of ["created", "exists", "conflict"]) {
			const { client, rpc } = fakeClient({ data: status, error: null });
			expect(
				await createAuthIdentityStore(client).provisionUser({
					uid,
					email: EMAIL,
					metadata: { first_name: "Ada" },
				}),
			).toBe(status);
			expect(rpc).toHaveBeenCalledWith("sb12_auth_provision_user", {
				p_id: uid,
				p_email: EMAIL,
				p_meta: { first_name: "Ada" },
			});
		}
		await expect(
			createAuthIdentityStore(
				fakeClient({ data: "updated", error: null }).client,
			).provisionUser({ uid, email: EMAIL, metadata: {} }),
		).rejects.toThrow("auth_identity_provision_failed");
	});

	it("getUserProfile maps the profile row (no hash column exists to map)", async () => {
		const id = randomUUID();
		const { client, rpc } = fakeClient({
			data: [
				{
					id,
					email: EMAIL,
					raw_user_meta_data: null,
					email_confirmed_at: null,
					created_at: "2026-01-01T00:00:00+00:00",
				},
			],
			error: null,
		});
		expect(await createAuthIdentityStore(client).getUserProfile(id)).toEqual({
			id,
			email: EMAIL,
			userMetadata: null,
			emailConfirmedAt: null,
			createdAt: "2026-01-01T00:00:00+00:00",
		});
		expect(rpc).toHaveBeenCalledWith("sb12_auth_user_profile", { p_id: id });
	});
});

describe("sb12_auth_* RPCs are only called through the service-role client (AST)", () => {
	const repoRoot = join(process.cwd(), "../..");
	const SKIP = new Set([
		"node_modules",
		".next",
		".turbo",
		"dist",
		"build",
		"coverage",
		".git",
		"__tests__",
		// harness suites call the RPCs with a local service_role JWT client on purpose
		"pg-tests",
	]);
	const list = (dir: string): string[] =>
		readdirSync(dir).flatMap((entry) => {
			if (SKIP.has(entry)) return [];
			const full = join(dir, entry);
			if (statSync(full).isDirectory()) return list(full);
			return /\.(ts|tsx|js|jsx|mjs|cjs)$/.test(entry) &&
				!/\.(test|spec)\.[cm]?[jt]sx?$/.test(entry)
				? [full]
				: [];
		});

	it("every call site uses createAdminClient() (the route passes it explicitly)", () => {
		const files = ["apps", "packages", "scripts"]
			.flatMap((dir) => list(join(repoRoot, dir)))
			.map((path) => ({
				path: relative(repoRoot, path),
				text: readFileSync(path, "utf8"),
			}));
		const sites = createProvenanceChecker(files).findRpcCallSites([
			"sb12_auth_user_by_email",
			"sb12_auth_provision_user",
			"sb12_auth_user_profile",
		]);
		const violations = sites.filter((site) => !site.admin);
		expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);
		expect(sites.map((site) => `${site.path} ${site.rpc}`).sort()).toEqual([
			"packages/database/src/adapters/auth-identity.ts sb12_auth_provision_user",
			"packages/database/src/adapters/auth-identity.ts sb12_auth_user_by_email",
			"packages/database/src/adapters/auth-identity.ts sb12_auth_user_profile",
		]);
	});
});
