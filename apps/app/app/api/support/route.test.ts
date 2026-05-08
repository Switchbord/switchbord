import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.hoisted(() => vi.fn());
const resolveCallerWorkspaceMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/auth/server", () => ({
	auth: authMock,
}));

vi.mock("@repo/database", () => ({
	resolveCallerWorkspace: resolveCallerWorkspaceMock,
}));

const SUPPORT_URL = "https://app.switchbord.ai/api/support";

const toUrl = (input: RequestInfo | URL): string => {
	if (typeof input === "string") {
		return input;
	}
	if (input instanceof URL) {
		return input.toString();
	}
	return input.url;
};

const supportRequest = (body: unknown) =>
	new Request(SUPPORT_URL, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			"User-Agent": "Vitest Support Dialog",
			"x-forwarded-for": "203.0.113.10",
			"x-vercel-id": "cdg1::abc123",
		},
		body: JSON.stringify(body),
	});

const originalFetch = globalThis.fetch;

describe("POST /api/support", () => {
	beforeEach(() => {
		authMock.mockReset();
		authMock.mockResolvedValue({
			userId: "user-1",
			user: {
				email: "operator@switchbord.ai",
			},
		});

		vi.stubEnv("LINEAR_API_KEY", "lin_api_test_key");
		vi.stubEnv("LINEAR_TEAM_ID", "team_bord");
		vi.stubEnv("RESEND_API_KEY", "re_test_api_key");
		vi.stubEnv("RESEND_FROM_EMAIL", "info@switchbord.ai");
		resolveCallerWorkspaceMock.mockReset();
		resolveCallerWorkspaceMock.mockResolvedValue({
			id: "workspace_1",
			slug: "resolved-workspace",
			name: "Resolved Workspace",
		});
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		vi.resetModules();
		globalThis.fetch = originalFetch;
	});

	it("returns 401 when the caller is unauthenticated", async () => {
		authMock.mockResolvedValue({ userId: null, user: null });
		const { POST } = await import("./route");

		const response = await POST(
			supportRequest({
				subject: "Test",
				message: "Test",
				type: "question",
				workspaceSlug: "switchbord",
			}),
		);

		expect(response.status).toBe(401);
		expect(await response.json()).toEqual({ error: "unauthenticated" });
	});

	it("creates a Linear issue and sends backup + requester-copy emails", async () => {
		const fetchMock = vi.fn(
			async (input: RequestInfo | URL, init?: RequestInit) => {
				void init;
				const url = toUrl(input);
				if (url === "https://api.linear.app/graphql") {
					return new Response(
						JSON.stringify({
							data: {
								issueCreate: {
									success: true,
									issue: {
										id: "linear-issue-1",
										url: "https://linear.app/switchbord/issue/BORD-999/test",
									},
								},
							},
						}),
						{
							status: 200,
							headers: { "Content-Type": "application/json" },
						},
					);
				}
				if (url === "https://api.resend.com/emails") {
					return new Response(
						JSON.stringify({ id: `re_${fetchMock.mock.calls.length}` }),
						{
							status: 200,
							headers: { "Content-Type": "application/json" },
						},
					);
				}
				throw new Error(`Unexpected fetch URL: ${url}`);
			},
		);
		globalThis.fetch = fetchMock as typeof fetch;

		const { POST } = await import("./route");
		const response = await POST(
			supportRequest({
				type: "bug",
				subject: "Inbox send fails after refresh",
				message: "When I refresh on /inbox, sends fail until a hard reload.",
				workspaceSlug: "acme-workspace",
				sendCopyToRequester: true,
				clientContext: {
					currentPath: "/inbox?conversation=abc123",
					currentHash: "#composer",
					pageTitle: "Switchbord · Inbox",
					appVersion: "0.15.41",
					buildVersion: "123456789abc",
					locale: "en-US",
					timezone: "Europe/Rome",
					viewport: "1920x1080",
					submittedAt: "2026-05-08T13:00:00.000Z",
					userAgent: "Browser UA",
				},
			}),
		);
		const body = (await response.json()) as {
			ok: boolean;
			issue: { id: string; url: string } | null;
		};

		expect(response.status).toBe(200);
		expect(body.ok).toBe(true);
		expect(body.issue?.url).toBe(
			"https://linear.app/switchbord/issue/BORD-999/test",
		);

		const linearCall = fetchMock.mock.calls.find(
			([input]) => toUrl(input) === "https://api.linear.app/graphql",
		);
		expect(linearCall).toBeDefined();
		const linearPayload = JSON.parse(
			(linearCall?.[1]?.body as string | undefined) ?? "{}",
		) as {
			variables?: {
				input?: {
					title?: string;
					labels?: Array<{ name: string }>;
				};
			};
		};
		expect(linearPayload.variables?.input?.title).toBe(
			"[Support] Inbox send fails after refresh",
		);
		expect(linearPayload.variables?.input?.labels).toEqual([{ name: "Bug" }]);

		const resendCalls = fetchMock.mock.calls.filter(
			([input]) => toUrl(input) === "https://api.resend.com/emails",
		);
		expect(resendCalls).toHaveLength(2);

		const backupPayload = JSON.parse(
			(resendCalls[0]?.[1]?.body as string | undefined) ?? "{}",
		) as { to?: string[]; text?: string; subject?: string };
		expect(backupPayload.to).toEqual(["info@switchbord.ai"]);
		expect(backupPayload.subject).toContain("[Support Intake]");
		expect(backupPayload.text).toContain("Workspace slug: resolved-workspace");
		expect(backupPayload.text).toContain(
			"Current window: /inbox?conversation=abc123#composer",
		);
		expect(backupPayload.text).toContain("App version: 0.15.41");
		expect(backupPayload.text).toContain("Build version: 123456789abc");
		expect(backupPayload.text).toContain(
			"Linear issue URL: https://linear.app/switchbord/issue/BORD-999/test",
		);

		const requesterCopyPayload = JSON.parse(
			(resendCalls[1]?.[1]?.body as string | undefined) ?? "{}",
		) as { to?: string[]; subject?: string };
		expect(requesterCopyPayload.to).toEqual(["operator@switchbord.ai"]);
		expect(requesterCopyPayload.subject).toContain("Copy");
	});

	it("accepts intake when LINEAR_API_KEY is missing and still sends backup email", async () => {
		vi.stubEnv("LINEAR_API_KEY", "");

		const fetchMock = vi.fn(
			async (input: RequestInfo | URL, init?: RequestInit) => {
				void init;
				const url = toUrl(input);
				if (url === "https://api.resend.com/emails") {
					return new Response(JSON.stringify({ id: "re_backup_only" }), {
						status: 200,
						headers: { "Content-Type": "application/json" },
					});
				}
				throw new Error(`Unexpected fetch URL: ${url}`);
			},
		);
		globalThis.fetch = fetchMock as typeof fetch;

		const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
		const { POST } = await import("./route");
		const response = await POST(
			supportRequest({
				type: "question",
				subject: "Need onboarding help",
				message: "Where do I configure webhooks?",
				workspaceSlug: "acme-workspace",
			}),
		);
		const body = (await response.json()) as {
			ok: boolean;
			issue: { id: string; url: string } | null;
			channels?: { linear?: string; backupEmail?: string };
		};

		expect(response.status).toBe(200);
		expect(body.ok).toBe(true);
		expect(body.issue).toBeNull();
		expect(body.channels?.linear).toBe("not_configured");
		expect(body.channels?.backupEmail).toBe("sent");

		const linearCallCount = fetchMock.mock.calls.filter(
			([input]) => toUrl(input) === "https://api.linear.app/graphql",
		).length;
		expect(linearCallCount).toBe(0);

		const resendCallCount = fetchMock.mock.calls.filter(
			([input]) => toUrl(input) === "https://api.resend.com/emails",
		).length;
		expect(resendCallCount).toBe(1);
		expect(warnSpy).toHaveBeenCalledWith(
			"[support] LINEAR_API_KEY is not configured — intake will use email backup only",
			expect.objectContaining({
				workspaceSlug: "resolved-workspace",
				type: "question",
			}),
		);
		warnSpy.mockRestore();
	});

	it("returns 502 when both Linear and backup email delivery fail", async () => {
		const fetchMock = vi.fn(
			async (input: RequestInfo | URL, init?: RequestInit) => {
				void init;
				const url = toUrl(input);
				if (url === "https://api.linear.app/graphql") {
					return new Response("linear failure", { status: 500 });
				}
				if (url === "https://api.resend.com/emails") {
					return new Response(JSON.stringify({ message: "resend failed" }), {
						status: 500,
						headers: { "Content-Type": "application/json" },
					});
				}
				throw new Error(`Unexpected fetch URL: ${url}`);
			},
		);
		globalThis.fetch = fetchMock as typeof fetch;

		const { POST } = await import("./route");
		const response = await POST(
			supportRequest({
				type: "bug",
				subject: "Everything fails",
				message: "Linear and Resend are down",
				workspaceSlug: "spoofed-workspace",
			}),
		);
		const body = (await response.json()) as {
			ok: boolean;
			note: string;
			channels: { linear: string; backupEmail: string; requesterCopy: string };
		};

		expect(response.status).toBe(502);
		expect(body.ok).toBe(false);
		expect(body.note).toBe("failed");
		expect(body.channels.linear).toBe("failed");
		expect(body.channels.backupEmail).toBe("failed");
		expect(body.channels.requesterCopy).toBe("not_requested");
	});

	it("uses caller-resolved workspace slug in metadata even if payload slug is spoofed", async () => {
		const fetchMock = vi.fn(
			async (input: RequestInfo | URL, init?: RequestInit) => {
				void init;
				const url = toUrl(input);
				if (url === "https://api.linear.app/graphql") {
					return new Response(
						JSON.stringify({
							data: {
								issueCreate: {
									success: true,
									issue: {
										id: "linear-issue-2",
										url: "https://linear.app/switchbord/issue/BORD-1000/test",
									},
								},
							},
						}),
						{ status: 200, headers: { "Content-Type": "application/json" } },
					);
				}
				if (url === "https://api.resend.com/emails") {
					return new Response(JSON.stringify({ id: "re_metadata" }), {
						status: 200,
						headers: { "Content-Type": "application/json" },
					});
				}
				throw new Error(`Unexpected fetch URL: ${url}`);
			},
		);
		globalThis.fetch = fetchMock as typeof fetch;

		const { POST } = await import("./route");
		const response = await POST(
			supportRequest({
				type: "question",
				subject: "Workspace metadata check",
				message: "Ensure spoofed slug is ignored",
				workspaceSlug: "spoofed-workspace",
			}),
		);
		expect(response.status).toBe(200);

		const linearCall = fetchMock.mock.calls.find(
			([input]) => toUrl(input) === "https://api.linear.app/graphql",
		);
		expect(linearCall).toBeDefined();
		const linearPayload = JSON.parse(
			(linearCall?.[1]?.body as string | undefined) ?? "{}",
		) as {
			variables?: { input?: { description?: string } };
		};
		expect(linearPayload.variables?.input?.description).toContain(
			"**Workspace:** resolved-workspace",
		);
	});

	it("falls back to unknown workspace slug when caller workspace cannot be resolved", async () => {
		resolveCallerWorkspaceMock.mockRejectedValueOnce(
			new Error("no_workspace_access"),
		);

		const fetchMock = vi.fn(
			async (input: RequestInfo | URL, init?: RequestInit) => {
				void init;
				const url = toUrl(input);
				if (url === "https://api.linear.app/graphql") {
					return new Response(
						JSON.stringify({
							data: {
								issueCreate: {
									success: true,
									issue: {
										id: "linear-issue-3",
										url: "https://linear.app/switchbord/issue/BORD-1001/test",
									},
								},
							},
						}),
						{ status: 200, headers: { "Content-Type": "application/json" } },
					);
				}
				if (url === "https://api.resend.com/emails") {
					return new Response(JSON.stringify({ id: "re_unknown_workspace" }), {
						status: 200,
						headers: { "Content-Type": "application/json" },
					});
				}
				throw new Error(`Unexpected fetch URL: ${url}`);
			},
		);
		globalThis.fetch = fetchMock as typeof fetch;

		const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
		const { POST } = await import("./route");
		const response = await POST(
			supportRequest({
				type: "question",
				subject: "Cannot resolve workspace",
				message: "Membership lookup fails",
				workspaceSlug: "spoofed-workspace",
			}),
		);
		expect(response.status).toBe(200);
		expect(warnSpy).toHaveBeenCalledWith(
			"[support] Could not resolve caller workspace membership; using unknown workspace slug",
			expect.objectContaining({ userId: "user-1" }),
		);
		warnSpy.mockRestore();

		const linearCall = fetchMock.mock.calls.find(
			([input]) => toUrl(input) === "https://api.linear.app/graphql",
		);
		expect(linearCall).toBeDefined();
		const linearPayload = JSON.parse(
			(linearCall?.[1]?.body as string | undefined) ?? "{}",
		) as {
			variables?: { input?: { description?: string } };
		};
		expect(linearPayload.variables?.input?.description).toContain(
			"**Workspace:** unknown",
		);
	});

	it("returns validation_error for malformed payloads", async () => {
		const { POST } = await import("./route");
		const response = await POST(
			supportRequest({
				type: "question",
				workspaceSlug: "acme-workspace",
				// missing subject and message
			}),
		);
		const body = (await response.json()) as { error: string };

		expect(response.status).toBe(400);
		expect(body.error).toBe("validation_error");
	});
});
