/**
 * Auth backend selection (BORD-1112, ADR impl/adr/auth.md §3.3 and §5).
 *
 * `AUTH_BACKEND=cognito` (any case, surrounding whitespace ignored) switches the
 * session layer to Amazon Cognito. Anything else, including unset or a typo,
 * keeps Supabase Auth, which is today's production behaviour.
 *
 * This module is evaluated on every request in both modes, so it has no
 * imports: nothing Cognito-specific may load while the flag is off.
 */
export type AuthBackend = "supabase" | "cognito";

type Env = Readonly<Record<string, string | undefined>>;

export const resolveAuthBackend = (env: Env = process.env): AuthBackend =>
	env.AUTH_BACKEND?.trim().toLowerCase() === "cognito" ? "cognito" : "supabase";

/**
 * Default hard timeout for the auth provider call made while resolving a
 * session: `supabase.auth.getUser()` in the proxy, the Cognito token refresh
 * in cognito mode. Picked to be lower than every Vercel middleware budget (5s
 * on Hobby, 25s on Pro for `nodejs` middleware) so a stalled GoTrue /
 * Supavisor pool (or Cognito) never cascades into a
 * `MIDDLEWARE_INVOCATION_TIMEOUT` 504.
 *
 * Tunable via the `AUTH_PROXY_GETUSER_TIMEOUT_MS` env var so we can dial it
 * down further during an incident without a redeploy of every consumer.
 */
const DEFAULT_AUTH_REQUEST_TIMEOUT_MS = 2000;
const MIN_AUTH_REQUEST_TIMEOUT_MS = 250;
const MAX_AUTH_REQUEST_TIMEOUT_MS = 8000;

export const resolveAuthRequestTimeoutMs = (env: Env = process.env): number => {
	const raw = env.AUTH_PROXY_GETUSER_TIMEOUT_MS;
	if (!raw) {
		return DEFAULT_AUTH_REQUEST_TIMEOUT_MS;
	}
	const parsed = Number.parseInt(raw, 10);
	if (!Number.isFinite(parsed)) {
		return DEFAULT_AUTH_REQUEST_TIMEOUT_MS;
	}
	if (parsed < MIN_AUTH_REQUEST_TIMEOUT_MS) {
		return MIN_AUTH_REQUEST_TIMEOUT_MS;
	}
	if (parsed > MAX_AUTH_REQUEST_TIMEOUT_MS) {
		return MAX_AUTH_REQUEST_TIMEOUT_MS;
	}
	return parsed;
};
