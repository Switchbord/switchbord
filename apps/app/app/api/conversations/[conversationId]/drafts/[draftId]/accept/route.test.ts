import { auth } from "@repo/auth/server";
import {
	appendOutboundMessage,
	claimAcceptDraftInSupabase,
	createAdminClient,
} from "@repo/database";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";
import { POST } from "./route";

vi.mock("@repo/auth/server", () => ({ auth: vi.fn() }));
vi.mock("@/lib/operator-access", () => ({
	resolveOperatorWorkspaceAccessForRequest: vi.fn(),
}));
vi.mock("@repo/database", () => ({
	appendOutboundMessage: vi.fn(),
	claimAcceptDraftInSupabase: vi.fn(),
	createAdminClient: vi.fn(),
}));

const authMock = vi.mocked(auth);
const accessMock = vi.mocked(resolveOperatorWorkspaceAccessForRequest);
const claimMock = vi.mocked(claimAcceptDraftInSupabase);
const appendMock = vi.mocked(appendOutboundMessage);
const createAdminMock = vi.mocked(createAdminClient);

const request = new Request(
	"http://localhost/api/conversations/conversation-1/drafts/draft-1/accept",
	{ method: "POST" },
);
const context = {
	params: Promise.resolve({
		conversationId: "conversation-1",
		draftId: "draft-1",
	}),
};

const setupAuth = () => {
	authMock.mockResolvedValue({
		userId: "user-1",
		user: {
			email: "ada@example.com",
			email_confirmed_at: "2026-01-01T00:00:00.000Z",
			user_metadata: { first_name: "Ada", last_name: "Lovelace" },
		},
	} as never);
	accessMock.mockResolvedValue({
		status: "active",
		workspace: { id: "ws-1" },
	} as never);
	createAdminMock.mockReturnValue({ rpc: vi.fn() } as never);
};

describe("POST draft accept", () => {
	beforeEach(() => {
		vi.resetAllMocks();
		setupAuth();
	});

	it("delegates atomic accept/send to the DB-owned RPC adapter", async () => {
		claimMock.mockResolvedValue({
			action: "accepted",
			draftId: "draft-1",
			messageId: "message-1",
			outboxJobId: "job-1",
		} as never);

		const response = await POST(request, context);

		expect(response.status).toBe(201);
		expect(await response.json()).toEqual({ messageId: "message-1" });
		expect(claimMock).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				workspaceId: "ws-1",
				conversationId: "conversation-1",
				draftId: "draft-1",
				userId: "user-1",
				authorLabel: "Ada Lovelace",
			}),
		);
		expect(appendMock).not.toHaveBeenCalled();
	});

	it("is idempotent when the draft was already accepted", async () => {
		claimMock.mockResolvedValue({
			action: "already_accepted",
			draftId: "draft-1",
			messageId: "message-1",
			outboxJobId: "job-1",
		} as never);

		const response = await POST(request, context);

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			ok: true,
			alreadyAccepted: true,
			draftId: "draft-1",
			messageId: "message-1",
		});
		expect(appendMock).not.toHaveBeenCalled();
	});

	it("returns a conflict and does not append when the RPC blocks send eligibility", async () => {
		claimMock.mockResolvedValue({
			action: "send_blocked",
			draftId: "draft-1",
			reason: "send_eligibility_failed: opted_out",
		} as never);

		const response = await POST(request, context);

		expect(response.status).toBe(409);
		expect(await response.json()).toEqual({
			error: "draft_send_blocked",
			detail: "send_eligibility_failed: opted_out",
		});
		expect(appendMock).not.toHaveBeenCalled();
	});
});
