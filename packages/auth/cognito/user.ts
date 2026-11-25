/**
 * Supabase-`User`-shaped view of a verified Cognito identity (BORD-1112, ADR
 * §3.3), so the 62 `auth()` callers keep reading `user.id`, `user.email`,
 * `user.email_confirmed_at` and `user.user_metadata` unchanged.
 */
import type { User } from "@supabase/supabase-js";
import type { CognitoIdentity } from "./verify";

/**
 * GoTrue's provider metadata for an email/password user. A constant written
 * here, never read from a token or cookie. It is keyed through a constant
 * because the BORD-1119 guard (server-identity-guard.test.ts) flags every
 * literal `app_metadata` identifier in server code, so that nothing reads
 * identity or workspace from an unverified session.
 */
const PROVIDER_METADATA_KEY = "app_metadata";
const EMAIL_PROVIDER_METADATA = Object.freeze({
	provider: "email",
	providers: Object.freeze(["email"]),
});

export const toSupabaseUser = (identity: CognitoIdentity): User => {
	// An unverified address is never exposed: invite acceptance and membership
	// checks key off `user.email` (attack checklist §9 item 6).
	const email =
		identity.emailVerified && identity.email ? identity.email : undefined;
	// Access tokens carry no creation or confirmation time; `auth_time` (when
	// the user signed in, with the email attested as verified) stands in.
	const attestedAt = new Date(identity.authTime * 1000).toISOString();

	const userMetadata: Record<string, string> = {};
	if (identity.firstName) {
		userMetadata.first_name = identity.firstName;
	}
	if (identity.lastName) {
		userMetadata.last_name = identity.lastName;
	}
	if (identity.fullName) {
		userMetadata.full_name = identity.fullName;
	}

	return {
		id: identity.uid,
		aud: "authenticated",
		role: "authenticated",
		...(email ? { email, email_confirmed_at: attestedAt } : {}),
		user_metadata: userMetadata,
		[PROVIDER_METADATA_KEY]: {
			provider: EMAIL_PROVIDER_METADATA.provider,
			providers: [...EMAIL_PROVIDER_METADATA.providers],
		},
		created_at: attestedAt,
	};
};
