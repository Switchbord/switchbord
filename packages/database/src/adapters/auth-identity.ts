/**
 * BORD-1112 (AUTH wave 3, ADR §3.7): service-role store behind the Cognito identity
 * endpoint (`@repo/auth/identity`, route apps/app/app/api/internal/cognito/identity).
 *
 * Talks to three service_role-only SQL functions
 * (supabase/migrations/20261118200000_sb12_auth_identity_rpcs.sql) through supabase-js, so
 * it works unchanged against Supabase PostgREST or DATA's PostgREST bridge on Aurora.
 *
 * `findUserByEmail` returns the bcrypt hash to the server for one in-process compare. It
 * must never reach a response or a log; errors carry a fixed message and the PostgREST
 * error code only (no email, no hash).
 *
 * The functions are not in the generated Database types yet (they would poison the typed
 * client), so the calls go through a narrow `.rpc` signature and the rows are validated.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";

export type AuthIdentityUser = {
	readonly id: string;
	readonly encryptedPassword: string | null;
	readonly emailConfirmedAt: string | null;
	readonly bannedUntil: string | null;
	readonly deletedAt: string | null;
	readonly userMetadata: Readonly<Record<string, unknown>> | null;
};

export type AuthProvisionStatus = "created" | "exists" | "conflict";

export type AuthProvisionInput = {
	readonly uid: string;
	readonly email: string;
	readonly metadata: Readonly<{
		first_name?: string;
		last_name?: string;
		full_name?: string;
	}>;
};

export type AuthUserProfile = {
	readonly id: string;
	readonly email: string | null;
	readonly userMetadata: Readonly<Record<string, unknown>> | null;
	readonly emailConfirmedAt: string | null;
	readonly createdAt: string | null;
};

export type AuthIdentityStore = {
	findUserByEmail(email: string): Promise<AuthIdentityUser | null>;
	provisionUser(input: AuthProvisionInput): Promise<AuthProvisionStatus>;
	getUserProfile(id: string): Promise<AuthUserProfile | null>;
};

export class AuthIdentityStoreError extends Error {
	readonly code: string | null;
	constructor(operation: string, code?: string | null) {
		super(`auth_identity_${operation}_failed`);
		this.name = "AuthIdentityStoreError";
		this.code = code ?? null;
	}
}

type IdentityRpc = (
	fn:
		| "sb12_auth_user_by_email"
		| "sb12_auth_provision_user"
		| "sb12_auth_user_profile",
	args: Record<string, unknown>,
) => PromiseLike<{
	data: unknown;
	error: { code?: string | null } | null;
}>;

const UUID_RE =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PROVISION_STATUSES = new Set<string>(["created", "exists", "conflict"]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const textOrNull = (value: unknown): string | null =>
	typeof value === "string" ? value : null;

const metadataOrNull = (value: unknown): Record<string, unknown> | null =>
	isRecord(value) ? value : null;

/** 0 or 1 rows from a `returns table` function; anything else is a store error. */
const singleRow = (
	data: unknown,
	operation: string,
): Record<string, unknown> | null => {
	const rows = data ?? [];
	if (!Array.isArray(rows) || rows.length > 1) {
		throw new AuthIdentityStoreError(operation, "unexpected_shape");
	}
	const [row] = rows;
	if (row === undefined) return null;
	if (!isRecord(row) || typeof row.id !== "string" || !UUID_RE.test(row.id)) {
		throw new AuthIdentityStoreError(operation, "unexpected_shape");
	}
	return row;
};

/**
 * Pass `createAdminClient()` (service role). The client is explicit, not defaulted, so the
 * AST provenance test can prove every caller hands in the service-role client.
 */
export const createAuthIdentityStore = (
	client: SupabaseClient<Database>,
): AuthIdentityStore => {
	const rpc = client.rpc.bind(client) as unknown as IdentityRpc;

	return {
		findUserByEmail: async (email) => {
			const { data, error } = await rpc("sb12_auth_user_by_email", {
				p_email: email,
			});
			if (error) throw new AuthIdentityStoreError("lookup", error.code);
			const row = singleRow(data, "lookup");
			if (row === null) return null;
			return {
				id: row.id as string,
				encryptedPassword: textOrNull(row.encrypted_password),
				emailConfirmedAt: textOrNull(row.email_confirmed_at),
				bannedUntil: textOrNull(row.banned_until),
				deletedAt: textOrNull(row.deleted_at),
				userMetadata: metadataOrNull(row.raw_user_meta_data),
			};
		},

		provisionUser: async ({ uid, email, metadata }) => {
			const { data, error } = await rpc("sb12_auth_provision_user", {
				p_id: uid,
				p_email: email,
				p_meta: metadata,
			});
			if (error) throw new AuthIdentityStoreError("provision", error.code);
			if (typeof data !== "string" || !PROVISION_STATUSES.has(data)) {
				throw new AuthIdentityStoreError("provision", "unexpected_shape");
			}
			return data as AuthProvisionStatus;
		},

		getUserProfile: async (id) => {
			const { data, error } = await rpc("sb12_auth_user_profile", {
				p_id: id,
			});
			if (error) throw new AuthIdentityStoreError("profile", error.code);
			const row = singleRow(data, "profile");
			if (row === null) return null;
			return {
				id: row.id as string,
				email: textOrNull(row.email),
				userMetadata: metadataOrNull(row.raw_user_meta_data),
				emailConfirmedAt: textOrNull(row.email_confirmed_at),
				createdAt: textOrNull(row.created_at),
			};
		},
	};
};
