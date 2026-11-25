import confirmationTemplate from "../../../supabase/templates/confirmation.html?raw";
import recoveryTemplate from "../../../supabase/templates/recovery.html?raw";

/**
 * Branded emails for the custom-message trigger (ADR auth §3.6). The GoTrue
 * templates in supabase/templates stay the one source of truth; they are
 * bundled as text and only their placeholders are substituted.
 */
// = supabase/config.toml [auth.email.template.{confirmation,recovery}] subject (test-guarded)
export const CONFIRMATION_SUBJECT = "Confirm your Switchbord account";
export const RECOVERY_SUBJECT = "Reset your Switchbord password";

export type EmailKind = "confirmation" | "recovery";

export interface EmailInput {
	siteOrigin: string;
	/** Cognito username: a generated UUID, never the email. */
	userName: string;
	/** Cognito's code placeholder (`{####}`); Cognito substitutes the code. */
	codeParameter: string;
	/** Raw `ClientMetadata.next`; omitted unless it is a plain app path. */
	next?: string;
}

const SAFE_NEXT = /^\/(invite\/[A-Za-z0-9_-]{1,128}|[A-Za-z0-9/_-]{0,128})$/;
const HTML_ESCAPES: Record<string, string> = {
	"&": "&amp;",
	"<": "&lt;",
	">": "&gt;",
	'"': "&quot;",
	"'": "&#39;",
};

export const escapeHtml = (value: string): string =>
	value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);

export const safeNextPath = (value: unknown): string | undefined =>
	typeof value === "string" && SAFE_NEXT.test(value) && !value.includes("//")
		? value
		: undefined;

// split/join: no `$&`-style replacement patterns.
const fill = (template: string, values: Record<string, string>): string =>
	Object.entries(values).reduce(
		(html, [name, value]) =>
			html.split(`{{ .${name} }}`).join(escapeHtml(value)),
		template,
	);

export const renderEmail = (kind: EmailKind, input: EmailInput): string => {
	// The callback splits `<base64url(username)>.<code>` (PR B2).
	const userName = Buffer.from(input.userName, "utf8").toString("base64url");
	const values = {
		SiteURL: input.siteOrigin,
		TokenHash: `${userName}.${input.codeParameter}`,
	};
	if (kind === "recovery") return fill(recoveryTemplate, values);

	// As today's sign-up `emailRedirectTo`: the next param only when not "/".
	const next = safeNextPath(input.next);
	const callback = `${input.siteOrigin}/auth/callback`;
	const redirectTo =
		next && next !== "/"
			? `${callback}?next=${encodeURIComponent(next)}`
			: callback;
	return fill(confirmationTemplate, {
		...values,
		RedirectTo: encodeURIComponent(redirectTo),
	});
};
