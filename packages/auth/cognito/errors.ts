/**
 * User-facing errors of the Cognito flows (BORD-1112, ADR §3.4).
 *
 * The components show `error` verbatim, so every Cognito failure is mapped to
 * a fixed, GoTrue-equivalent string. Nothing Cognito says (message, username,
 * code, attribute) ever reaches the user; unknown errors get the generic text.
 */
export const AUTH_ERROR_MESSAGES = {
	invalid_credentials: "Invalid login credentials",
	email_not_confirmed: "Email not confirmed",
	over_request_rate_limit: "Request rate limit reached",
	weak_password:
		"Password should be at least 8 characters and cannot start or end with a space.",
	invalid_email: "Unable to validate email address: invalid format",
	link_invalid: "Email link is invalid or has expired",
	session_missing: "Auth session missing!",
	unexpected: "Something went wrong. Please try again.",
} as const;

export type AuthErrorCode = keyof typeof AUTH_ERROR_MESSAGES;

export type CognitoFlowOperation =
	| "sign_in"
	| "sign_up"
	| "confirm_sign_up"
	| "confirm_forgot_password"
	| "set_password";

export const authErrorMessage = (code: AuthErrorCode): string =>
	AUTH_ERROR_MESSAGES[code];

/** The SDK's exception class name (`error.name`), or "" for anything else. */
export const cognitoErrorName = (error: unknown): string =>
	error instanceof Error ? error.name : "";

const THROTTLED = new Set([
	"TooManyRequestsException",
	"LimitExceededException",
	"TooManyFailedAttemptsException",
]);

/**
 * Sign-in: unknown user, wrong password, a rejected migration and a required
 * reset all read "Invalid login credentials" (no enumeration, §9 item 4).
 */
const SIGN_IN_INVALID = new Set([
	"NotAuthorizedException",
	"UserNotFoundException",
	"UserLambdaValidationException",
	"PasswordResetRequiredException",
]);

/** A confirmation link whose code is wrong, used, expired or for no user. */
const LINK_INVALID = new Set([
	"CodeMismatchException",
	"ExpiredCodeException",
	"NotAuthorizedException",
	"UserNotFoundException",
	"AliasExistsException",
]);

export const mapCognitoError = (
	error: unknown,
	operation: CognitoFlowOperation,
): AuthErrorCode => {
	const name = cognitoErrorName(error);
	if (THROTTLED.has(name)) {
		return "over_request_rate_limit";
	}
	switch (operation) {
		case "sign_in":
			if (SIGN_IN_INVALID.has(name)) return "invalid_credentials";
			if (name === "UserNotConfirmedException") return "email_not_confirmed";
			return "unexpected";
		case "sign_up":
			return name === "InvalidPasswordException"
				? "weak_password"
				: "unexpected";
		case "confirm_sign_up":
			return LINK_INVALID.has(name) ? "link_invalid" : "unexpected";
		case "confirm_forgot_password":
			if (name === "InvalidPasswordException") return "weak_password";
			return LINK_INVALID.has(name) ? "link_invalid" : "unexpected";
		case "set_password":
			if (name === "InvalidPasswordException") return "weak_password";
			if (
				name === "UserNotFoundException" ||
				name === "NotAuthorizedException"
			) {
				return "session_missing";
			}
			return "unexpected";
	}
};
