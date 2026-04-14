import { beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.hoisted(() => vi.fn());
const resolveOperatorWorkspaceAccessMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/auth/server", () => ({
	auth: authMock,
}));

vi.mock("@repo/database", () => ({
	resolveOperatorWorkspaceAccess: resolveOperatorWorkspaceAccessMock,
}));

import {
	requireAccessManagementAccess,
	requireSettingsAccess,
} from "./settings-auth";

describe("settings auth role enforcement", () => {
	beforeEach(() => {
		authMock.mockReset();
		resolveOperatorWorkspaceAccessMock.mockReset();
	});

	it("rejects unauthenticated users", async () => {
		authMock.mockResolvedValue({
			userId: null,
			user: null,
		});

		await expect(requireSettingsAccess()).rejects.toThrowError(
			"unauthenticated",
		);
		expect(resolveOperatorWorkspaceAccessMock).not.toHaveBeenCalled();
	});

	it("uses role returned by resolveOperatorWorkspaceAccess for settings access", async () => {
		authMock.mockResolvedValue({
			userId: "user-1",
			user: {
				email: "owner@example.com",
				email_confirmed_at: "2026-01-01T00:00:00.000Z",
			},
		});
		resolveOperatorWorkspaceAccessMock.mockResolvedValue({
			status: "active",
			role: "developer",
			workspace: {
				id: "ws-1",
				slug: "acme",
				name: "Acme",
				locale: "en",
				timezone: "UTC",
			},
			nextStep: "ok",
		});

		await expect(requireSettingsAccess()).resolves.toEqual({
			role: "developer",
			userId: "user-1",
			workspaceId: "ws-1",
		});
		expect(resolveOperatorWorkspaceAccessMock).toHaveBeenCalledWith({
			userId: "user-1",
			email: "owner@example.com",
			emailConfirmed: true,
		});
	});

	it("rejects active users with missing role", async () => {
		authMock.mockResolvedValue({
			userId: "user-2",
			user: {
				email: "agent@example.com",
				email_confirmed_at: "2026-01-01T00:00:00.000Z",
			},
		});
		resolveOperatorWorkspaceAccessMock.mockResolvedValue({
			status: "active",
			role: undefined,
			nextStep: "ok",
		});

		await expect(requireSettingsAccess()).rejects.toThrowError("forbidden");
	});

	it("applies stricter access-management role requirements", async () => {
		authMock.mockResolvedValue({
			userId: "user-3",
			user: {
				email: "dev@example.com",
				email_confirmed_at: "2026-01-01T00:00:00.000Z",
			},
		});
		resolveOperatorWorkspaceAccessMock.mockResolvedValue({
			status: "active",
			role: "developer",
			nextStep: "ok",
		});

		await expect(requireAccessManagementAccess()).rejects.toThrowError(
			"forbidden",
		);
	});
});
