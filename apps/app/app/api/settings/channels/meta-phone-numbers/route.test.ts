import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const requireChannelConfigAccessMock = vi.hoisted(() => vi.fn());
const listMetaPhoneNumbersForWorkspaceMock = vi.hoisted(() => vi.fn());
const importMetaPhoneNumberForWorkspaceMock = vi.hoisted(() => vi.fn());
// BORD-1133: dependencies of the real guarded auto-register.
const listChannelsMock = vi.hoisted(() => vi.fn());
const resolveWabaManagementAccessTokenMock = vi.hoisted(() => vi.fn());
const resolveOrCreateWorkspacePhonePinMock = vi.hoisted(() => vi.fn());
const createAdminClientMock = vi.hoisted(() => vi.fn());
const captureExceptionMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/settings-auth", () => ({
	requireChannelConfigAccess: requireChannelConfigAccessMock,
}));

vi.mock("@repo/database", () => ({
	importMetaPhoneNumberForWorkspace: importMetaPhoneNumberForWorkspaceMock,
	listMetaPhoneNumbersForWorkspace: listMetaPhoneNumbersForWorkspaceMock,
	listChannels: listChannelsMock,
	resolveWabaManagementAccessToken: resolveWabaManagementAccessTokenMock,
	resolveOrCreateWorkspacePhonePin: resolveOrCreateWorkspacePhonePinMock,
	createAdminClient: createAdminClientMock,
}));

vi.mock("@repo/observability/error", () => ({
	captureException: captureExceptionMock,
}));

// The real helper, wrapped so one test can make it throw.
vi.mock("@/lib/meta-phone-registration", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@/lib/meta-phone-registration")>();
	return { ...actual, autoRegisterChannel: vi.fn(actual.autoRegisterChannel) };
});

import { autoRegisterChannel } from "@/lib/meta-phone-registration";
import { GET, POST } from "./route";

const autoRegisterChannelMock = vi.mocked(autoRegisterChannel);
const TOKEN = "IMPORT_TOKEN_should_never_leak_0001";
const PIN = "246810";
const WABA = "2000000000000001";
const PENDING = {
	id: "111111111111111",
	status: "PENDING",
	code_verification_status: "VERIFIED",
	name_status: "APPROVED",
	platform_type: "NOT_APPLICABLE",
	is_on_biz_app: false,
};
const graph = {
	status: PENDING as Record<string, unknown>,
	registerFailure: undefined as { code: number; message: string } | undefined,
	calls: [] as { method: string; path: string; body?: unknown }[],
};
const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
	const method = init?.method ?? "GET";
	const path = new URL(url).pathname.split("/").slice(2).join("/");
	if (path === `${WABA}/phone_numbers`) {
		return Response.json({ data: [{ id: "111111111111111" }] });
	}
	graph.calls.push({
		method,
		path,
		body: init?.body ? JSON.parse(String(init.body)) : undefined,
	});
	const json = (body: unknown, status = 200) =>
		new Response(JSON.stringify(body), {
			status,
			headers: { "Content-Type": "application/json" },
		});
	if (
		method === "POST" &&
		path.endsWith("/register") &&
		graph.registerFailure
	) {
		return json(
			{
				error: {
					...graph.registerFailure,
					fbtrace_id: `trace-${graph.registerFailure.code}`,
				},
			},
			400,
		);
	}
	if (method === "POST") return json({ success: true });
	if (path === WABA) return json({ account_review_status: "APPROVED" });
	return json(graph.status);
});
const writes = () => graph.calls.filter((call) => call.method === "POST");

// Minimal audit_logs stand-in for the attempt ledger.
const ledgerRows: Record<string, unknown>[] = [];
const ledgerFilter = (onRun: () => unknown) => {
	const builder: Record<string, unknown> = {
		eq: () => builder,
		neq: () => builder,
		gte: () => builder,
		// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builders are awaitable in tests.
		then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
			Promise.resolve().then(onRun).then(resolve, reject),
	};
	return builder;
};
const fakeAdmin = {
	from: () => ({
		select: () =>
			ledgerFilter(() => ({
				count: ledgerRows.filter(
					(row) => row.action === "phone_registration_attempt",
				).length,
				error: null,
			})),
		insert: (row: Record<string, unknown>) => {
			const run = () => {
				ledgerRows.push(row);
				return { data: { id: ledgerRows.length }, error: null };
			};
			return {
				select: () => ({ single: async () => run() }),
				// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builders are awaitable in tests.
				then: (
					resolve: (v: unknown) => unknown,
					reject: (e: unknown) => unknown,
				) => Promise.resolve().then(run).then(resolve, reject),
			};
		},
		update: () => ledgerFilter(() => ({ error: null })),
	}),
};
const importedResult = (imported = true) => ({
	imported,
	channel: {
		id: "channel-1",
		displayName: "Support",
		phoneNumberId: "111111111111111",
		wabaId: WABA,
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
const importRequest = () =>
	new Request("http://localhost/api/settings/channels/meta-phone-numbers", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ wabaId: WABA, phoneNumberId: "111111111111111" }),
	});

describe("/api/settings/channels/meta-phone-numbers", () => {
	beforeEach(() => {
		requireChannelConfigAccessMock.mockReset();
		listMetaPhoneNumbersForWorkspaceMock.mockReset();
		importMetaPhoneNumberForWorkspaceMock.mockReset();
		requireChannelConfigAccessMock.mockResolvedValue({
			workspaceId: "ws-1",
			userId: "user-1",
		});
		autoRegisterChannelMock.mockClear();
		captureExceptionMock.mockReset();
		fetchMock.mockClear();
		graph.status = PENDING;
		graph.registerFailure = undefined;
		graph.calls = [];
		ledgerRows.length = 0;
		vi.stubGlobal("fetch", fetchMock);
		createAdminClientMock.mockReturnValue(fakeAdmin);
		listChannelsMock.mockResolvedValue([
			{
				id: "channel-1",
				provider: "meta_whatsapp_cloud",
				phoneNumberId: "111111111111111",
				wabaId: WABA,
			},
		]);
		resolveWabaManagementAccessTokenMock.mockResolvedValue(TOKEN);
		resolveOrCreateWorkspacePhonePinMock.mockResolvedValue({
			pin: PIN,
			created: false,
		});
	});

	afterEach(() => {
		vi.unstubAllGlobals();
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

	it.each([
		"provider rejected the synthetic credential",
		"vault_read_error: provider rejected the synthetic credential",
	])("never relays provider text: %s", async (message) => {
		listMetaPhoneNumbersForWorkspaceMock.mockRejectedValue(new Error(message));
		importMetaPhoneNumberForWorkspaceMock.mockRejectedValue(new Error(message));
		const read = await GET(
			new Request("http://localhost/api/settings/channels/meta-phone-numbers"),
		);
		const write = await POST(importRequest());
		const status = message.startsWith("vault_") ? 412 : 400;
		expect(read.status).toBe(status);
		expect(write.status).toBe(status);
		expect(await read.json()).toEqual({
			error: "meta_phone_numbers_list_failed",
		});
		expect(await write.json()).toEqual({
			error: "meta_phone_number_import_failed",
		});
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

	it("auto-registers a newly imported number once and keeps the 201", async () => {
		importMetaPhoneNumberForWorkspaceMock.mockResolvedValue(importedResult());

		const response = await POST(importRequest());

		expect(response.status).toBe(201);
		const raw = await response.text();
		const body = JSON.parse(raw) as Record<string, unknown>;
		expect(body).toMatchObject({
			imported: true,
			channel: { id: "channel-1" },
			registration: { status: "registered" },
		});
		expect(autoRegisterChannelMock).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			userId: "user-1",
			channelId: "channel-1",
			expectedTarget: `"111111111111111:${WABA}"`,
			source: "import",
		});
		expect(writes()).toEqual([
			{
				method: "POST",
				path: "111111111111111/register",
				body: { messaging_product: "whatsapp", pin: PIN },
			},
		]);
		expect(raw).not.toContain(TOKEN);
		expect(raw).not.toContain(PIN);
	});

	it("does not call register for an already CONNECTED number", async () => {
		graph.status = {
			...PENDING,
			status: "CONNECTED",
			platform_type: "CLOUD_API",
		};
		importMetaPhoneNumberForWorkspaceMock.mockResolvedValue(importedResult());

		const response = await POST(importRequest());

		expect(response.status).toBe(201);
		expect(await response.json()).toMatchObject({
			registration: { status: "already_registered" },
		});
		expect(writes()).toEqual([]);
		expect(ledgerRows).toEqual([]);
	});

	it("keeps the 201 when Meta rejects the register call", async () => {
		graph.registerFailure = { code: 133005, message: "PIN mismatch" };
		importMetaPhoneNumberForWorkspaceMock.mockResolvedValue(importedResult());

		const response = await POST(importRequest());

		expect(response.status).toBe(201);
		expect(await response.json()).toMatchObject({
			imported: true,
			registration: {
				status: "failed",
				error: "pin_mismatch",
				metaCode: 133005,
				fbtraceId: "trace-133005",
			},
		});
		expect(writes()).toHaveLength(1);
	});

	it("keeps the 201 when the registration helper throws", async () => {
		autoRegisterChannelMock.mockRejectedValueOnce(new Error("boom"));
		importMetaPhoneNumberForWorkspaceMock.mockResolvedValue(importedResult());

		const response = await POST(importRequest());

		expect(response.status).toBe(201);
		expect(await response.json()).toMatchObject({
			imported: true,
			registration: { status: "failed", error: "registration_action_failed" },
		});
		expect(captureExceptionMock).toHaveBeenCalledTimes(1);
	});

	it("skips registration when the number was already imported", async () => {
		importMetaPhoneNumberForWorkspaceMock.mockResolvedValue(
			importedResult(false),
		);

		const response = await POST(importRequest());

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			imported: false,
			registration: { status: "skipped", reason: "not_imported" },
		});
		expect(autoRegisterChannelMock).not.toHaveBeenCalled();
		expect(graph.calls).toEqual([]);
	});

	it("passes Meta's status and platform_type through the list", async () => {
		listMetaPhoneNumbersForWorkspaceMock.mockResolvedValue({
			wabaId: WABA,
			phoneNumbers: [
				{
					id: "111111111111111",
					status: "PENDING",
					platform_type: "NOT_APPLICABLE",
					importStatus: "imported",
				},
			],
			channels: [],
		});
		const response = await GET(
			new Request("http://localhost/api/settings/channels/meta-phone-numbers"),
		);
		expect(await response.json()).toMatchObject({
			phoneNumbers: [{ status: "PENDING", platform_type: "NOT_APPLICABLE" }],
		});
	});
});
