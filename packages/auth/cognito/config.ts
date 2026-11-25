/**
 * Cognito user pool configuration (BORD-1112, ADR §3.2 and §5).
 *
 * Read only in cognito mode. Errors name the variable that is wrong, never its
 * value: the client secret and pool ids must not end up in logs.
 */
export const COGNITO_REGION = "eu-south-1" as const;

export interface CognitoConfig {
	readonly region: typeof COGNITO_REGION;
	readonly userPoolId: string;
	readonly clientId: string;
	readonly clientSecret: string;
	/** `https://cognito-idp.eu-south-1.amazonaws.com/<userPoolId>` */
	readonly issuer: string;
	readonly jwksUri: string;
}

export type CognitoConfigErrorCode =
	| "region"
	| "user_pool_id"
	| "client_id"
	| "client_secret";

export class CognitoConfigError extends Error {
	readonly code: CognitoConfigErrorCode;

	constructor(code: CognitoConfigErrorCode, message: string) {
		super(message);
		this.name = "CognitoConfigError";
		this.code = code;
	}
}

type Env = Readonly<Record<string, string | undefined>>;

// Cognito API shapes: UserPoolIdType `[\w-]+_[0-9a-zA-Z]+` (max 55),
// ClientIdType `[\w+]+` (1-128). The pool must live in eu-south-1 (the
// organisation SCP denies every other region). The secret only has to be a
// printable, space-free value; Cognito itself rejects a wrong one.
const USER_POOL_ID_PATTERN = /^eu-south-1_[0-9A-Za-z]{1,44}$/;
const CLIENT_ID_PATTERN = /^[\w+]{1,128}$/;
const CLIENT_SECRET_PATTERN = /^[!-~]{1,128}$/;

const read = (env: Env, name: string): string => env[name]?.trim() ?? "";

export const getCognitoConfig = (env: Env = process.env): CognitoConfig => {
	const region = read(env, "COGNITO_REGION") || COGNITO_REGION;
	if (region !== COGNITO_REGION) {
		throw new CognitoConfigError(
			"region",
			"COGNITO_REGION must be eu-south-1 (or unset)",
		);
	}

	const userPoolId = read(env, "COGNITO_USER_POOL_ID");
	if (!USER_POOL_ID_PATTERN.test(userPoolId)) {
		throw new CognitoConfigError(
			"user_pool_id",
			"COGNITO_USER_POOL_ID is missing or is not an eu-south-1 user pool id",
		);
	}

	const clientId = read(env, "COGNITO_CLIENT_ID");
	if (!CLIENT_ID_PATTERN.test(clientId)) {
		throw new CognitoConfigError(
			"client_id",
			"COGNITO_CLIENT_ID is missing or malformed",
		);
	}

	const clientSecret = read(env, "COGNITO_CLIENT_SECRET");
	if (!CLIENT_SECRET_PATTERN.test(clientSecret)) {
		throw new CognitoConfigError(
			"client_secret",
			"COGNITO_CLIENT_SECRET is missing or malformed",
		);
	}

	const issuer = `https://cognito-idp.${COGNITO_REGION}.amazonaws.com/${userPoolId}`;
	return Object.freeze({
		region: COGNITO_REGION,
		userPoolId,
		clientId,
		clientSecret,
		issuer,
		jwksUri: `${issuer}/.well-known/jwks.json`,
	});
};
