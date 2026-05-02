import { beforeEach, describe, expect, it, vi } from "vitest";

// Hoisted mocks — must be declared before vi.mock() calls
const exchangeCodeForSessionMock = vi.hoisted(() => vi.fn());
const verifyOtpMock = vi.hoisted(() => vi.fn());
const captureMock = vi.hoisted(() => vi.fn());
const shutdownMock = vi.hoisted(() => vi.fn());
const resolveOperatorWorkspaceAccessMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/auth/server", () => ({
	createServerSupabaseClient: vi.fn().mockResolvedValue({
		auth: {
			exchangeCodeForSession: exchangeCodeForSessionMock,
			verifyOtp: verifyOtpMock,
		},
	}),
}));

vi.mock("@repo/analytics/server", () => ({
	analytics: {
		capture: captureMock,
		shutdown: shutdownMock,
	},
}));

vi.mock("@repo/database", () => ({
	resolveOperatorWorkspaceAccess: resolveOperatorWorkspaceAccessMock,
}));

// Import after mocks are set up
import { GET } from "./route";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const ORIGIN = "http://localhost:3000";

const makeRequest = (searchParams: Record<string, string> = {}) => {
	const url = new URL("/auth/callback", ORIGIN);
	for (const [key, value] of Object.entries(searchParams)) {
		url.searchParams.set(key, value);
	}
	return new Request(url.toString()) as unknown as Parameters<typeof GET>[0];
};

const makeUser = (overrides: Record<string, unknown> = {}) => ({
	id: "user-1",
	email: "test@example.com",
	email_confirmed_at: "2026-04-18T00:00:00.000Z",
	created_at: "2026-04-18T00:00:00.000Z",
	last_sign_in_at: "2026-04-18T00:00:05.000Z",
	app_metadata: { provider: "email" },
	...overrides,
});

const makeSession = (user: Record<string, unknown>) => ({
	user,
	access_token: "at",
	refresh_token: "rt",
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("GET /auth/callback", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		exchangeCodeForSessionMock.mockResolvedValue({
			data: { session: null },
			error: null,
		});
		verifyOtpMock.mockResolvedValue({ error: null });
		shutdownMock.mockResolvedValue(undefined);
	});

	// -----------------------------------------------------------------------
	// No code parameter
	// -----------------------------------------------------------------------

	it("redirects to /sign-in when no code is provided", async () => {
		const request = makeRequest();
		const response = await GET(request);

		expect(response.status).toBe(307);
		const location = response.headers.get("location") ?? "";
		expect(location).toContain("/sign-in");
		expect(location).toContain("error=auth_callback_failed");
	});

	it("verifies OTP token_hash links and redirects to a safe relative next path", async () => {
		const response = await GET(
			makeRequest({
				token_hash: "token-hash",
				type: "recovery",
				next: "/update-password",
			}),
		);

		expect(verifyOtpMock).toHaveBeenCalledWith({
			type: "recovery",
			token_hash: "token-hash",
		});
		expect(response.status).toBe(307);
		const location = response.headers.get("location") ?? "";
		expect(new URL(location).pathname).toBe("/update-password");
	});

	it("verifies OTP token_hash invite links and preserves safe relative next path from redirect_to", async () => {
		const url = new URL("/auth/callback", ORIGIN);
		url.searchParams.set("token_hash", "token-hash");
		url.searchParams.set("type", "signup");
		url.searchParams.set(
			"redirect_to",
			"http://localhost:3000/auth/callback?next=%2Finvite%2Finvite-123",
		);

		const response = await GET(
			new Request(url.toString()) as unknown as Parameters<typeof GET>[0],
		);

		expect(verifyOtpMock).toHaveBeenCalledWith({
			type: "signup",
			token_hash: "token-hash",
		});
		expect(response.status).toBe(307);
		const location = response.headers.get("location") ?? "";
		expect(new URL(location).pathname).toBe("/invite/invite-123");
	});

	it.each([
		"https://evil.com/phish",
		"/\\evil.com",
		"/%2fevil.com",
		"/invite/../admin",
		"/invite/%2e%2e/admin",
		"/invite/%2e%2e%2fadmin",
	])("blocks unsafe next param %s for OTP token_hash links", async (next) => {
		const response = await GET(
			makeRequest({
				token_hash: "token-hash",
				type: "recovery",
				next,
			}),
		);

		expect(response.status).toBe(307);
		const location = response.headers.get("location") ?? "";
		expect(new URL(location).origin).toBe(ORIGIN);
		expect(new URL(location).pathname).toBe("/");
	});

	it("preserves invite acceptance redirects after email confirmation without auto-accepting by email", async () => {
		const user = makeUser({ app_metadata: { provider: "email" } });
		exchangeCodeForSessionMock.mockResolvedValue({
			data: { session: makeSession(user) },
			error: null,
		});

		const response = await GET(
			makeRequest({ code: "signup-code", next: "/invite/invite-123" }),
		);

		expect(response.status).toBe(307);
		const location = response.headers.get("location") ?? "";
		expect(new URL(location).pathname).toBe("/invite/invite-123");
		expect(resolveOperatorWorkspaceAccessMock).not.toHaveBeenCalled();
	});

	it("preserves password update redirect after a recovery code exchange", async () => {
		const user = makeUser({ app_metadata: { provider: "email" } });
		exchangeCodeForSessionMock.mockResolvedValue({
			data: { session: makeSession(user) },
			error: null,
		});
		resolveOperatorWorkspaceAccessMock.mockResolvedValue({
			status: "no_workspace",
			nextStep: "Create a workspace to get started.",
		});

		const response = await GET(
			makeRequest({ code: "recovery-code", next: "/update-password" }),
		);

		expect(response.status).toBe(307);
		const location = response.headers.get("location") ?? "";
		expect(new URL(location).pathname).toBe("/update-password");
	});

	it.each([
		"/invite/../admin",
		"/invite/%2e%2e/admin",
		"/invite/%2e%2e%2fadmin",
	])("does not skip workspace access resolution for unsafe invite next param %s", async (next) => {
		const user = makeUser({ app_metadata: { provider: "email" } });
		exchangeCodeForSessionMock.mockResolvedValue({
			data: { session: makeSession(user) },
			error: null,
		});
		resolveOperatorWorkspaceAccessMock.mockResolvedValue({
			status: "no_workspace",
			nextStep: "Create a workspace to get started.",
		});

		const response = await GET(makeRequest({ code: "signup-code", next }));

		expect(resolveOperatorWorkspaceAccessMock).toHaveBeenCalledTimes(1);
		expect(response.status).toBe(307);
		const location = response.headers.get("location") ?? "";
		expect(new URL(location).pathname).toBe("/create-workspace");
	});

	// -----------------------------------------------------------------------
	// Code exchange failure
	// -----------------------------------------------------------------------

	it("redirects to /sign-in when code exchange returns an error", async () => {
		exchangeCodeForSessionMock.mockResolvedValue({
			data: { session: null },
			error: { message: "invalid code" },
		});

		const request = makeRequest({ code: "bad-code" });
		const response = await GET(request);

		expect(response.status).toBe(307);
		const location = response.headers.get("location") ?? "";
		expect(location).toContain("/sign-in");
	});

	it("redirects to /sign-in when code exchange returns no session", async () => {
		exchangeCodeForSessionMock.mockResolvedValue({
			data: { session: null },
			error: null,
		});

		const request = makeRequest({ code: "some-code" });
		const response = await GET(request);

		expect(response.status).toBe(307);
		const location = response.headers.get("location") ?? "";
		expect(location).toContain("/sign-in");
	});

	// -----------------------------------------------------------------------
	// Workspace access routing
	// -----------------------------------------------------------------------

	describe("workspace access routing", () => {
		const setupSuccessfulAuth = (
			userOverrides: Record<string, unknown> = {},
		) => {
			const user = makeUser(userOverrides);
			const session = makeSession(user);
			exchangeCodeForSessionMock.mockResolvedValue({
				data: { session },
				error: null,
			});
			return { user, session };
		};

		it("redirects to /create-workspace when user has no workspace", async () => {
			setupSuccessfulAuth();
			resolveOperatorWorkspaceAccessMock.mockResolvedValue({
				status: "no_workspace",
				nextStep: "Create a workspace to get started.",
			});

			const request = makeRequest({ code: "valid-code" });
			const response = await GET(request);

			expect(response.status).toBe(307);
			const location = response.headers.get("location") ?? "";
			expect(new URL(location).pathname).toBe("/create-workspace");
		});

		it("redirects to /pending-access when user has pending access", async () => {
			setupSuccessfulAuth();
			resolveOperatorWorkspaceAccessMock.mockResolvedValue({
				status: "pending_access",
				nextStep: "Confirm the account email before workspace provisioning.",
			});

			const request = makeRequest({ code: "valid-code" });
			const response = await GET(request);

			expect(response.status).toBe(307);
			const location = response.headers.get("location") ?? "";
			expect(new URL(location).pathname).toBe("/pending-access");
		});

		it("redirects active user to root (/) when no next param", async () => {
			setupSuccessfulAuth();
			resolveOperatorWorkspaceAccessMock.mockResolvedValue({
				status: "active",
				workspace: { id: "ws-1", slug: "acme", name: "Acme" },
				role: "owner",
				nextStep: "Continue to workspace setup.",
			});

			const request = makeRequest({ code: "valid-code" });
			const response = await GET(request);

			expect(response.status).toBe(307);
			const location = response.headers.get("location") ?? "";
			expect(new URL(location).pathname).toBe("/");
		});

		it("redirects active user to safe next param when provided", async () => {
			setupSuccessfulAuth();
			resolveOperatorWorkspaceAccessMock.mockResolvedValue({
				status: "active",
				workspace: { id: "ws-1", slug: "acme", name: "Acme" },
				role: "owner",
				nextStep: "Continue to workspace setup.",
			});

			const request = makeRequest({ code: "valid-code", next: "/inbox" });
			const response = await GET(request);

			expect(response.status).toBe(307);
			const location = response.headers.get("location") ?? "";
			expect(new URL(location).pathname).toBe("/inbox");
		});

		it("ignores next param for no_workspace users and redirects to /create-workspace", async () => {
			setupSuccessfulAuth();
			resolveOperatorWorkspaceAccessMock.mockResolvedValue({
				status: "no_workspace",
				nextStep: "Create a workspace to get started.",
			});

			const request = makeRequest({
				code: "valid-code",
				next: "/inbox",
			});
			const response = await GET(request);

			expect(response.status).toBe(307);
			const location = response.headers.get("location") ?? "";
			expect(new URL(location).pathname).toBe("/create-workspace");
		});

		it("ignores next param for pending_access users and redirects to /pending-access", async () => {
			setupSuccessfulAuth();
			resolveOperatorWorkspaceAccessMock.mockResolvedValue({
				status: "pending_access",
				nextStep: "Confirm the account email before workspace provisioning.",
			});

			const request = makeRequest({
				code: "valid-code",
				next: "/settings",
			});
			const response = await GET(request);

			expect(response.status).toBe(307);
			const location = response.headers.get("location") ?? "";
			expect(new URL(location).pathname).toBe("/pending-access");
		});
	});

	// -----------------------------------------------------------------------
	// Open redirect prevention
	// -----------------------------------------------------------------------

	describe("open redirect prevention", () => {
		const setupActiveUser = () => {
			const user = makeUser();
			exchangeCodeForSessionMock.mockResolvedValue({
				data: { session: makeSession(user) },
				error: null,
			});
			resolveOperatorWorkspaceAccessMock.mockResolvedValue({
				status: "active",
				workspace: { id: "ws-1", slug: "acme", name: "Acme" },
				role: "owner",
				nextStep: "ok",
			});
		};

		it("blocks external URL in next param", async () => {
			setupActiveUser();

			const request = makeRequest({
				code: "valid-code",
				next: "https://evil.com/phish",
			});
			const response = await GET(request);

			expect(response.status).toBe(307);
			const location = response.headers.get("location") ?? "";
			expect(new URL(location).pathname).toBe("/");
		});

		it("blocks protocol-relative URL in next param", async () => {
			setupActiveUser();

			const request = makeRequest({
				code: "valid-code",
				next: "//evil.com",
			});
			const response = await GET(request);

			expect(response.status).toBe(307);
			const location = response.headers.get("location") ?? "";
			expect(new URL(location).pathname).toBe("/");
		});

		it("allows same-origin relative paths", async () => {
			setupActiveUser();

			const request = makeRequest({
				code: "valid-code",
				next: "/settings/channel",
			});
			const response = await GET(request);

			expect(response.status).toBe(307);
			const location = response.headers.get("location") ?? "";
			expect(new URL(location).pathname).toBe("/settings/channel");
		});

		it("allows localhost as trusted host", async () => {
			setupActiveUser();

			const request = makeRequest({
				code: "valid-code",
				next: "http://localhost:3000/inbox",
			});
			const response = await GET(request);

			expect(response.status).toBe(307);
			const location = response.headers.get("location") ?? "";
			expect(new URL(location).hostname).toBe("localhost");
		});
	});

	// -----------------------------------------------------------------------
	// Error fallback
	// -----------------------------------------------------------------------

	describe("error fallback", () => {
		it("falls back to safe next when resolveOperatorWorkspaceAccess throws", async () => {
			const user = makeUser();
			exchangeCodeForSessionMock.mockResolvedValue({
				data: { session: makeSession(user) },
				error: null,
			});
			resolveOperatorWorkspaceAccessMock.mockRejectedValue(
				new Error("DB connection failed"),
			);

			const request = makeRequest({ code: "valid-code", next: "/inbox" });
			const response = await GET(request);

			expect(response.status).toBe(307);
			const location = response.headers.get("location") ?? "";
			expect(new URL(location).pathname).toBe("/inbox");
		});

		it("falls back to root when resolveOperatorWorkspaceAccess throws and next is unsafe", async () => {
			const user = makeUser();
			exchangeCodeForSessionMock.mockResolvedValue({
				data: { session: makeSession(user) },
				error: null,
			});
			resolveOperatorWorkspaceAccessMock.mockRejectedValue(
				new Error("DB connection failed"),
			);

			const request = makeRequest({
				code: "valid-code",
				next: "https://evil.com",
			});
			const response = await GET(request);

			expect(response.status).toBe(307);
			const location = response.headers.get("location") ?? "";
			expect(new URL(location).pathname).toBe("/");
		});
	});

	// -----------------------------------------------------------------------
	// Analytics
	// -----------------------------------------------------------------------

	describe("analytics events", () => {
		it("fires user_authenticated on successful code exchange", async () => {
			const user = makeUser();
			exchangeCodeForSessionMock.mockResolvedValue({
				data: { session: makeSession(user) },
				error: null,
			});
			resolveOperatorWorkspaceAccessMock.mockResolvedValue({
				status: "active",
				workspace: { id: "ws-1", slug: "acme", name: "Acme" },
				role: "owner",
				nextStep: "ok",
			});

			await GET(makeRequest({ code: "valid-code" }));

			expect(captureMock).toHaveBeenCalledWith(
				expect.objectContaining({
					event: "user_authenticated",
					distinctId: "user-1",
				}),
			);
		});

		it("fires user_signed_up for new accounts (created_at ≈ last_sign_in_at)", async () => {
			const user = makeUser({
				created_at: "2026-04-18T00:00:00.000Z",
				last_sign_in_at: "2026-04-18T00:00:03.000Z",
			});
			exchangeCodeForSessionMock.mockResolvedValue({
				data: { session: makeSession(user) },
				error: null,
			});
			resolveOperatorWorkspaceAccessMock.mockResolvedValue({
				status: "active",
				workspace: { id: "ws-1", slug: "acme", name: "Acme" },
				role: "owner",
				nextStep: "ok",
			});

			await GET(makeRequest({ code: "valid-code" }));

			expect(captureMock).toHaveBeenCalledWith(
				expect.objectContaining({
					event: "user_signed_up",
					distinctId: "user-1",
				}),
			);
		});

		it("does not fire user_signed_up for returning users", async () => {
			const user = makeUser({
				created_at: "2026-01-01T00:00:00.000Z",
				last_sign_in_at: "2026-04-18T00:00:00.000Z",
			});
			exchangeCodeForSessionMock.mockResolvedValue({
				data: { session: makeSession(user) },
				error: null,
			});
			resolveOperatorWorkspaceAccessMock.mockResolvedValue({
				status: "active",
				workspace: { id: "ws-1", slug: "acme", name: "Acme" },
				role: "owner",
				nextStep: "ok",
			});

			await GET(makeRequest({ code: "valid-code" }));

			const signUpCall = captureMock.mock.calls.find(
				(call: unknown[]) =>
					(call[0] as { event?: string }).event === "user_signed_up",
			);
			expect(signUpCall).toBeUndefined();
		});
	});

	// -----------------------------------------------------------------------
	// Both auth paths (password sign-up & magic link) go through the same
	// code exchange flow, so the routing logic is validated above.
	// The following tests verify the code exchange path works identically
	// regardless of the provider that set up the redirect.
	// -----------------------------------------------------------------------

	describe("password and magic-link paths", () => {
		it("routes no_workspace user to /create-workspace via email provider (password sign-up)", async () => {
			const user = makeUser({
				app_metadata: { provider: "email" },
			});
			exchangeCodeForSessionMock.mockResolvedValue({
				data: { session: makeSession(user) },
				error: null,
			});
			resolveOperatorWorkspaceAccessMock.mockResolvedValue({
				status: "no_workspace",
				nextStep: "Create a workspace to get started.",
			});

			const request = makeRequest({ code: "pw-signup-code" });
			const response = await GET(request);

			expect(response.status).toBe(307);
			const location = response.headers.get("location") ?? "";
			expect(new URL(location).pathname).toBe("/create-workspace");
		});

		it("routes no_workspace user to /create-workspace via magic provider (magic link)", async () => {
			const user = makeUser({
				app_metadata: { provider: "magic_link" },
			});
			exchangeCodeForSessionMock.mockResolvedValue({
				data: { session: makeSession(user) },
				error: null,
			});
			resolveOperatorWorkspaceAccessMock.mockResolvedValue({
				status: "no_workspace",
				nextStep: "Create a workspace to get started.",
			});

			const request = makeRequest({ code: "magic-link-code" });
			const response = await GET(request);

			expect(response.status).toBe(307);
			const location = response.headers.get("location") ?? "";
			expect(new URL(location).pathname).toBe("/create-workspace");
		});

		it("routes active user to next param for both email and magic_link providers", async () => {
			for (const provider of ["email", "magic_link"]) {
				vi.clearAllMocks();
				shutdownMock.mockResolvedValue(undefined);

				const user = makeUser({
					app_metadata: { provider },
				});
				exchangeCodeForSessionMock.mockResolvedValue({
					data: { session: makeSession(user) },
					error: null,
				});
				resolveOperatorWorkspaceAccessMock.mockResolvedValue({
					status: "active",
					workspace: { id: "ws-1", slug: "acme", name: "Acme" },
					role: "owner",
					nextStep: "ok",
				});

				const request = makeRequest({
					code: "some-code",
					next: "/setup",
				});
				const response = await GET(request);

				expect(response.status).toBe(307);
				const location = response.headers.get("location") ?? "";
				expect(new URL(location).pathname).toBe("/setup");
			}
		});
	});
});
