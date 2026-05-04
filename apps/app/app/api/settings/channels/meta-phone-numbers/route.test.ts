import { beforeEach, describe, expect, it, vi } from "vitest";

const requireChannelConfigAccessMock = vi.hoisted(() => vi.fn());
const listMetaPhoneNumbersForWorkspaceMock = vi.hoisted(() => vi.fn());
const importMetaPhoneNumberForWorkspaceMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/settings-auth", () => ({
	requireChannelConfigAccess: requireChannelConfigAccessMock,
}));

vi.mock("@repo/database", () => ({
	importMetaPhoneNumberForWorkspace: importMetaPhoneNumberForWorkspaceMock,
	listMetaPhoneNumbersForWorkspace: listMetaPhoneNumbersForWorkspaceMock,
}));

import { GET, POST } from "./route";

describe("/api/settings/channels/meta-phone-numbers", () => {
	beforeEach(() => {
		requireChannelConfigAccessMock.mockReset();
		listMetaPhoneNumbersForWorkspaceMock.mockReset();
		importMetaPhoneNumberForWorkspaceMock.mockReset();
		requireChannelConfigAccessMock.mockResolvedValue({
			workspaceId: "ws-1",
			userId: "user-1",
		});
	});

	it("lists Meta WABA phone numbers with cap awareness for the caller workspace", async () => {
		listMetaPhoneNumbersForWorkspaceMock.mockResolvedValue({
			wabaId: "waba-1",
			providerAccountId: "provider-account-1",
			phoneNumbers: [
				{
					id: "111111111111111",
					display_phone_number: "+1 555 0100",
					verified_name: "Support",
					quality_rating: "GREEN",
					importStatus: "not_imported",
				},
			],
			channels: [],
			cap: {
				currentCount: 2,
				assumedDefaultLimit: 2,
				nearLimit: true,
				atOrAboveLimit: true,
				source: "assumed_default",
				appliesTo: "assumed_default",
				warning: "assumed cap warning",
			},
		});

		const response = await GET(
			new Request(
				"http://localhost/api/settings/channels/meta-phone-numbers?wabaId=waba-1",
			),
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			wabaId: "waba-1",
			providerAccountId: "provider-account-1",
			phoneNumbers: [
				{
					id: "111111111111111",
					display_phone_number: "+1 555 0100",
					verified_name: "Support",
					quality_rating: "GREEN",
					importStatus: "not_imported",
				},
			],
			channels: [],
			cap: {
				currentCount: 2,
				assumedDefaultLimit: 2,
				nearLimit: true,
				atOrAboveLimit: true,
				source: "assumed_default",
				appliesTo: "assumed_default",
				warning: "assumed cap warning",
			},
		});
		expect(listMetaPhoneNumbersForWorkspaceMock).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			wabaId: "waba-1",
		});
	});

	it("imports one phone number without trusting workspaceId from the request body", async () => {
		importMetaPhoneNumberForWorkspaceMock.mockResolvedValue({
			imported: true,
			channel: {
				id: "channel-1",
				displayName: "Support",
				phoneNumberId: "111111111111111",
				wabaId: "waba-1",
				phoneNumberE164: "+1 555 0100",
			},
			channels: [],
			phoneNumbers: [],
			cap: {
				currentCount: 1,
				assumedDefaultLimit: 2,
				nearLimit: true,
				atOrAboveLimit: false,
				source: "assumed_default",
				appliesTo: "assumed_default",
			},
		});

		const response = await POST(
			new Request("http://localhost/api/settings/channels/meta-phone-numbers", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					workspaceId: "attacker-workspace",
					wabaId: "waba-1",
					phoneNumberId: "111111111111111",
					displayName: "Support",
				}),
			}),
		);

		expect(response.status).toBe(201);
		expect(importMetaPhoneNumberForWorkspaceMock).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			wabaId: "waba-1",
			phoneNumberId: "111111111111111",
			displayName: "Support",
		});
	});

	it("does not hard block imports when cap warning is at the assumed default", async () => {
		importMetaPhoneNumberForWorkspaceMock.mockResolvedValue({
			imported: true,
			channel: { id: "channel-3" },
			channels: [],
			phoneNumbers: [],
			cap: {
				currentCount: 3,
				assumedDefaultLimit: 2,
				nearLimit: true,
				atOrAboveLimit: true,
				source: "assumed_default",
				appliesTo: "assumed_default",
				warning: "assumed cap warning",
			},
		});

		const response = await POST(
			new Request("http://localhost/api/settings/channels/meta-phone-numbers", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					wabaId: "waba-1",
					phoneNumberId: "333333333333333",
				}),
			}),
		);

		expect(response.status).toBe(201);
		expect(await response.json()).toMatchObject({
			imported: true,
			cap: {
				atOrAboveLimit: true,
				source: "assumed_default",
			},
		});
	});

	it("fails closed when WABA or workspace credentials are missing", async () => {
		listMetaPhoneNumbersForWorkspaceMock.mockRejectedValue(
			new Error("waba_id_required"),
		);

		const response = await GET(
			new Request("http://localhost/api/settings/channels/meta-phone-numbers"),
		);

		expect(response.status).toBe(412);
		expect(await response.json()).toEqual({ error: "waba_id_required" });
	});

	it("returns forbidden for callers without channel config access", async () => {
		requireChannelConfigAccessMock.mockRejectedValue(new Error("forbidden"));

		const response = await GET(
			new Request("http://localhost/api/settings/channels/meta-phone-numbers"),
		);

		expect(response.status).toBe(403);
		expect(await response.json()).toEqual({ error: "forbidden" });
		expect(listMetaPhoneNumbersForWorkspaceMock).not.toHaveBeenCalled();
	});
});
