/**
 * Test-only fixtures for the Cognito session layer (BORD-1112).
 *
 * A locally generated RSA key stands in for the user pool's signing key and an
 * injected JWKS stands in for `/.well-known/jwks.json`, so no test talks to the
 * network or AWS. The ids and emails are made up (`example.test`). Never import
 * this module from runtime code.
 */
import {
	createHmac,
	createSign,
	generateKeyPairSync,
	type KeyObject,
	randomUUID,
} from "node:crypto";
import type { Jwks } from "aws-jwt-verify/jwk";
import type { CognitoConfig } from "./config";

export const TEST_USER_POOL_ID = "eu-south-1_TestPool1";
export const TEST_CLIENT_ID = "testclient0123456789abcdef";
export const TEST_CLIENT_SECRET = "test-client-secret";
export const TEST_ISSUER = `https://cognito-idp.eu-south-1.amazonaws.com/${TEST_USER_POOL_ID}`;

export const TEST_COGNITO_CONFIG: CognitoConfig = Object.freeze({
	region: "eu-south-1",
	userPoolId: TEST_USER_POOL_ID,
	clientId: TEST_CLIENT_ID,
	clientSecret: TEST_CLIENT_SECRET,
	issuer: TEST_ISSUER,
	jwksUri: `${TEST_ISSUER}/.well-known/jwks.json`,
});

/** The env that makes `getCognitoConfig()` return `TEST_COGNITO_CONFIG`. */
export const TEST_COGNITO_ENV = Object.freeze({
	COGNITO_USER_POOL_ID: TEST_USER_POOL_ID,
	COGNITO_CLIENT_ID: TEST_CLIENT_ID,
	COGNITO_CLIENT_SECRET: TEST_CLIENT_SECRET,
});

/** The app identity (`auth.users.id`, carried as `custom:uid` / `uid`). */
export const TEST_UID = "56898196-7670-4268-8355-88b104b04046";
/** Cognito's own `sub` / username: never the app identity. */
export const TEST_COGNITO_SUB = "0bc02321-1509-4e19-a267-26c34e6352b2";
export const TEST_EMAIL = "operator@example.test";

export interface TestSigningKey {
	readonly kid: string;
	readonly privateKey: KeyObject;
	readonly publicKey: KeyObject;
	readonly jwk: {
		readonly kty: "RSA";
		readonly n: string;
		readonly e: string;
		readonly kid: string;
		readonly alg: "RS256";
		readonly use: "sig";
	};
}

export const createTestSigningKey = (kid = "test-key-1"): TestSigningKey => {
	const { privateKey, publicKey } = generateKeyPairSync("rsa", {
		modulusLength: 2048,
	});
	const exported = publicKey.export({ format: "jwk" });
	return {
		kid,
		privateKey,
		publicKey,
		jwk: {
			kty: "RSA",
			n: String(exported.n),
			e: String(exported.e),
			kid,
			alg: "RS256",
			use: "sig",
		},
	};
};

export const testJwks = (...keys: readonly TestSigningKey[]): Jwks => ({
	keys: keys.map((key) => ({ ...key.jwk })),
});

const encodeSegment = (value: unknown): string =>
	Buffer.from(JSON.stringify(value), "utf8").toString("base64url");

const RSA_DIGESTS: Readonly<Record<string, string>> = {
	RS256: "RSA-SHA256",
	RS384: "RSA-SHA384",
	RS512: "RSA-SHA512",
};

/**
 * A JWT signed with the given test key (Cognito header shape). RS256 unless
 * `header.alg` names another RSA algorithm.
 */
export const signTestJwt = (
	payload: Readonly<Record<string, unknown>>,
	key: TestSigningKey,
	header: Readonly<Record<string, unknown>> = {},
): string => {
	const fullHeader = { kid: key.kid, alg: "RS256", ...header };
	const signingInput = `${encodeSegment(fullHeader)}.${encodeSegment(payload)}`;
	const signature = createSign(
		RSA_DIGESTS[String(fullHeader.alg)] ?? "RSA-SHA256",
	)
		.update(signingInput)
		.sign(key.privateKey)
		.toString("base64url");
	return `${signingInput}.${signature}`;
};

/** HS256 "signed" with the public key as the HMAC secret (alg confusion). */
export const signHs256WithPublicKey = (
	payload: Readonly<Record<string, unknown>>,
	key: TestSigningKey,
): string => {
	const signingInput = `${encodeSegment({ kid: key.kid, alg: "HS256" })}.${encodeSegment(payload)}`;
	const secret = key.publicKey.export({ format: "pem", type: "spki" });
	const signature = createHmac("sha256", secret)
		.update(signingInput)
		.digest("base64url");
	return `${signingInput}.${signature}`;
};

/** `alg: none`, empty signature. */
export const unsignedTestJwt = (
	payload: Readonly<Record<string, unknown>>,
	key: TestSigningKey,
): string =>
	`${encodeSegment({ kid: key.kid, alg: "none" })}.${encodeSegment(payload)}.`;

export const nowInSeconds = (): number => Math.floor(Date.now() / 1000);

/** Claims of a Cognito access token after our pre-token-generation trigger. */
export const accessTokenClaims = (
	overrides: Readonly<Record<string, unknown>> = {},
	now = nowInSeconds(),
): Record<string, unknown> => ({
	sub: TEST_COGNITO_SUB,
	iss: TEST_ISSUER,
	client_id: TEST_CLIENT_ID,
	origin_jti: randomUUID(),
	event_id: randomUUID(),
	token_use: "access",
	scope: "aws.cognito.signin.user.admin",
	auth_time: now - 120,
	iat: now - 60,
	exp: now + 900,
	jti: randomUUID(),
	username: TEST_COGNITO_SUB,
	uid: TEST_UID,
	role: "authenticated",
	sb_email: TEST_EMAIL,
	sb_email_verified: true,
	sb_first_name: "Test",
	sb_last_name: "Operator",
	sb_full_name: "Test Operator",
	...overrides,
});

/** Claims of a Cognito ID token for the same user and client. */
export const idTokenClaims = (
	overrides: Readonly<Record<string, unknown>> = {},
	now = nowInSeconds(),
): Record<string, unknown> => ({
	sub: TEST_COGNITO_SUB,
	iss: TEST_ISSUER,
	aud: TEST_CLIENT_ID,
	token_use: "id",
	auth_time: now - 120,
	iat: now - 60,
	exp: now + 900,
	"cognito:username": TEST_COGNITO_SUB,
	email: TEST_EMAIL,
	email_verified: true,
	uid: TEST_UID,
	role: "authenticated",
	...overrides,
});

/** An opaque refresh-token stand-in (real ones are five-part JWE strings). */
export const testRefreshToken = (label = "a"): string =>
	`test-refresh.${label}.iv.ciphertext.tag`;

/** A minimal cookie jar matching the `{ get, set }` shape of Next's cookie APIs. */
export const createTestCookieJar = (
	initial: Readonly<Record<string, string>> = {},
) => {
	const values = new Map(Object.entries(initial));
	const sets: { name: string; value: string; options: unknown }[] = [];
	return {
		values,
		sets,
		get: (name: string) =>
			values.has(name) ? { name, value: values.get(name) ?? "" } : undefined,
		set: (name: string, value: string, options?: { maxAge?: number }) => {
			sets.push({ name, value, options });
			if (options?.maxAge === 0) {
				values.delete(name);
			} else {
				values.set(name, value);
			}
		},
	};
};
