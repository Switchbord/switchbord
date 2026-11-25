/**
 * BORD-1112: Cognito access-token verification against an injected JWKS.
 * A locally generated RSA key signs the tokens; `fetch` is stubbed to throw so
 * any real network call fails the test.
 */
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import {
	accessTokenClaims,
	createTestSigningKey,
	idTokenClaims,
	nowInSeconds,
	signHs256WithPublicKey,
	signTestJwt,
	TEST_COGNITO_CONFIG,
	TEST_COGNITO_SUB,
	TEST_UID,
	type TestSigningKey,
	testJwks,
	unsignedTestJwt,
} from "./test-fixtures";
import {
	CognitoTokenError,
	setCognitoJwksSourceForTests,
	verifyCognitoAccessToken,
} from "./verify";

let poolKey: TestSigningKey;
let rogueKey: TestSigningKey;
let jwksRequests: string[];

const reasonOf = async (token: string) => {
	try {
		await verifyCognitoAccessToken(token, TEST_COGNITO_CONFIG);
	} catch (error) {
		expect(error).toBeInstanceOf(CognitoTokenError);
		if (token !== "") {
			expect(String((error as Error).message)).not.toContain(token);
		}
		return (error as CognitoTokenError).reason;
	}
	throw new Error("expected the token to be rejected");
};

beforeAll(() => {
	poolKey = createTestSigningKey("pool-key-1");
	rogueKey = createTestSigningKey("rogue-key-1");
});

beforeEach(() => {
	jwksRequests = [];
	setCognitoJwksSourceForTests(async (jwksUri) => {
		jwksRequests.push(jwksUri);
		return testJwks(poolKey);
	});
	vi.stubGlobal(
		"fetch",
		vi.fn(() => {
			throw new Error("network access is not allowed in this test");
		}),
	);
});

afterEach(() => {
	setCognitoJwksSourceForTests(null);
	vi.unstubAllGlobals();
});

describe("verifyCognitoAccessToken (BORD-1112)", () => {
	it("accepts a valid access token and resolves the app uid, not Cognito's sub", async () => {
		const now = nowInSeconds();
		const token = signTestJwt(accessTokenClaims({}, now), poolKey);

		await expect(
			verifyCognitoAccessToken(token, TEST_COGNITO_CONFIG),
		).resolves.toEqual({
			uid: TEST_UID,
			sub: TEST_COGNITO_SUB,
			username: TEST_COGNITO_SUB,
			email: "operator@example.test",
			emailVerified: true,
			firstName: "Test",
			lastName: "Operator",
			fullName: "Test Operator",
			expiresAt: now + 900,
			authTime: now - 120,
		});
		expect(jwksRequests).toEqual([TEST_COGNITO_CONFIG.jwksUri]);
		expect(fetch).not.toHaveBeenCalled();
	});

	it("fetches the JWKS once per verifier and caches it", async () => {
		for (let index = 0; index < 3; index += 1) {
			await verifyCognitoAccessToken(
				signTestJwt(accessTokenClaims(), poolKey),
				TEST_COGNITO_CONFIG,
			);
		}
		expect(jwksRequests).toHaveLength(1);
	});

	it("rejects an ID token", async () => {
		expect(await reasonOf(signTestJwt(idTokenClaims(), poolKey))).toBe(
			"invalid",
		);
	});

	it("rejects an ID token even when it also carries every access-token claim", async () => {
		// Only the token_use check stands between this token and acceptance.
		const claims = accessTokenClaims({
			token_use: "id",
			aud: TEST_COGNITO_CONFIG.clientId,
		});
		expect(await reasonOf(signTestJwt(claims, poolKey))).toBe("invalid");
	});

	it("accepts RS256 only, even when a JWK does not pin its algorithm", async () => {
		const { alg: _pinned, ...unpinned } = poolKey.jwk;
		setCognitoJwksSourceForTests(async () => ({ keys: [unpinned] }));
		const claims = accessTokenClaims();

		expect(await reasonOf(signTestJwt(claims, poolKey, { alg: "RS384" }))).toBe(
			"invalid",
		);
		await expect(
			verifyCognitoAccessToken(
				signTestJwt(claims, poolKey),
				TEST_COGNITO_CONFIG,
			),
		).resolves.toMatchObject({ uid: TEST_UID });
	});

	it("rejects a token claiming token_use=id with a client_id", async () => {
		expect(
			await reasonOf(
				signTestJwt(accessTokenClaims({ token_use: "id" }), poolKey),
			),
		).toBe("invalid");
	});

	it.each([
		"https://cognito-idp.eu-south-1.amazonaws.com/eu-south-1_OTHERPOOL",
		"https://cognito-idp.eu-west-1.amazonaws.com/eu-west-1_sb2Staging",
		"https://evil.test/eu-south-1_TestPool1",
	])("rejects a token from another issuer (%s)", async (iss) => {
		expect(
			await reasonOf(signTestJwt(accessTokenClaims({ iss }), poolKey)),
		).toBe("invalid");
		// The verifier never fetches a JWKS for a foreign issuer.
		expect(
			jwksRequests.every((uri) => uri === TEST_COGNITO_CONFIG.jwksUri),
		).toBe(true);
	});

	it("rejects a token for another app client", async () => {
		expect(
			await reasonOf(
				signTestJwt(
					accessTokenClaims({ client_id: "otherclient0123456789abcd" }),
					poolKey,
				),
			),
		).toBe("invalid");
	});

	it("rejects HS256 signed with the public key (algorithm confusion)", async () => {
		expect(
			await reasonOf(signHs256WithPublicKey(accessTokenClaims(), poolKey)),
		).toBe("invalid");
	});

	it("rejects alg:none", async () => {
		expect(await reasonOf(unsignedTestJwt(accessTokenClaims(), poolKey))).toBe(
			"invalid",
		);
	});

	it("rejects a token signed by a key that is not in the pool JWKS", async () => {
		expect(await reasonOf(signTestJwt(accessTokenClaims(), rogueKey))).toBe(
			"invalid",
		);
		// Same kid as the pool key, different key material: bad signature.
		expect(
			await reasonOf(
				signTestJwt(accessTokenClaims(), { ...rogueKey, kid: poolKey.kid }),
			),
		).toBe("invalid");
	});

	it("rejects a tampered payload", async () => {
		const [header, , signature] = signTestJwt(
			accessTokenClaims(),
			poolKey,
		).split(".");
		const forged = Buffer.from(
			JSON.stringify(
				accessTokenClaims({ uid: "f3e0f545-c28d-43d0-b154-6dd510402237" }),
			),
		).toString("base64url");
		expect(await reasonOf(`${header}.${forged}.${signature}`)).toBe("invalid");
	});

	it("reports an expired token as expired", async () => {
		const now = nowInSeconds();
		expect(
			await reasonOf(
				signTestJwt(
					accessTokenClaims({ iat: now - 1000, exp: now - 10 }),
					poolKey,
				),
			),
		).toBe("expired");
	});

	it.each([
		["missing", undefined],
		["empty", ""],
		["not a UUID", "not-a-uuid"],
		["a number", 12345],
		["UUID with junk", `${TEST_UID}x`],
	])("signs out a token whose uid is %s", async (_label, uid) => {
		expect(
			await reasonOf(signTestJwt(accessTokenClaims({ uid }), poolKey)),
		).toBe("invalid");
	});

	it("never falls back to sub when uid is missing", async () => {
		const claims = accessTokenClaims({ sub: TEST_UID });
		delete claims.uid;
		expect(await reasonOf(signTestJwt(claims, poolKey))).toBe("invalid");
	});

	it("normalises an upper-case uid to the canonical lower-case form", async () => {
		const identity = await verifyCognitoAccessToken(
			signTestJwt(accessTokenClaims({ uid: TEST_UID.toUpperCase() }), poolKey),
			TEST_COGNITO_CONFIG,
		);
		expect(identity.uid).toBe(TEST_UID);
	});

	it.each([
		["missing", undefined],
		["service_role", "service_role"],
		["anon", "anon"],
	])("rejects a token whose role is %s", async (_label, role) => {
		expect(
			await reasonOf(signTestJwt(accessTokenClaims({ role }), poolKey)),
		).toBe("invalid");
	});

	it.each([
		[false, false],
		["true", false],
		[undefined, false],
		[true, true],
	])("sb_email_verified=%j -> emailVerified %s", async (value, expected) => {
		const identity = await verifyCognitoAccessToken(
			signTestJwt(accessTokenClaims({ sb_email_verified: value }), poolKey),
			TEST_COGNITO_CONFIG,
		);
		expect(identity.emailVerified).toBe(expected);
	});

	it("omits empty profile claims", async () => {
		const identity = await verifyCognitoAccessToken(
			signTestJwt(
				accessTokenClaims({
					sb_email: undefined,
					sb_first_name: "",
					sb_last_name: undefined,
					sb_full_name: "  ",
				}),
				poolKey,
			),
			TEST_COGNITO_CONFIG,
		);
		expect(identity.email).toBeNull();
		expect(identity).not.toHaveProperty("firstName");
		expect(identity).not.toHaveProperty("lastName");
		expect(identity).not.toHaveProperty("fullName");
	});

	it("rejects garbage", async () => {
		for (const token of ["", "abc", "a.b.c", "....."]) {
			expect(await reasonOf(token)).toBe("invalid");
		}
	});

	it("reports an unreachable JWKS as unavailable, not invalid", async () => {
		setCognitoJwksSourceForTests(async () => {
			throw new Error("connect ETIMEDOUT");
		});
		expect(await reasonOf(signTestJwt(accessTokenClaims(), poolKey))).toBe(
			"unavailable",
		);
	});
});
