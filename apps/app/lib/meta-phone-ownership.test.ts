import { resolveProviderApiVersion } from "@repo/whatsapp";
import { appSecretProof } from "@repo/whatsapp/onboarding";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { resolveToken, readSecret } = vi.hoisted(() => ({
	resolveToken: vi.fn(),
	readSecret: vi.fn(),
}));
vi.mock("@repo/database", () => ({
	createAdminClient: () => ({}),
	resolveWabaManagementAccessToken: resolveToken,
	readWorkspaceSecret: readSecret,
}));

import {
	PHONE_OWNERSHIP_UNVERIFIED,
	saveWithOwnershipProof,
	verifyChannelIdentityChange,
	verifyWorkspacePhoneOwnership,
	verifyWorkspaceWabaAccess,
} from "./meta-phone-ownership";

// Synthetic ids only.
const WORKSPACE = "ws-1";
const WABA = "2000000000000101";
const PHONE = "1000000000000101";
const OTHER_PHONE = "1000000000000909";
const TENANT_TOKEN = "synthetic-tenant-token";
const APP_SECRET = "synthetic-app-secret";
const BASE = `https://graph.facebook.com/${resolveProviderApiVersion()}`;

type Call = { readonly url: URL; readonly auth: string | null };

const graph = (
	...responses: ReadonlyArray<{
		readonly status?: number;
		readonly body: unknown;
	}>
) => {
	const calls: Call[] = [];
	let index = 0;
	const fetchFn = vi.fn(
		async (input: string | URL | Request, init?: RequestInit) => {
			calls.push({
				url: new URL(String(input)),
				auth: new Headers(init?.headers).get("authorization"),
			});
			const response = responses[Math.min(index, responses.length - 1)];
			index += 1;
			return new Response(JSON.stringify(response.body), {
				status: response.status ?? 200,
			});
		},
	) as unknown as typeof fetch;
	return { fetchFn, calls };
};

const page = (ids: readonly string[], after?: string) => ({
	data: ids.map((id) => ({
		id,
		display_phone_number: "+1 555 010 0101",
		verified_name: "Example",
	})),
	...(after
		? {
				paging: {
					cursors: { after },
					next: `${BASE}/${WABA}/phone_numbers?after=${after}`,
				},
			}
		: {}),
});

beforeEach(() => {
	resolveToken.mockResolvedValue(TENANT_TOKEN);
	readSecret.mockResolvedValue(undefined);
});

afterEach(() => {
	vi.clearAllMocks();
});

describe("verifyWorkspacePhoneOwnership", () => {
	it("passes when the workspace's own token lists the number under the WABA", async () => {
		const { fetchFn, calls } = graph({ body: page([OTHER_PHONE, PHONE]) });

		const result = await verifyWorkspacePhoneOwnership(
			{ workspaceId: WORKSPACE, wabaId: WABA, phoneNumberId: PHONE },
			fetchFn,
		);

		expect(result).toEqual({
			ok: true,
			phone: {
				id: PHONE,
				displayPhoneNumber: "+1 555 010 0101",
				verifiedName: "Example",
			},
			verifiedPhoneOwnership: { phoneNumberId: PHONE, wabaId: WABA },
		});
		expect(resolveToken).toHaveBeenCalledWith(expect.anything(), {
			workspaceId: WORKSPACE,
			wabaId: WABA,
		});
		expect(calls).toHaveLength(1);
		expect(calls[0].url.pathname).toBe(
			`/${resolveProviderApiVersion()}/${WABA}/phone_numbers`,
		);
		expect(calls[0].auth).toBe(`Bearer ${TENANT_TOKEN}`);
	});

	it("follows paging until the list is complete", async () => {
		const { fetchFn, calls } = graph(
			{ body: page([OTHER_PHONE], "cursor-1") },
			{ body: page([PHONE]) },
		);

		const result = await verifyWorkspacePhoneOwnership(
			{ workspaceId: WORKSPACE, wabaId: WABA, phoneNumberId: PHONE },
			fetchFn,
		);

		expect(result.ok).toBe(true);
		expect(calls[1].url.searchParams.get("after")).toBe("cursor-1");
	});

	it("fails when the number is not in the WABA (another tenant's number)", async () => {
		const { fetchFn } = graph({ body: page([OTHER_PHONE]) });

		await expect(
			verifyWorkspacePhoneOwnership(
				{ workspaceId: WORKSPACE, wabaId: WABA, phoneNumberId: PHONE },
				fetchFn,
			),
		).resolves.toEqual({
			ok: false,
			status: 422,
			error: "phone_number_not_in_waba",
		});
	});

	it("fails when the token cannot read the WABA", async () => {
		const { fetchFn } = graph({
			status: 400,
			body: {
				error: { code: 100, message: "Unsupported get request." },
			},
		});

		await expect(
			verifyWorkspacePhoneOwnership(
				{ workspaceId: WORKSPACE, wabaId: WABA, phoneNumberId: PHONE },
				fetchFn,
			),
		).resolves.toMatchObject({
			ok: false,
			status: 422,
			error: "waba_not_accessible",
			meta: { code: 100 },
		});
	});

	it.each([
		["an expired token", { status: 401, body: { error: { code: 190 } } }],
		["a Meta outage", { status: 500, body: { error: { code: 2 } } }],
	])("errors (never passes) on %s", async (_label, response) => {
		const { fetchFn } = graph(response);

		await expect(
			verifyWorkspacePhoneOwnership(
				{ workspaceId: WORKSPACE, wabaId: WABA, phoneNumberId: PHONE },
				fetchFn,
			),
		).resolves.toMatchObject({
			ok: false,
			status: 502,
			error: "meta_verification_failed",
		});
	});

	it("errors (never passes) when the request itself fails", async () => {
		const fetchFn = vi.fn(async () => {
			throw new TypeError("fetch failed");
		}) as unknown as typeof fetch;

		await expect(
			verifyWorkspacePhoneOwnership(
				{ workspaceId: WORKSPACE, wabaId: WABA, phoneNumberId: PHONE },
				fetchFn,
			),
		).resolves.toMatchObject({ ok: false, error: "meta_verification_failed" });
	});

	it("errors when the list does not end (incomplete list is not proof)", async () => {
		const { fetchFn } = graph({ body: page([OTHER_PHONE], "again") });

		await expect(
			verifyWorkspacePhoneOwnership(
				{ workspaceId: WORKSPACE, wabaId: WABA, phoneNumberId: PHONE },
				fetchFn,
			),
		).resolves.toMatchObject({ ok: false, error: "meta_verification_failed" });
	});

	it("needs the workspace's own token: none → missing_access_token, no Graph call", async () => {
		resolveToken.mockResolvedValueOnce(undefined);
		const { fetchFn } = graph({ body: page([PHONE]) });

		await expect(
			verifyWorkspacePhoneOwnership(
				{ workspaceId: WORKSPACE, wabaId: WABA, phoneNumberId: PHONE },
				fetchFn,
			),
		).resolves.toEqual({
			ok: false,
			status: 400,
			error: "missing_access_token",
		});
		expect(fetchFn).not.toHaveBeenCalled();
	});

	it("needs a real WABA id on the channel", async () => {
		const { fetchFn } = graph({ body: page([PHONE]) });

		await expect(
			verifyWorkspacePhoneOwnership(
				{ workspaceId: WORKSPACE, wabaId: "waba-1", phoneNumberId: PHONE },
				fetchFn,
			),
		).resolves.toMatchObject({ ok: false, error: "waba_id_required" });
		expect(fetchFn).not.toHaveBeenCalled();
	});

	it("retries with appsecret_proof only when Meta requires it", async () => {
		readSecret.mockResolvedValueOnce(APP_SECRET);
		const { fetchFn, calls } = graph(
			{
				status: 400,
				body: {
					error: {
						code: 100,
						message:
							"API calls from the server require an appsecret_proof argument",
					},
				},
			},
			{ body: page([PHONE]) },
		);

		const result = await verifyWorkspacePhoneOwnership(
			{ workspaceId: WORKSPACE, wabaId: WABA, phoneNumberId: PHONE },
			fetchFn,
		);

		expect(result.ok).toBe(true);
		expect(calls[0].url.searchParams.has("appsecret_proof")).toBe(false);
		expect(calls[1].url.searchParams.get("appsecret_proof")).toBe(
			appSecretProof(TENANT_TOKEN, APP_SECRET),
		);
	});
});

describe("verifyChannelIdentityChange", () => {
	const current = { phoneNumberId: OTHER_PHONE, wabaId: WABA };

	it("checks nothing when neither id changes", async () => {
		const { fetchFn } = graph({ body: page([]) });

		await expect(
			verifyChannelIdentityChange(
				{ workspaceId: WORKSPACE, current, next: current },
				fetchFn,
			),
		).resolves.toEqual({ ok: true });
		expect(fetchFn).not.toHaveBeenCalled();
	});

	it("a new phone id must be in the WABA", async () => {
		const { fetchFn } = graph({ body: page([OTHER_PHONE]) });

		await expect(
			verifyChannelIdentityChange(
				{
					workspaceId: WORKSPACE,
					current,
					next: { phoneNumberId: PHONE, wabaId: WABA },
				},
				fetchFn,
			),
		).resolves.toMatchObject({ ok: false, error: "phone_number_not_in_waba" });
	});

	it("a new WABA must be readable; the old phone is proven only if listed", async () => {
		const newWaba = "2000000000000202";
		const listed = graph({ body: page([OTHER_PHONE]) });
		await expect(
			verifyChannelIdentityChange(
				{
					workspaceId: WORKSPACE,
					current,
					next: { phoneNumberId: OTHER_PHONE, wabaId: newWaba },
				},
				listed.fetchFn,
			),
		).resolves.toEqual({
			ok: true,
			verifiedPhoneOwnership: { phoneNumberId: OTHER_PHONE, wabaId: newWaba },
		});

		const notListed = graph({ body: page([]) });
		await expect(
			verifyChannelIdentityChange(
				{
					workspaceId: WORKSPACE,
					current,
					next: { phoneNumberId: OTHER_PHONE, wabaId: newWaba },
				},
				notListed.fetchFn,
			),
		).resolves.toEqual({ ok: true });
	});

	it("verifyWorkspaceWabaAccess refuses a WABA the token cannot read", async () => {
		const { fetchFn } = graph({
			status: 403,
			body: { error: { code: 200, message: "Permissions error" } },
		});

		await expect(
			verifyWorkspaceWabaAccess(
				{ workspaceId: WORKSPACE, wabaId: WABA },
				fetchFn,
			),
		).resolves.toMatchObject({ ok: false, error: "waba_not_accessible" });
	});
});

// F4: unchanged ids can still need the proof (a reactivated channel whose
// number nobody routes any more); the adapter asks, the route runs the check.
describe("saveWithOwnershipProof", () => {
	const identity = { phoneNumberId: PHONE, wabaId: WABA };
	const unverified = () => new Error(PHONE_OWNERSHIP_UNVERIFIED);

	it("saves once, with no Graph call, when the adapter needs no proof", async () => {
		const { fetchFn } = graph({ body: page([PHONE]) });
		const save = vi.fn(async () => "saved");

		await expect(
			saveWithOwnershipProof(
				{ workspaceId: WORKSPACE, identity, save },
				fetchFn,
			),
		).resolves.toEqual({ ok: true, value: "saved" });
		expect(save).toHaveBeenCalledExactlyOnceWith(undefined);
		expect(fetchFn).not.toHaveBeenCalled();
	});

	it("runs the check and retries with the proof when the adapter asks for it", async () => {
		const { fetchFn } = graph({ body: page([PHONE]) });
		const save = vi
			.fn<(proof?: unknown) => Promise<string>>()
			.mockRejectedValueOnce(unverified())
			.mockResolvedValueOnce("saved");

		await expect(
			saveWithOwnershipProof(
				{ workspaceId: WORKSPACE, identity, save },
				fetchFn,
			),
		).resolves.toEqual({ ok: true, value: "saved" });
		expect(save).toHaveBeenLastCalledWith({
			phoneNumberId: PHONE,
			wabaId: WABA,
		});
	});

	it("saves nothing when the number is not in the workspace's WABA", async () => {
		const { fetchFn } = graph({ body: page([OTHER_PHONE]) });
		const save = vi.fn(async () => {
			throw unverified();
		});

		await expect(
			saveWithOwnershipProof(
				{ workspaceId: WORKSPACE, identity, save },
				fetchFn,
			),
		).resolves.toMatchObject({ ok: false, error: "phone_number_not_in_waba" });
		expect(save).toHaveBeenCalledOnce();
	});

	it("rethrows any other error", async () => {
		const save = vi.fn(async () => {
			throw new Error("phone_number_claimed");
		});
		await expect(
			saveWithOwnershipProof({ workspaceId: WORKSPACE, identity, save }),
		).rejects.toThrow("phone_number_claimed");
	});
});
