// @vitest-environment node
import {
	createRequestScope,
	runInRequestScope,
} from "@repo/database/request-scope";
import { beforeEach, describe, expect, it, vi } from "vitest";

const resolveAccessMock = vi.hoisted(() =>
	vi.fn(async (_input: Record<string, unknown>) => ({
		status: "active" as const,
		role: "owner" as const,
		workspace: { id: "ws-1", slug: "acme", name: "Acme" },
	})),
);
const databaseMocks = vi.hoisted(() => ({
	getSettingsOverview: vi.fn(async () => ({})),
	getUserSettingsProfile: vi.fn(async () => ({ displayName: "Ada" })),
	getUserWorkspaces: vi.fn(async () => []),
}));

vi.mock("@repo/auth/server", () => ({ auth: vi.fn() }));
vi.mock("@repo/database", () => databaseMocks);
vi.mock("@/lib/operator-access", () => ({
	resolveOperatorWorkspaceAccessForRequest: resolveAccessMock,
}));

import {
	getRequestOperatorAccess,
	preloadAppShellForPage,
} from "./request-scope";

const identity = {
	userId: "user-1",
	email: "owner@example.test",
	emailConfirmed: true,
};

describe("request memo", () => {
	beforeEach(() => {
		resolveAccessMock.mockClear();
		for (const mock of Object.values(databaseMocks)) mock.mockClear();
	});

	it("keys operator access by existingMembershipOnly and passes userMetadata through", async () => {
		await runInRequestScope(createRequestScope("test"), async () => {
			await getRequestOperatorAccess({
				...identity,
				userMetadata: { first_name: "Ada" },
			});
			// Same user and options: served from the memo.
			await getRequestOperatorAccess(identity);
			// Existing-membership-only must never reuse an answer that may have
			// accepted an invite (or the other way round).
			await getRequestOperatorAccess({
				...identity,
				existingMembershipOnly: true,
			});
		});

		expect(resolveAccessMock).toHaveBeenCalledTimes(2);
		expect(resolveAccessMock.mock.calls[0]?.[0]).toMatchObject({
			userMetadata: { first_name: "Ada" },
		});
		expect(resolveAccessMock.mock.calls[1]?.[0]).toMatchObject({
			existingMembershipOnly: true,
		});
	});

	it("does not preload AppShell data outside a Server Component render (route handlers)", async () => {
		const input = { workspaceId: "ws-1", userId: "user-1", email: null };
		preloadAppShellForPage(input);
		await runInRequestScope(createRequestScope("route"), async () => {
			preloadAppShellForPage(input);
		});

		expect(databaseMocks.getUserSettingsProfile).not.toHaveBeenCalled();
		expect(databaseMocks.getUserWorkspaces).not.toHaveBeenCalled();
		expect(databaseMocks.getSettingsOverview).not.toHaveBeenCalled();
	});
});
