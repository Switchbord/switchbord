import { beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.hoisted(() => vi.fn());
const resolveAccessMock = vi.hoisted(() => vi.fn());
const createAdminClientMock = vi.hoisted(() => vi.fn());
const recordConsentOverrideMock = vi.hoisted(() => vi.fn());
const captureExceptionMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/auth/server", () => ({
	auth: authMock,
}));

vi.mock("@/lib/operator-access", () => ({
	resolveOperatorWorkspaceAccessForRequest: resolveAccessMock,
}));

vi.mock("@repo/database", () => ({
	createAdminClient: createAdminClientMock,
	recordConsentOverride: recordConsentOverrideMock,
}));

vi.mock("@repo/observability/error", () => ({
	captureException: captureExceptionMock,
}));

import { POST } from "./route";

const routeContext = (conversationId = "conv-1") => ({
	params: Promise.resolve({ conversationId }),
});

const request = (body: unknown, pathConversationId = "conv-1") =>
	new Request(
		`http://localhost/api/inbox/conversations/${pathConversationId}/consent-override`,
		{
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		},
	);

// Minimal conversation-lookup admin client: .from().select().eq().eq().maybeSingle()
const adminWithConversation = (
	row: Record<string, unknown> | null,
	error: { message: string } | null = null,
) => ({
	from: () => ({
		select: () => ({
			eq: () => ({
				eq: () => ({
					maybeSingle: async () => ({ data: row, error }),
				}),
			}),
		}),
	}),
});

describe("POST /api/inbox/conversations/[conversationId]/consent-override", () => {
	beforeEach(() => {
		authMock.mockReset();
		resolveAccessMock.mockReset();
		createAdminClientMock.mockReset();
		recordConsentOverrideMock.mockReset();
		captureExceptionMock.mockReset();

		authMock.mockResolvedValue({
			userId: "user-1",
			user: {
				email: "operator@example.com",
				email_confirmed_at: "now",
				user_metadata: { first_name: "Nadia", last_name: "Operator" },
			},
		});
		resolveAccessMock.mockResolvedValue({
			status: "active",
			workspace: { id: "ws-1" },
		});
		createAdminClientMock.mockReturnValue(
			adminWithConversation({
				id: "conv-1",
				workspace_id: "ws-1",
				contact_id: "contact-1",
				channel_id: "channel-1",
			}),
		);
		recordConsentOverrideMock.mockResolvedValue({
			status: "applied",
			event: { id: "consent-event-1" },
			previousConsentState: "opted_out",
		});
	});

	it("records an override with the operator identity and optional reason", async () => {
		const response = await POST(
			request({ reason: "  Customer confirmed by phone  " }),
			routeContext(),
		);

		expect(response.status).toBe(200);
		await expect(response.json()).resolves.toEqual({
			ok: true,
			consentState: "opted_in",
			previousConsentState: "opted_out",
			eventId: "consent-event-1",
		});
		expect(recordConsentOverrideMock).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			contactId: "contact-1",
			channelId: "channel-1",
			overriddenBy: "user-1",
			overriddenByName: "Nadia Operator",
			reason: "  Customer confirmed by phone  ",
		});
	});

	it("works with no reason supplied (reason field is optional)", async () => {
		const response = await POST(request({}), routeContext());

		expect(response.status).toBe(200);
		expect(recordConsentOverrideMock).toHaveBeenCalledWith(
			expect.objectContaining({
				contactId: "contact-1",
				overriddenBy: "user-1",
				reason: null,
			}),
		);
	});

	it("falls back to operator email when no name metadata is present", async () => {
		authMock.mockResolvedValue({
			userId: "user-1",
			user: { email: "ops@example.com", email_confirmed_at: "now" },
		});

		await POST(request({}), routeContext());

		expect(recordConsentOverrideMock).toHaveBeenCalledWith(
			expect.objectContaining({ overriddenByName: "ops@example.com" }),
		);
	});

	it("returns 409 contact_blocked when the override targets a hard-blocked contact", async () => {
		recordConsentOverrideMock.mockResolvedValue({
			status: "blocked",
			previousConsentState: "opted_out",
		});

		const response = await POST(request({}), routeContext());

		expect(response.status).toBe(409);
		await expect(response.json()).resolves.toMatchObject({
			error: "contact_blocked",
		});
	});

	it("returns 401 for unauthenticated operators and records nothing", async () => {
		authMock.mockResolvedValue({ userId: null, user: null });

		const response = await POST(request({}), routeContext());

		expect(response.status).toBe(401);
		expect(recordConsentOverrideMock).not.toHaveBeenCalled();
	});

	it("returns 403 when the operator has no active workspace", async () => {
		resolveAccessMock.mockResolvedValue({
			status: "inactive",
			workspace: null,
		});

		const response = await POST(request({}), routeContext());

		expect(response.status).toBe(403);
		expect(recordConsentOverrideMock).not.toHaveBeenCalled();
	});

	it("returns 404 when the conversation has no contact in this workspace", async () => {
		createAdminClientMock.mockReturnValue(adminWithConversation(null));

		const response = await POST(request({}), routeContext());

		expect(response.status).toBe(404);
		expect(recordConsentOverrideMock).not.toHaveBeenCalled();
	});

	it("rejects an over-long reason with 400", async () => {
		const response = await POST(
			request({ reason: "x".repeat(1001) }),
			routeContext(),
		);

		expect(response.status).toBe(400);
		expect(recordConsentOverrideMock).not.toHaveBeenCalled();
	});
});
