/**
 * BORD-1112 (ADR §3.4): Cognito errors map to GoTrue-equivalent strings, and
 * nothing Cognito says (message, username, code) ever reaches the user.
 */
import { describe, expect, it } from "vitest";
import {
	AUTH_ERROR_MESSAGES,
	type AuthErrorCode,
	authErrorMessage,
	type CognitoFlowOperation,
	mapCognitoError,
} from "./errors";

const cognitoError = (name: string): Error =>
	Object.assign(
		new Error(`${name}: upstream detail for operator@example.test 123456`),
		{ name },
	);

describe("mapCognitoError", () => {
	it.each<[CognitoFlowOperation, string, AuthErrorCode]>([
		["sign_in", "NotAuthorizedException", "invalid_credentials"],
		["sign_in", "UserNotFoundException", "invalid_credentials"],
		["sign_in", "UserLambdaValidationException", "invalid_credentials"],
		["sign_in", "PasswordResetRequiredException", "invalid_credentials"],
		["sign_in", "UserNotConfirmedException", "email_not_confirmed"],
		["sign_in", "TooManyRequestsException", "over_request_rate_limit"],
		["sign_in", "LimitExceededException", "over_request_rate_limit"],
		["sign_in", "TooManyFailedAttemptsException", "over_request_rate_limit"],
		["sign_in", "InvalidParameterException", "unexpected"],
		["sign_in", "InternalErrorException", "unexpected"],
		["sign_up", "InvalidPasswordException", "weak_password"],
		["sign_up", "TooManyRequestsException", "over_request_rate_limit"],
		["sign_up", "LimitExceededException", "over_request_rate_limit"],
		["sign_up", "CodeDeliveryFailureException", "unexpected"],
		["sign_up", "InvalidParameterException", "unexpected"],
		["confirm_sign_up", "CodeMismatchException", "link_invalid"],
		["confirm_sign_up", "ExpiredCodeException", "link_invalid"],
		["confirm_sign_up", "NotAuthorizedException", "link_invalid"],
		["confirm_sign_up", "UserNotFoundException", "link_invalid"],
		[
			"confirm_sign_up",
			"TooManyFailedAttemptsException",
			"over_request_rate_limit",
		],
		["confirm_forgot_password", "CodeMismatchException", "link_invalid"],
		["confirm_forgot_password", "ExpiredCodeException", "link_invalid"],
		["confirm_forgot_password", "UserNotFoundException", "link_invalid"],
		["confirm_forgot_password", "InvalidPasswordException", "weak_password"],
		[
			"confirm_forgot_password",
			"LimitExceededException",
			"over_request_rate_limit",
		],
		["set_password", "InvalidPasswordException", "weak_password"],
		["set_password", "UserNotFoundException", "session_missing"],
		["set_password", "NotAuthorizedException", "session_missing"],
		["set_password", "AccessDeniedException", "unexpected"],
	])("%s: %s → %s", (operation, name, expected) => {
		expect(mapCognitoError(cognitoError(name), operation)).toBe(expected);
	});

	it("maps timeouts, aborts and non-Error values to the generic error", () => {
		for (const error of [
			cognitoError("TimeoutError"),
			cognitoError("AbortError"),
			"NotAuthorizedException",
			null,
			undefined,
			{ name: "NotAuthorizedException" },
		]) {
			expect(mapCognitoError(error, "sign_in")).toBe("unexpected");
		}
	});

	it("never surfaces a Cognito message, username or code", () => {
		for (const code of Object.keys(AUTH_ERROR_MESSAGES) as AuthErrorCode[]) {
			const message = authErrorMessage(code);
			expect(message).not.toMatch(/Exception|example\.test|\d{6}/);
		}
	});

	it("keeps GoTrue's wording for the strings users already see", () => {
		expect(authErrorMessage("invalid_credentials")).toBe(
			"Invalid login credentials",
		);
		expect(authErrorMessage("email_not_confirmed")).toBe("Email not confirmed");
		expect(authErrorMessage("over_request_rate_limit")).toBe(
			"Request rate limit reached",
		);
		expect(authErrorMessage("session_missing")).toBe("Auth session missing!");
		expect(authErrorMessage("link_invalid")).toBe(
			"Email link is invalid or has expired",
		);
		expect(authErrorMessage("invalid_email")).toBe(
			"Unable to validate email address: invalid format",
		);
	});
});
