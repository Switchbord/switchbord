/**
 * BORD-1112: refresh through GetTokensFromRefreshToken.
 *
 * Two layers: a fake `send` for outcome mapping, and the real pinned SDK client
 * driven through an in-memory request handler (no network, no AWS credentials)
 * to prove the wire shape: unsigned public operation, eu-south-1 endpoint,
 * ClientSecret in the body, two attempts at most.
 */
import { Readable } from "node:stream";
import {
	GetTokensFromRefreshTokenCommand,
	InternalErrorException,
	NotAuthorizedException,
	TooManyRequestsException,
	UserNotFoundException,
} from "@aws-sdk/client-cognito-identity-provider";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	COGNITO_CLIENT_MAX_ATTEMPTS,
	type CognitoClient,
	computeSecretHash,
	createCognitoClient,
	getCognitoClient,
	setCognitoClientForTests,
} from "./client";
import { TEST_COGNITO_CONFIG, testRefreshToken } from "./test-fixtures";
import { refreshCognitoTokens } from "./tokens";

const REFRESH = testRefreshToken("refresh");
const metadata = { $metadata: { httpStatusCode: 400 } };

const fakeClient = (send: (command: unknown, options?: unknown) => unknown) =>
	({ send: vi.fn(send) }) as unknown as CognitoClient & {
		send: ReturnType<typeof vi.fn>;
	};

afterEach(() => {
	setCognitoClientForTests(null);
	vi.unstubAllEnvs();
});

describe("refreshCognitoTokens (fake client)", () => {
	it("sends ClientId, ClientSecret and the refresh token, and returns the new access token", async () => {
		const client = fakeClient(async () => ({
			AuthenticationResult: {
				AccessToken: "new.access.token",
				IdToken: "dropped.id.token",
				ExpiresIn: 900,
				TokenType: "Bearer",
			},
		}));

		await expect(
			refreshCognitoTokens(REFRESH, TEST_COGNITO_CONFIG, { client }),
		).resolves.toEqual({
			kind: "refreshed",
			accessToken: "new.access.token",
			refreshToken: null,
			expiresIn: 900,
		});

		const [command, options] = client.send.mock.calls[0] ?? [];
		expect(command).toBeInstanceOf(GetTokensFromRefreshTokenCommand);
		expect((command as GetTokensFromRefreshTokenCommand).input).toEqual({
			ClientId: TEST_COGNITO_CONFIG.clientId,
			ClientSecret: TEST_COGNITO_CONFIG.clientSecret,
			RefreshToken: REFRESH,
		});
		expect(
			(options as { abortSignal?: AbortSignal }).abortSignal,
		).toBeInstanceOf(AbortSignal);
	});

	it("returns a rotated refresh token when Cognito sends one", async () => {
		const client = fakeClient(async () => ({
			AuthenticationResult: {
				AccessToken: "new.access.token",
				RefreshToken: "rotated.refresh.token",
				ExpiresIn: 900,
			},
		}));
		const result = await refreshCognitoTokens(REFRESH, TEST_COGNITO_CONFIG, {
			client,
		});
		expect(result).toMatchObject({
			kind: "refreshed",
			refreshToken: "rotated.refresh.token",
		});
	});

	it.each([
		new NotAuthorizedException({
			message: "Refresh Token has been revoked",
			...metadata,
		}),
		new UserNotFoundException({ message: "User does not exist.", ...metadata }),
	])("maps %s to revoked", async (error) => {
		const client = fakeClient(async () => {
			throw error;
		});
		await expect(
			refreshCognitoTokens(REFRESH, TEST_COGNITO_CONFIG, { client }),
		).resolves.toEqual({ kind: "revoked" });
	});

	it.each([
		new TooManyRequestsException({ message: "Rate exceeded", ...metadata }),
		new InternalErrorException({
			message: "Internal error",
			$metadata: { httpStatusCode: 500 },
		}),
		new TypeError("fetch failed"),
		Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" }),
	])("maps %s to unavailable(error)", async (error) => {
		const client = fakeClient(async () => {
			throw error;
		});
		await expect(
			refreshCognitoTokens(REFRESH, TEST_COGNITO_CONFIG, { client }),
		).resolves.toEqual({ kind: "unavailable", reason: "error" });
	});

	it("treats a response without an access token as unavailable(error)", async () => {
		const client = fakeClient(async () => ({ AuthenticationResult: {} }));
		await expect(
			refreshCognitoTokens(REFRESH, TEST_COGNITO_CONFIG, { client }),
		).resolves.toEqual({ kind: "unavailable", reason: "error" });
	});

	it("gives up at the deadline, aborts the request and reports a timeout", async () => {
		let signal: AbortSignal | undefined;
		const client = fakeClient((_command, options) => {
			signal = (options as { abortSignal?: AbortSignal }).abortSignal;
			return new Promise(() => undefined);
		});
		const started = Date.now();

		await expect(
			refreshCognitoTokens(REFRESH, TEST_COGNITO_CONFIG, {
				client,
				timeoutMs: 50,
			}),
		).resolves.toEqual({ kind: "unavailable", reason: "timeout" });
		expect(Date.now() - started).toBeLessThan(1000);
		expect(signal?.aborted).toBe(true);
	});

	it("uses the AUTH_PROXY_GETUSER_TIMEOUT_MS bound by default", async () => {
		vi.stubEnv("AUTH_PROXY_GETUSER_TIMEOUT_MS", "250");
		const client = fakeClient(() => new Promise(() => undefined));
		const started = Date.now();
		await expect(
			refreshCognitoTokens(REFRESH, TEST_COGNITO_CONFIG, { client }),
		).resolves.toEqual({ kind: "unavailable", reason: "timeout" });
		const elapsed = Date.now() - started;
		expect(elapsed).toBeGreaterThanOrEqual(240);
		expect(elapsed).toBeLessThan(2000);
	});

	it("uses the injected test client when none is passed", async () => {
		const client = fakeClient(async () => ({
			AuthenticationResult: { AccessToken: "injected.access.token" },
		}));
		setCognitoClientForTests(client);
		expect(getCognitoClient(TEST_COGNITO_CONFIG)).toBe(client);
		await expect(
			refreshCognitoTokens(REFRESH, TEST_COGNITO_CONFIG),
		).resolves.toMatchObject({ accessToken: "injected.access.token" });
	});

	it("never puts token values in logs", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const error = vi
			.spyOn(console, "error")
			.mockImplementation(() => undefined);
		const client = fakeClient(async () => {
			throw new NotAuthorizedException({
				message: `bad ${REFRESH}`,
				...metadata,
			});
		});
		await refreshCognitoTokens(REFRESH, TEST_COGNITO_CONFIG, { client });
		const logged = [...warn.mock.calls, ...error.mock.calls].flat().join(" ");
		expect(logged).not.toContain(REFRESH);
		warn.mockRestore();
		error.mockRestore();
	});
});

interface CapturedRequest {
	readonly hostname: string;
	readonly path: string;
	readonly headers: Record<string, string>;
	readonly body: string;
}

const inMemoryHandler = (
	reply: (attempt: number) => {
		status: number;
		body: unknown;
		headers?: Record<string, string>;
	},
) => {
	const requests: CapturedRequest[] = [];
	const handler = {
		handle: async (request: {
			hostname: string;
			path: string;
			headers: Record<string, string>;
			body?: unknown;
		}) => {
			const body =
				typeof request.body === "string"
					? request.body
					: request.body instanceof Uint8Array
						? Buffer.from(request.body).toString("utf8")
						: "";
			requests.push({
				hostname: request.hostname,
				path: request.path,
				headers: Object.fromEntries(
					Object.entries(request.headers).map(([key, value]) => [
						key.toLowerCase(),
						value,
					]),
				),
				body,
			});
			const { status, body: replyBody, headers } = reply(requests.length);
			return {
				response: {
					statusCode: status,
					headers: {
						"content-type": "application/x-amz-json-1.1",
						...headers,
					},
					body: Readable.from([Buffer.from(JSON.stringify(replyBody))]),
				},
			};
		},
		updateHttpClientConfig: () => undefined,
		httpHandlerConfigs: () => ({}),
	};
	return { handler, requests };
};

describe("Cognito SDK client wire shape (in-memory handler, no credentials)", () => {
	it("sends an unsigned GetTokensFromRefreshToken to cognito-idp.eu-south-1", async () => {
		// No AWS credentials anywhere: public operations must not need them.
		vi.stubEnv("AWS_ACCESS_KEY_ID", "");
		vi.stubEnv("AWS_SECRET_ACCESS_KEY", "");
		vi.stubEnv("AWS_PROFILE", "sb12-auth-test-profile-that-does-not-exist");
		const { handler, requests } = inMemoryHandler(() => ({
			status: 200,
			body: {
				AuthenticationResult: {
					AccessToken: "wire.access.token",
					ExpiresIn: 900,
					TokenType: "Bearer",
				},
			},
		}));
		const client = createCognitoClient(TEST_COGNITO_CONFIG, {
			requestHandler: handler,
		});

		await expect(
			refreshCognitoTokens(REFRESH, TEST_COGNITO_CONFIG, { client }),
		).resolves.toMatchObject({
			kind: "refreshed",
			accessToken: "wire.access.token",
		});

		expect(requests).toHaveLength(1);
		const [request] = requests;
		expect(request?.hostname).toBe("cognito-idp.eu-south-1.amazonaws.com");
		expect(request?.headers["x-amz-target"]).toBe(
			"AWSCognitoIdentityProviderService.GetTokensFromRefreshToken",
		);
		expect(request?.headers).not.toHaveProperty("authorization");
		expect(JSON.parse(request?.body ?? "{}")).toEqual({
			ClientId: TEST_COGNITO_CONFIG.clientId,
			ClientSecret: TEST_COGNITO_CONFIG.clientSecret,
			RefreshToken: REFRESH,
		});
	});

	it("maps a revoked refresh token (400 NotAuthorizedException) to revoked without retrying", async () => {
		const { handler, requests } = inMemoryHandler(() => ({
			status: 400,
			headers: { "x-amzn-errortype": "NotAuthorizedException" },
			body: {
				__type: "NotAuthorizedException",
				message: "Refresh Token has been revoked",
			},
		}));
		const client = createCognitoClient(TEST_COGNITO_CONFIG, {
			requestHandler: handler,
		});
		await expect(
			refreshCognitoTokens(REFRESH, TEST_COGNITO_CONFIG, { client }),
		).resolves.toEqual({ kind: "revoked" });
		expect(requests).toHaveLength(1);
	});

	it(`retries a 500 at most ${COGNITO_CLIENT_MAX_ATTEMPTS} attempts in total`, async () => {
		const { handler, requests } = inMemoryHandler(() => ({
			status: 500,
			headers: { "x-amzn-errortype": "InternalErrorException" },
			body: { __type: "InternalErrorException", message: "boom" },
		}));
		const client = createCognitoClient(TEST_COGNITO_CONFIG, {
			requestHandler: handler,
		});
		await expect(
			refreshCognitoTokens(REFRESH, TEST_COGNITO_CONFIG, {
				client,
				timeoutMs: 5000,
			}),
		).resolves.toEqual({ kind: "unavailable", reason: "error" });
		expect(COGNITO_CLIENT_MAX_ATTEMPTS).toBe(2);
		expect(requests).toHaveLength(2);
	});
});

describe("computeSecretHash", () => {
	it("is base64(HMAC-SHA256(clientSecret, username + clientId)) (golden vector)", () => {
		expect(
			computeSecretHash("operator@example.test", TEST_COGNITO_CONFIG),
		).toBe("ZVRDgazqH9CbgVZhcw7JCF08XwmsbW1PhV8PFl+SxKE=");
	});
});
