import { describe, expect, it } from "vitest";
import { TEST_COGNITO_SUB, TEST_EMAIL, TEST_UID } from "./test-fixtures";
import { toSupabaseUser } from "./user";
import type { CognitoIdentity } from "./verify";

const AUTH_TIME = 1_763_400_000;

const identity = (
	overrides: Partial<CognitoIdentity> = {},
): CognitoIdentity => ({
	uid: TEST_UID,
	sub: TEST_COGNITO_SUB,
	username: TEST_COGNITO_SUB,
	email: TEST_EMAIL,
	emailVerified: true,
	firstName: "Test",
	lastName: "Operator",
	fullName: "Test Operator",
	expiresAt: AUTH_TIME + 900,
	authTime: AUTH_TIME,
	...overrides,
});

describe("toSupabaseUser (ADR §3.3)", () => {
	it("shapes a verified identity like a GoTrue email user", () => {
		const attestedAt = new Date(AUTH_TIME * 1000).toISOString();
		expect(toSupabaseUser(identity())).toEqual({
			id: TEST_UID,
			aud: "authenticated",
			role: "authenticated",
			email: TEST_EMAIL,
			email_confirmed_at: attestedAt,
			user_metadata: {
				first_name: "Test",
				last_name: "Operator",
				full_name: "Test Operator",
			},
			app_metadata: { provider: "email", providers: ["email"] },
			created_at: attestedAt,
		});
	});

	it("uses the app uid as the id, never Cognito's sub", () => {
		const user = toSupabaseUser(identity());
		expect(user.id).toBe(TEST_UID);
		expect(JSON.stringify(user)).not.toContain(TEST_COGNITO_SUB);
	});

	it("hides an unverified email (invite takeover guard)", () => {
		const user = toSupabaseUser(identity({ emailVerified: false }));
		expect(user.email).toBeUndefined();
		expect(user.email_confirmed_at).toBeUndefined();
		expect(Boolean(user.email_confirmed_at)).toBe(false);
		expect(JSON.stringify(user)).not.toContain(TEST_EMAIL);
	});

	it("has no email when the token carries none", () => {
		const user = toSupabaseUser(identity({ email: null }));
		expect(user.email).toBeUndefined();
		expect(user.email_confirmed_at).toBeUndefined();
	});

	it("omits missing profile names", () => {
		const user = toSupabaseUser(
			identity({
				firstName: undefined,
				lastName: undefined,
				fullName: undefined,
			}),
		);
		expect(user.user_metadata).toEqual({});
	});

	it("always reports the static email provider metadata", () => {
		const user = toSupabaseUser(
			identity({ emailVerified: false, email: null }),
		);
		expect(user.app_metadata).toEqual({
			provider: "email",
			providers: ["email"],
		});
	});
});
