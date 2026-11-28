// Re-review (#1669): in hosted mode reactivating a channel always needs the
// Meta ownership proof (deactivating left an inactive route behind that would
// otherwise make a shared legacy number this workspace's). The route gets the
// adapter's `phone_number_ownership_unverified`, runs the Graph check with the
// workspace's own token and retries once with the proof. Synthetic ids only.
import { beforeEach, describe, expect, it, vi } from "vitest";

const { access, listChannels, updateChannel, resolveToken, readSecret } =
	vi.hoisted(() => ({
		access: vi.fn(),
		listChannels: vi.fn(),
		updateChannel: vi.fn(),
		resolveToken: vi.fn(),
		readSecret: vi.fn(),
	}));

vi.mock("@/lib/settings-auth", () => ({ requireChannelConfigAccess: access }));
vi.mock("@repo/database", () => ({
	createAdminClient: () => ({}),
	deactivateChannel: vi.fn(),
	listChannels,
	readWorkspaceSecret: readSecret,
	resolveWabaManagementAccessToken: resolveToken,
	updateChannel,
}));

import { PATCH } from "./route";

const WABA = "2000000000000101";
const PHONE = "1000000000000101";

const reactivate = () =>
	PATCH(
		new Request("http://localhost/api/settings/channels/ch-1", {
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ isActive: true }),
		}),
		{ params: Promise.resolve({ channelId: "ch-1" }) },
	);

const graphListing = (ids: readonly string[]) =>
	vi.fn(
		async (_input: string | URL | Request, _init?: RequestInit) =>
			new Response(
				JSON.stringify({
					data: ids.map((id) => ({
						id,
						display_phone_number: "+1 555 010 0101",
						verified_name: "Example",
					})),
				}),
			),
	);

beforeEach(() => {
	vi.clearAllMocks();
	vi.unstubAllGlobals();
	access.mockResolvedValue({ workspaceId: "ws-1" });
	listChannels.mockResolvedValue([
		{ id: "ch-1", phoneNumberId: PHONE, wabaId: WABA, isActive: false },
	]);
	resolveToken.mockResolvedValue("synthetic-tenant-token");
	readSecret.mockResolvedValue(undefined);
});

describe("PATCH reactivation retries with the Meta proof", () => {
	it("checks with Meta and saves again with the proof when the adapter asks for it", async () => {
		const fetchMock = graphListing([PHONE]);
		vi.stubGlobal("fetch", fetchMock);
		updateChannel
			.mockRejectedValueOnce(new Error("phone_number_ownership_unverified"))
			.mockResolvedValueOnce({ id: "ch-1", isActive: true });

		const response = await reactivate();

		expect(response.status).toBe(200);
		expect(updateChannel).toHaveBeenCalledTimes(2);
		expect(updateChannel.mock.calls[0][0]).not.toHaveProperty(
			"verifiedPhoneOwnership",
		);
		expect(updateChannel.mock.calls[1][0]).toMatchObject({
			isActive: true,
			verifiedPhoneOwnership: { phoneNumberId: PHONE, wabaId: WABA },
		});
		expect(fetchMock).toHaveBeenCalledOnce();
		expect(String(fetchMock.mock.calls[0][0])).toContain(
			`/${WABA}/phone_numbers`,
		);
	});

	it("does not reactivate when Meta does not list the number in the WABA", async () => {
		vi.stubGlobal("fetch", graphListing(["1000000000000909"]));
		updateChannel.mockRejectedValueOnce(
			new Error("phone_number_ownership_unverified"),
		);

		const response = await reactivate();

		expect(response.status).toBe(422);
		expect(await response.json()).toEqual({
			error: "phone_number_not_in_waba",
		});
		expect(updateChannel).toHaveBeenCalledTimes(1);
	});

	it("a save that needs no proof calls Meta not at all", async () => {
		const fetchMock = graphListing([PHONE]);
		vi.stubGlobal("fetch", fetchMock);
		updateChannel.mockResolvedValueOnce({ id: "ch-1" });

		const response = await reactivate();

		expect(response.status).toBe(200);
		expect(fetchMock).not.toHaveBeenCalled();
	});
});
