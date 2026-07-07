import { beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.hoisted(() => vi.fn());
const resolveAccessMock = vi.hoisted(() => vi.fn());
const getUserSettingsProfileMock = vi.hoisted(() => vi.fn());
const normalizeUserSettingsPreferencesMock = vi.hoisted(() => vi.fn());
const resetUserInboxPreferencesMock = vi.hoisted(() => vi.fn());
const updateUserSettingsProfileMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/auth/server", () => ({ auth: authMock }));
vi.mock("@/lib/operator-access", () => ({
	resolveOperatorWorkspaceAccessForRequest: resolveAccessMock,
}));
vi.mock("@repo/database", () => ({
	getUserSettingsProfile: getUserSettingsProfileMock,
	normalizeUserSettingsPreferences: normalizeUserSettingsPreferencesMock,
	resetUserInboxPreferences: resetUserInboxPreferencesMock,
	updateUserSettingsProfile: updateUserSettingsProfileMock,
}));

import { DELETE, PATCH } from "./route";

const profile = {
	userId: "user-1",
	email: "operator@example.com",
	firstName: "Francesca",
	lastName: "GBV",
	displayName: "Francesca GBV",
	avatarUrl: null,
	locale: "it",
	preferences: {
		inbox: {
			assignedToMe: false,
			assigneeIds: [],
			campaignIds: ["campaign-1"],
			labelIds: [],
			groupsOnly: false,
			showArchived: false,
		},
		notifications: {
			popupEnabled: true,
			soundEnabled: true,
			soundVariant: "ding" as const,
			visualEnabled: true,
		},
	},
};

const activeAccess = {
	status: "active",
	workspace: { id: "ws-1" },
};

const settingsRequest = (body: unknown) =>
	new Request("http://localhost/api/user/settings", {
		method: "PATCH",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});

describe("/api/user/settings", () => {
	beforeEach(() => {
		authMock.mockReset();
		resolveAccessMock.mockReset();
		getUserSettingsProfileMock.mockReset();
		normalizeUserSettingsPreferencesMock.mockReset();
		resetUserInboxPreferencesMock.mockReset();
		updateUserSettingsProfileMock.mockReset();
		authMock.mockResolvedValue({
			userId: "user-1",
			user: { email: "operator@example.com", email_confirmed_at: "now" },
		});
		resolveAccessMock.mockResolvedValue(activeAccess);
		getUserSettingsProfileMock.mockResolvedValue(profile);
		normalizeUserSettingsPreferencesMock.mockImplementation((value) => value);
		updateUserSettingsProfileMock.mockImplementation(async (value) => ({
			...profile,
			...value,
		}));
		resetUserInboxPreferencesMock.mockResolvedValue({
			...profile,
			preferences: {
				...profile.preferences,
				inbox: {
					assignedToMe: false,
					assigneeIds: [],
					campaignIds: [],
					labelIds: [],
					groupsOnly: false,
					showArchived: false,
				},
			},
		});
	});

	it("resets only inbox preferences through DELETE", async () => {
		const response = await DELETE();

		expect(response.status).toBe(200);
		expect(resetUserInboxPreferencesMock).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			userId: "user-1",
			email: "operator@example.com",
		});
		expect(updateUserSettingsProfileMock).not.toHaveBeenCalled();
		expect(await response.json()).toEqual({
			profile: {
				...profile,
				preferences: {
					...profile.preferences,
					inbox: {
						assignedToMe: false,
						assigneeIds: [],
						campaignIds: [],
						labelIds: [],
						groupsOnly: false,
						showArchived: false,
					},
				},
			},
		});
	});

	it("maps unauthenticated DELETE requests", async () => {
		authMock.mockResolvedValue({ userId: null, user: null });

		const response = await DELETE();

		expect(response.status).toBe(401);
		expect(await response.json()).toEqual({ error: "unauthenticated" });
		expect(resetUserInboxPreferencesMock).not.toHaveBeenCalled();
	});

	it("preserves notification preferences when PATCH only updates inbox filters", async () => {
		const response = await PATCH(
			settingsRequest({
				preferences: {
					inbox: {
						assignedToMe: false,
						assigneeIds: [],
						campaignIds: [],
						labelIds: [],
						groupsOnly: false,
						showArchived: false,
					},
				},
			}),
		);

		expect(response.status).toBe(200);
		expect(normalizeUserSettingsPreferencesMock).toHaveBeenCalledWith({
			...profile.preferences,
			inbox: {
				assignedToMe: false,
				assigneeIds: [],
				campaignIds: [],
				labelIds: [],
				groupsOnly: false,
				showArchived: false,
			},
		});
	});
});
