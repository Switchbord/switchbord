// Fixture events per Cognito trigger source (shapes from the Cognito developer
// guide). example.test emails and generated UUIDs only.
import type {
	CustomMessageEvent,
	PostConfirmationEvent,
	PreSignUpEvent,
	PreTokenGenerationEvent,
	StringMap,
	UserMigrationEvent,
} from "../src/types";

export const EMAIL = "operator@example.test";
export const LEGACY_UID = "00bb8841-0ab1-4bf0-afe9-d2df140c4d56";
export const NEW_UID = "320c6cca-6aef-4ea4-98c1-7f32cbcb10f3";
export const COGNITO_USERNAME = "086d05ce-5d16-4599-b6af-bea8e131d65b";
export const COGNITO_SUB = "7b206dd1-14eb-462a-a1b1-9a022a4525cf";
export const FIXTURE_PASSWORD = "fixture-password-not-a-secret";
export const NAMES = {
	given_name: "Fixture",
	family_name: "Operator",
	name: "Fixture Operator",
};

const common = (version = "1") => ({
	version,
	region: "eu-south-1",
	userPoolId: "eu-south-1_EXAMPLE",
	userName: COGNITO_USERNAME,
	callerContext: {
		awsSdkVersion: "aws-sdk-unknown-unknown",
		clientId: "1example23456789",
	},
});

const confirmedAttributes = (overrides: StringMap = {}): StringMap => ({
	sub: COGNITO_SUB,
	"cognito:user_status": "CONFIRMED",
	email_verified: "true",
	email: EMAIL,
	"custom:uid": NEW_UID,
	...NAMES,
	...overrides,
});

export const migrationEvent = (
	triggerSource: UserMigrationEvent["triggerSource"],
	request: UserMigrationEvent["request"] = triggerSource ===
	"UserMigration_Authentication"
		? { password: FIXTURE_PASSWORD, validationData: {}, clientMetadata: {} }
		: { clientMetadata: {} },
): UserMigrationEvent => ({
	...common(),
	triggerSource,
	// The username the user typed: the email (username_attributes = [email]).
	userName: "Operator@Example.test",
	request,
	response: {},
});

export const preSignUpEvent = (
	triggerSource: PreSignUpEvent["triggerSource"],
	overrides: StringMap = {},
): PreSignUpEvent => ({
	...common(),
	triggerSource,
	request: {
		userAttributes: {
			email: "Operator@Example.test",
			"custom:uid": NEW_UID,
			...NAMES,
			...overrides,
		},
		validationData: {},
		clientMetadata: { next: "/invite/abc123" },
	},
	response: {
		autoConfirmUser: false,
		autoVerifyEmail: false,
		autoVerifyPhone: false,
	},
});

export const postConfirmationEvent = (
	triggerSource: PostConfirmationEvent["triggerSource"],
	overrides: StringMap = {},
): PostConfirmationEvent => ({
	...common(),
	triggerSource,
	request: {
		userAttributes: confirmedAttributes(overrides),
		clientMetadata: {},
	},
	response: {},
});

export const preTokenEvent = (
	triggerSource: PreTokenGenerationEvent["triggerSource"],
	overrides: StringMap = {},
): PreTokenGenerationEvent => ({
	...common("2"),
	triggerSource,
	request: {
		userAttributes: confirmedAttributes({
			"custom:uid": LEGACY_UID,
			...overrides,
		}),
		groupConfiguration: {
			groupsToOverride: [],
			iamRolesToOverride: [],
			preferredRole: null,
		},
		scopes: ["aws.cognito.signin.user.admin"],
	},
	response: { claimsAndScopeOverrideDetails: null },
});

export const customMessageEvent = (
	triggerSource: CustomMessageEvent["triggerSource"],
	clientMetadata?: StringMap,
	overrides: StringMap = {},
): CustomMessageEvent => ({
	...common(),
	triggerSource,
	request: {
		userAttributes: confirmedAttributes({
			email_verified: "false",
			"cognito:user_status": "UNCONFIRMED",
			...overrides,
		}),
		codeParameter: "{####}",
		linkParameter: "{##Click Here##}",
		usernameParameter: null,
		...(clientMetadata ? { clientMetadata } : {}),
	},
	response: { smsMessage: null, emailMessage: null, emailSubject: null },
});
