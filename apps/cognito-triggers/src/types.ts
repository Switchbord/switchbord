/**
 * Minimal hand-written Cognito user pool trigger event shapes (only the fields
 * this Lambda reads or writes). Reference: the Cognito developer guide pages
 * for each trigger; pre token generation uses the V2_0 event (`version: "2"`).
 */
export type StringMap = Record<string, string | undefined>;

export const TRIGGER_SOURCES = [
	"UserMigration_Authentication",
	"UserMigration_ForgotPassword",
	"PreSignUp_SignUp",
	"PreSignUp_AdminCreateUser",
	"PreSignUp_ExternalProvider",
	"PostConfirmation_ConfirmSignUp",
	"PostConfirmation_ConfirmForgotPassword",
	"TokenGeneration_HostedAuth",
	"TokenGeneration_Authentication",
	"TokenGeneration_NewPasswordChallenge",
	"TokenGeneration_AuthenticateDevice",
	"TokenGeneration_RefreshTokens",
	"CustomMessage_SignUp",
	"CustomMessage_AdminCreateUser",
	"CustomMessage_ResendCode",
	"CustomMessage_ForgotPassword",
	"CustomMessage_UpdateUserAttribute",
	"CustomMessage_VerifyUserAttribute",
	"CustomMessage_Authentication",
] as const;

export type TriggerSource = (typeof TRIGGER_SOURCES)[number];
type SourcesWith<P extends string> = Extract<TriggerSource, `${P}_${string}`>;

interface BaseEvent<S extends TriggerSource, Req, Res> {
	version: string;
	triggerSource: S;
	region: string;
	userPoolId: string;
	userName: string;
	callerContext: { awsSdkVersion: string; clientId: string };
	request: Req;
	response: Res;
}

export type UserMigrationEvent = BaseEvent<
	SourcesWith<"UserMigration">,
	{ password?: string; validationData?: StringMap; clientMetadata?: StringMap },
	{
		userAttributes?: StringMap;
		finalUserStatus?: "CONFIRMED" | "RESET_REQUIRED";
		messageAction?: "SUPPRESS" | "RESEND";
	}
>;

export type PreSignUpEvent = BaseEvent<
	SourcesWith<"PreSignUp">,
	{
		userAttributes: StringMap;
		validationData?: StringMap;
		clientMetadata?: StringMap;
	},
	{
		autoConfirmUser: boolean;
		autoVerifyEmail: boolean;
		autoVerifyPhone: boolean;
	}
>;

export type PostConfirmationEvent = BaseEvent<
	SourcesWith<"PostConfirmation">,
	{ userAttributes: StringMap; clientMetadata?: StringMap },
	Record<string, never>
>;

export interface ClaimsOverride {
	claimsToAddOrOverride?: Record<string, string | boolean>;
	claimsToSuppress?: string[];
}

export type PreTokenGenerationEvent = BaseEvent<
	SourcesWith<"TokenGeneration">,
	{
		userAttributes: StringMap;
		scopes?: string[];
		groupConfiguration?: unknown;
		clientMetadata?: StringMap;
	},
	{
		claimsAndScopeOverrideDetails: {
			idTokenGeneration?: ClaimsOverride;
			accessTokenGeneration?: ClaimsOverride;
		} | null;
	}
>;

export type CustomMessageEvent = BaseEvent<
	SourcesWith<"CustomMessage">,
	{
		userAttributes: StringMap;
		codeParameter?: string;
		linkParameter?: string;
		usernameParameter?: string | null;
		clientMetadata?: StringMap;
	},
	{
		smsMessage?: string | null;
		emailMessage?: string | null;
		emailSubject?: string | null;
	}
>;

export type CognitoTriggerEvent =
	| UserMigrationEvent
	| PreSignUpEvent
	| PostConfirmationEvent
	| PreTokenGenerationEvent
	| CustomMessageEvent;
