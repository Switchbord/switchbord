"use server";

/**
 * Auth server actions for `AUTH_BACKEND=cognito` (BORD-1112, ADR §3.4).
 *
 * The v1 sign-in, sign-up, reset and user-button components call these in
 * cognito mode only; in Supabase mode (the default) they keep talking to
 * supabase-js in the browser and nothing here runs. Every action re-checks the
 * flag and fails closed with a generic result otherwise, validates its input
 * with zod, returns plain serialisable values (never a token), and applies
 * cookies through the session layer's helpers. Next checks Origin against
 * Host for every action request (CSRF). Cognito modules load lazily, so
 * importing this file evaluates nothing Cognito-specific.
 */
import { cookies } from "next/headers";
import { z } from "zod";
import { resolveAuthBackend } from "./backend";
import type { CookieSource, CookieTarget } from "./cognito/cookies";
import { type AuthErrorCode, authErrorMessage } from "./cognito/errors";
import type { CognitoSessionTokens } from "./cognito/flows";
import { sanitizeNextPath } from "./components/redirect-paths";

export type AuthActionResult =
	| { readonly ok: true }
	| { readonly ok: false; readonly error: string };

export type SignInActionResult =
	| { readonly ok: true; readonly redirectTo: string }
	| { readonly ok: false; readonly error: string };

export type PasswordRecoveryState = { readonly ready: boolean };

export type SessionEmailResult = { readonly email: string | null };

type CookieStore = CookieSource & CookieTarget;

/** Cognito's own limits: password 256, email 320 (RFC 5321 address). */
const Email = z.string().trim().max(320).pipe(z.email());
const AnyPassword = z.string().min(1).max(256);
const NewPassword = z.string().min(8).max(256);
const Next = z.string().max(2048).nullish();
const Name = z.string().trim().max(256).optional();

const SignInInput = z.object({
	email: Email,
	password: AnyPassword,
	next: Next,
});
const SignUpEmail = z.object({ email: Email });
const SignUpInput = z.object({
	email: Email,
	password: NewPassword,
	firstName: Name,
	lastName: Name,
	next: Next,
});
const ResetInput = z.object({ email: Email });
const UpdatePasswordInput = z.object({ password: NewPassword });

const failure = (code: AuthErrorCode) =>
	({ ok: false, error: authErrorMessage(code) }) as const;

const isCognito = (): boolean => resolveAuthBackend() === "cognito";

const cookieStore = async (): Promise<CookieStore> =>
	(await cookies()) as unknown as CookieStore;

/** Fresh session cookies; the recovery cookie and any older session go. */
const writeSession = async (
	store: CookieStore,
	tokens: CognitoSessionTokens,
): Promise<void> => {
	const {
		clearCognitoCookies,
		clearRecoveryCookie,
		writeCognitoSessionCookies,
	} = await import("./cognito/cookies");
	clearRecoveryCookie(store);
	clearCognitoCookies(store);
	writeCognitoSessionCookies(store, tokens);
};

/** The verified session behind the request (refreshed cookies are written). */
const currentIdentity = async (store: CookieStore) => {
	const { resolveCognitoSession } = await import("./cognito/session");
	const result = await resolveCognitoSession({ cookies: store });
	for (const write of result.cookieWrites) {
		store.set(write.name, write.value, write.options);
	}
	return result.identity;
};

const flowDeps = async () => {
	const flows = await import("./cognito/flows");
	return { flows, deps: await flows.createCognitoFlowDeps() };
};

/** Never lets an exception (config, network, bug) escape to the client. */
const guarded = async <Result>(
	action: string,
	fallback: Result,
	run: () => Promise<Result>,
): Promise<Result> => {
	try {
		return await run();
	} catch (error) {
		console.warn(
			`[auth/actions] ${action} failed (${
				error instanceof Error ? error.name : "unknown"
			})`,
		);
		return fallback;
	}
};

export async function signInAction(input: {
	readonly email: string;
	readonly password: string;
	readonly next?: string | null;
}): Promise<SignInActionResult> {
	if (!isCognito()) {
		return failure("unexpected");
	}
	const parsed = SignInInput.safeParse(input);
	if (!parsed.success) {
		return failure("invalid_credentials");
	}
	return guarded<SignInActionResult>(
		"sign-in",
		failure("unexpected"),
		async () => {
			const { flows, deps } = await flowDeps();
			const result = await flows.signInWithPassword(deps, parsed.data);
			if (!result.ok) {
				return failure(result.error);
			}
			await writeSession(await cookieStore(), result.tokens);
			return {
				ok: true,
				redirectTo: sanitizeNextPath(parsed.data.next ?? null),
			};
		},
	);
}

export async function signUpAction(input: {
	readonly email: string;
	readonly password: string;
	readonly firstName?: string;
	readonly lastName?: string;
	readonly next?: string | null;
}): Promise<AuthActionResult> {
	if (!isCognito()) {
		return failure("unexpected");
	}
	if (!SignUpEmail.safeParse({ email: input?.email }).success) {
		return failure("invalid_email");
	}
	// z.object strips unknown keys: a client-sent uid never gets past here.
	const parsed = SignUpInput.safeParse(input);
	if (!parsed.success) {
		return failure("weak_password");
	}
	return guarded<AuthActionResult>(
		"sign-up",
		failure("unexpected"),
		async () => {
			const { flows, deps } = await flowDeps();
			const result = await flows.signUp(deps, parsed.data);
			return result.ok ? { ok: true } : failure(result.error);
		},
	);
}

export async function requestPasswordResetAction(input: {
	readonly email: string;
}): Promise<AuthActionResult> {
	if (!isCognito()) {
		return failure("unexpected");
	}
	const parsed = ResetInput.safeParse(input);
	if (!parsed.success) {
		return failure("invalid_email");
	}
	// Same answer whatever happens upstream: no account enumeration.
	return guarded<AuthActionResult>("password-reset", { ok: true }, async () => {
		const { flows, deps } = await flowDeps();
		await flows.requestPasswordReset(deps, parsed.data);
		return { ok: true };
	});
}

export async function updatePasswordAction(input: {
	readonly password: string;
}): Promise<AuthActionResult> {
	if (!isCognito()) {
		return failure("unexpected");
	}
	const parsed = UpdatePasswordInput.safeParse(input);
	if (!parsed.success) {
		return failure("weak_password");
	}
	return guarded<AuthActionResult>(
		"update-password",
		failure("unexpected"),
		async () => {
			const store = await cookieStore();
			const { clearRecoveryCookie, readRecoveryCookie } = await import(
				"./cognito/cookies"
			);
			const recovery = readRecoveryCookie(store);
			if (recovery) {
				const { flows, deps } = await flowDeps();
				const result = await flows.completePasswordReset(deps, {
					...recovery,
					password: parsed.data.password,
				});
				if (!result.ok) {
					if (result.error === "link_invalid") {
						clearRecoveryCookie(store);
					}
					return failure(result.error);
				}
				clearRecoveryCookie(store);
				if (result.session) {
					await writeSession(store, result.session.tokens);
				}
				return { ok: true };
			}

			const identity = await currentIdentity(store);
			if (!identity) {
				return failure("session_missing");
			}
			const { flows, deps } = await flowDeps();
			const result = await flows.setPasswordForSignedInUser(deps, {
				username: identity.username,
				password: parsed.data.password,
			});
			return result.ok ? { ok: true } : failure(result.error);
		},
	);
}

export async function signOutAction(): Promise<AuthActionResult> {
	if (!isCognito()) {
		return failure("unexpected");
	}
	return guarded<AuthActionResult>(
		"sign-out",
		failure("unexpected"),
		async () => {
			const store = await cookieStore();
			const { clearCognitoCookies, clearRecoveryCookie, readCognitoCookies } =
				await import("./cognito/cookies");
			const tokens = readCognitoCookies(store);
			try {
				const { flows, deps } = await flowDeps();
				await flows.signOutEverywhere(deps, tokens);
			} catch {
				// Best effort: the cookies go regardless.
			}
			clearCognitoCookies(store);
			clearRecoveryCookie(store);
			return { ok: true };
		},
	);
}

/**
 * The update-password page is ready with a valid recovery cookie, or for a
 * signed-in user when the admin role can set the password (ADR §3.4).
 */
export async function getPasswordRecoveryStateAction(): Promise<PasswordRecoveryState> {
	if (!isCognito()) {
		return { ready: false };
	}
	return guarded<PasswordRecoveryState>(
		"recovery-state",
		{ ready: false },
		async () => {
			const store = await cookieStore();
			const { readRecoveryCookie } = await import("./cognito/cookies");
			if (readRecoveryCookie(store)) {
				return { ready: true };
			}
			const { deps } = await flowDeps();
			if (!deps.admin) {
				return { ready: false };
			}
			return { ready: (await currentIdentity(store)) !== null };
		},
	);
}

/** The signed-in user's email, only when verified (as `auth().user.email`). */
export async function getSessionEmailAction(): Promise<SessionEmailResult> {
	if (!isCognito()) {
		return { email: null };
	}
	return guarded<SessionEmailResult>(
		"session-email",
		{ email: null },
		async () => {
			const identity = await currentIdentity(await cookieStore());
			if (!identity) {
				return { email: null };
			}
			const { toSupabaseUser } = await import("./cognito/user");
			return { email: toSupabaseUser(identity).email ?? null };
		},
	);
}
