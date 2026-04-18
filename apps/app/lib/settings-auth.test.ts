import { beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.hoisted(() => vi.fn());
const resolveOperatorWorkspaceAccessForRequestMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/auth/server", () => ({
	auth: authMock,
}));

vi.mock("@/lib/operator-access", () => ({
	resolveOperatorWorkspaceAccessForRequest:
		resolveOperatorWorkspaceAccessForRequestMock,
}));

import {
	requireAccessManagementAccess,
	requireSettingsAccess,
} from "./settings-auth";

describe("settings auth role enforcement", () => {
	beforeEach(() => {
		authMock.mockReset();
		resolveOperatorWorkspaceAccessForRequestMock.mockReset();
	});

	it("rejects unauthenticated users", async () => {
		authMock.mockResolvedValue({
			userId: null,
			user: null,
		});

		await expect(requireSettingsAccess()).rejects.toThrowError(
			"unauthenticated",
		);
		expect(resolveOperatorWorkspaceAccessForRequestMock).not.toHaveBeenCalled();
	});

	it("uses role returned by access resolver for settings access", async () => {
		authMock.mockResolvedValue({
			userId: "user-1",
			user: {
				email: "owner@example.com",
				email_confirmed_at: "2026-01-01T00:00:00.000Z",
			},
		});
		resolveOperatorWorkspaceAccessForRequestMock.mockResolvedValue({
			status: "active",
			role: "user",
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
			role: "user",
			userId: "user-1",
			workspaceId: "ws-1",
		});
		expect(resolveOperatorWorkspaceAccessForRequestMock).toHaveBeenCalledWith({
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
		resolveOperatorWorkspaceAccessForRequestMock.mockResolvedValue({
			status: "active",
			role: undefined,
			workspace: {
				id: "ws-2",
				slug: "beta",
				name: "Beta",
				locale: "en",
				timezone: "UTC",
			},
			nextStep: "ok",
		});

		await expect(requireSettingsAccess()).rejects.toThrowError("forbidden");
	});

	it("applies stricter access-management role requirements", async () => {
		authMock.mockResolvedValue({
			userId: "user-3",
			user: {
				email: "member@example.com",
				email_confirmed_at: "2026-01-01T00:00:00.000Z",
			},
		});
		resolveOperatorWorkspaceAccessForRequestMock.mockResolvedValue({
			status: "active",
			role: "user",
			workspace: {
				id: "ws-3",
				slug: "gamma",
				name: "Gamma",
				locale: "en",
				timezone: "UTC",
			},
			nextStep: "ok",
		});

		await expect(requireAccessManagementAccess()).rejects.toThrowError(
			"forbidden",
		);
	});
});
