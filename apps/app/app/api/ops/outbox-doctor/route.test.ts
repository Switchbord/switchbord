import {
	createAdminClient,
	getOutboxDoctorSnapshotInSupabase,
} from "@repo/database";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { requireOperationsAccess } from "@/lib/settings-auth";
import { GET } from "./route";

vi.mock("@repo/database", () => ({
	createAdminClient: vi.fn(),
	getOutboxDoctorSnapshotInSupabase: vi.fn(),
}));

vi.mock("@/lib/settings-auth", () => ({
	requireOperationsAccess: vi.fn(),
}));

const requireOperationsAccessMock = vi.mocked(requireOperationsAccess);
const createAdminClientMock = vi.mocked(createAdminClient);
const getOutboxDoctorSnapshotMock = vi.mocked(
	getOutboxDoctorSnapshotInSupabase,
);

describe("GET /api/ops/outbox-doctor", () => {
	beforeEach(() => {
		vi.resetAllMocks();
		requireOperationsAccessMock.mockResolvedValue({
			workspaceId: "ws-1",
			userId: "user-1",
			role: "admin",
		});
		createAdminClientMock.mockReturnValue({ from: vi.fn() } as never);
		getOutboxDoctorSnapshotMock.mockResolvedValue({
			workspaceId: "ws-1",
			window: {
				sinceHours: 12,
				from: "2026-05-20T00:00:00.000Z",
				to: "2026-05-20T12:00:00.000Z",
			},
			outbox: {
				byTypeStatus: [],
				recentProblemJobs: [],
			},
			messages: { byStatus: [], byStatusMode: [], errorCodes: [] },
			providerEvents: { byType: [] },
			drafts: { gbAgentByStatus: [] },
			diagnosis: [],
			safety: {
				redacted: true,
				rawPayloadsIncluded: false,
				workspaceScoped: true,
			},
		} as never);
	});

	it("returns a workspace-scoped redacted outbox doctor snapshot", async () => {
		const response = await GET(
			new Request("http://localhost/api/ops/outbox-doctor?sinceHours=12"),
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			workspaceId: "ws-1",
			safety: { redacted: true, rawPayloadsIncluded: false },
		});
		expect(getOutboxDoctorSnapshotMock).toHaveBeenCalledWith(
			expect.anything(),
			"ws-1",
			{ sinceHours: 12 },
		);
	});

	it("clamps sinceHours to a safe bounded diagnostic window", async () => {
		await GET(
			new Request("http://localhost/api/ops/outbox-doctor?sinceHours=9999"),
		);

		expect(getOutboxDoctorSnapshotMock).toHaveBeenCalledWith(
			expect.anything(),
			"ws-1",
			{ sinceHours: 168 },
		);
	});

	it("returns 401 for unauthenticated callers", async () => {
		requireOperationsAccessMock.mockRejectedValue(new Error("unauthenticated"));

		const response = await GET(
			new Request("http://localhost/api/ops/outbox-doctor"),
		);

		expect(response.status).toBe(401);
		expect(await response.json()).toEqual({ error: "unauthenticated" });
	});
});
