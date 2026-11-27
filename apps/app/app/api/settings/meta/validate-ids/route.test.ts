import { beforeEach, describe, expect, it, vi } from "vitest";

const { access, overview, phoneOwnership, wabaAccess } = vi.hoisted(() => ({
	access: vi.fn(),
	overview: vi.fn(),
	phoneOwnership: vi.fn(),
	wabaAccess: vi.fn(),
}));

vi.mock("@/lib/settings-auth", () => ({ requireChannelConfigAccess: access }));
vi.mock("@repo/database", () => ({
	getSettingsOverview: overview,
	readWorkspaceSecret: vi.fn(),
}));
vi.mock("@/lib/meta-phone-ownership", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/meta-phone-ownership")>()),
	verifyWorkspacePhoneOwnership: phoneOwnership,
	verifyWorkspaceWabaAccess: wabaAccess,
}));

import { POST } from "./route";

// Synthetic ids only.
const WABA = "2000000000000101";
const PHONE = "1000000000000101";

const validate = (kind: string, value: string) =>
	POST(
		new Request("http://localhost/api/settings/meta/validate-ids", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ kind, value }),
		}),
	);

beforeEach(() => {
	vi.clearAllMocks();
	access.mockResolvedValue({ workspaceId: "ws-1" });
	overview.mockResolvedValue({ channel: { wabaId: WABA } });
});

describe("POST /api/settings/meta/validate-ids", () => {
	it("checks a phone number ID against the channel's WABA", async () => {
		phoneOwnership.mockResolvedValue({
			ok: true,
			phone: {
				id: PHONE,
				displayPhoneNumber: "+1 555 010 0101",
				verifiedName: "Example",
			},
			verifiedPhoneOwnership: { phoneNumberId: PHONE, wabaId: WABA },
		});

		const response = await validate("phoneNumberId", PHONE);

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			ok: true,
			displayName: "Example",
			phoneNumber: "+1 555 010 0101",
		});
		expect(phoneOwnership).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			wabaId: WABA,
			phoneNumberId: PHONE,
		});
	});

	it.each([
		[422, "phone_number_not_in_waba"],
		[400, "missing_access_token"],
		[502, "meta_verification_failed"],
	] as const)("reports %i %s", async (status, error) => {
		phoneOwnership.mockResolvedValue({ ok: false, status, error });

		const response = await validate("phoneNumberId", PHONE);

		expect(response.status).toBe(status);
		expect(await response.json()).toEqual({ ok: false, error });
	});

	it("checks that a WABA ID is readable with the workspace's token", async () => {
		wabaAccess.mockResolvedValue({
			ok: false,
			status: 422,
			error: "waba_not_accessible",
			meta: { code: 100 },
		});

		const response = await validate("wabaId", WABA);

		expect(response.status).toBe(422);
		expect(await response.json()).toEqual({
			ok: false,
			error: "waba_not_accessible",
			meta: { code: 100 },
		});
		expect(wabaAccess).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			wabaId: WABA,
		});
	});

	it("rejects a placeholder without calling Meta", async () => {
		const response = await validate("phoneNumberId", "default-phone");

		expect(response.status).toBe(400);
		expect(phoneOwnership).not.toHaveBeenCalled();
	});
});
