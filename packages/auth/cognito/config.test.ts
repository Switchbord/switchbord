import { describe, expect, it } from "vitest";
import { CognitoConfigError, getCognitoConfig } from "./config";

const POOL = "eu-south-1_AbCdEf123";
const CLIENT = "1example23456789abcdefghij";
const SECRET = "test-secret-value-0123456789";

const env = (overrides: Record<string, string | undefined> = {}) => ({
	COGNITO_USER_POOL_ID: POOL,
	COGNITO_CLIENT_ID: CLIENT,
	COGNITO_CLIENT_SECRET: SECRET,
	...overrides,
});

const configError = (overrides: Record<string, string | undefined>) => {
	try {
		getCognitoConfig(env(overrides));
	} catch (error) {
		return error;
	}
	throw new Error("expected getCognitoConfig to throw");
};

describe("getCognitoConfig (BORD-1112)", () => {
	it("builds the eu-south-1 issuer and JWKS URI from the pool id", () => {
		expect(getCognitoConfig(env())).toEqual({
			region: "eu-south-1",
			userPoolId: POOL,
			clientId: CLIENT,
			clientSecret: SECRET,
			issuer: `https://cognito-idp.eu-south-1.amazonaws.com/${POOL}`,
			jwksUri: `https://cognito-idp.eu-south-1.amazonaws.com/${POOL}/.well-known/jwks.json`,
		});
	});

	it("trims values and accepts an explicit eu-south-1 region", () => {
		const config = getCognitoConfig(
			env({
				COGNITO_REGION: " eu-south-1 ",
				COGNITO_USER_POOL_ID: ` ${POOL}\n`,
				COGNITO_CLIENT_ID: ` ${CLIENT} `,
			}),
		);
		expect(config.userPoolId).toBe(POOL);
		expect(config.clientId).toBe(CLIENT);
	});

	it.each([
		"eu-west-1",
		"us-east-1",
		"EU-SOUTH-1",
		"eu-south-2",
	])("rejects COGNITO_REGION=%s", (region) => {
		const error = configError({ COGNITO_REGION: region });
		expect(error).toBeInstanceOf(CognitoConfigError);
		expect((error as CognitoConfigError).code).toBe("region");
	});

	it.each([
		["missing", undefined],
		["empty", ""],
		["another region", "eu-west-1_AbCdEf123"],
		["us-east-1", "us-east-1_AbCdEf123"],
		["prefix only", "eu-south-1_"],
		["bad characters", "eu-south-1_Ab-Cd"],
		["no separator", "eu-south-1AbCdEf123"],
		["prefix lookalike", "xeu-south-1_AbCdEf123"],
	])("rejects a %s pool id", (_label, userPoolId) => {
		const error = configError({ COGNITO_USER_POOL_ID: userPoolId });
		expect(error).toBeInstanceOf(CognitoConfigError);
		expect((error as CognitoConfigError).code).toBe("user_pool_id");
	});

	it.each([
		["COGNITO_CLIENT_ID", "client_id", undefined],
		["COGNITO_CLIENT_ID", "client_id", "bad client id"],
		["COGNITO_CLIENT_SECRET", "client_secret", undefined],
		["COGNITO_CLIENT_SECRET", "client_secret", " "],
	] as const)("rejects %s=%j", (name, code, value) => {
		const error = configError({ [name]: value });
		expect(error).toBeInstanceOf(CognitoConfigError);
		expect((error as CognitoConfigError).code).toBe(code);
	});

	it("never puts configured values in error messages", () => {
		const leakyPool = "eu-west-1_LeakyPool9";
		const messages = [
			configError({ COGNITO_USER_POOL_ID: leakyPool }),
			configError({ COGNITO_CLIENT_ID: "leaky client" }),
			configError({ COGNITO_CLIENT_SECRET: "leaky secret" }),
			configError({ COGNITO_REGION: "eu-west-1" }),
		].map((error) => String((error as Error).message));

		for (const message of messages) {
			expect(message).not.toContain("Leaky");
			expect(message).not.toContain("leaky");
			expect(message).not.toContain(SECRET);
		}
		expect(messages.join("\n")).not.toContain("eu-west-1");
	});
});
