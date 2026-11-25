/**
 * BORD-1112 (ADR §3.7): the store port of the identity endpoint. `@repo/database`
 * implements it (`createAuthIdentityStore`, service-role supabase-js over the
 * sb12_auth_* functions); the route injects it, tests inject fakes.
 */
export type IdentityUserRow = {
	readonly id: string;
	/** bcrypt hash or null. Server-side only: never in a response or a log. */
	readonly encryptedPassword: string | null;
	readonly emailConfirmedAt: string | null;
	readonly bannedUntil: string | null;
	readonly deletedAt: string | null;
	readonly userMetadata: Readonly<Record<string, unknown>> | null;
};

export type IdentityProvisionStatus = "created" | "exists" | "conflict";

/** The auth.users row with an id. The handler only needs to know that it exists. */
export type IdentityUserProfile = {
	readonly id: string;
};

export type IdentityProvisionInput = {
	readonly uid: string;
	readonly email: string;
	readonly metadata: Readonly<{
		first_name?: string;
		last_name?: string;
		full_name?: string;
	}>;
};

export interface IdentityStore {
	/** The non-SSO auth.users row for this email (case-insensitive), or null. */
	findUserByEmail(email: string): Promise<IdentityUserRow | null>;
	/**
	 * The auth.users row with this id, of any kind (SSO, unconfirmed, deleted), or null.
	 * signup-check uses it so that a sign-up never claims an existing uid.
	 */
	getUserProfile(id: string): Promise<IdentityUserProfile | null>;
	/**
	 * Idempotent insert of a Cognito-native user. "exists" only when the id is already
	 * present with the same email; "conflict" when the id has another email or the email
	 * belongs to another id.
	 */
	provisionUser(
		input: IdentityProvisionInput,
	): Promise<IdentityProvisionStatus>;
}
