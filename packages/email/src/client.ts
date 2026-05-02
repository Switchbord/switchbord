import { Resend } from "resend";

/**
 * Lazy Resend client — instantiated on demand so builds that don't send email
 * (local dev, storybook, CI unit tests) don't require `RESEND_API_KEY` to be set.
 *
 * Throws only when callers actually attempt to send. Never import this at module
 * top-level in code paths that might run without the key (e.g. edge middleware).
 */
export const getResendClient = (): Resend => {
	const key = process.env.RESEND_API_KEY;
	if (!key) {
		throw new Error("RESEND_API_KEY not set");
	}
	return new Resend(key);
};

const DEFAULT_RESEND_FROM_EMAIL = "info@switchbord.ai";

/**
 * Default "from" address for Switchbord transactional email.
 *
 * Evaluated lazily (getter) so env-var changes in tests / at runtime are
 * honored rather than frozen at module-load time.
 */
export const getResendFrom = (): string =>
	process.env.RESEND_FROM_EMAIL || DEFAULT_RESEND_FROM_EMAIL;

/**
 * @deprecated Prefer `getResendFrom()` — this constant snapshots the env at
 * module load time. Kept for back-compat with early callers.
 */
export const RESEND_FROM = getResendFrom();
