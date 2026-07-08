import { auth } from "@repo/auth/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.hoisted(() => vi.fn());
const getConversationByIdMock = vi.hoisted(() => vi.fn());
const getSettingsOverviewMock = vi.hoisted(() => vi.fn());
const readWorkspaceSecretMock = vi.hoisted(() => vi.fn());
const resolveOperatorWorkspaceAccessMock = vi.hoisted(() => vi.fn());
const fetchMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/auth/server", () => ({ auth: authMock }));
vi.mock("@repo/database", () => ({
	getConversationById: getConversationByIdMock,
	getSettingsOverview: getSettingsOverviewMock,
	readWorkspaceSecret: readWorkspaceSecretMock,
}));
vi.mock("@/lib/operator-access", () => ({
	resolveOperatorWorkspaceAccessForRequest: resolveOperatorWorkspaceAccessMock,
}));

import { POST } from "./route";

const enabledOverview = {
	developer: {
		integrations: [
			{
				id: "wildix-click-to-call",
				name: "Wildix click-to-call",
				category: "support",
				status: "configured",
				enabled: true,
				endpointUrl: "https://gbhotels.wildixin.com",
				notes: "Calls",
			},
		],
		credentials: [
			{ id: "wildix-wms-token", configured: true, validationStatus: "unknown" },
		],
	},
};

const request = (body: unknown) =>
	new Request("http://localhost/api/integrations/wildix/calls/originate", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});

const jsonResponse = (body: unknown, init?: ResponseInit) =>
	new Response(JSON.stringify(body), {
		status: init?.status ?? 200,
		headers: { "Content-Type": "application/json" },
	});

describe("POST /api/integrations/wildix/calls/originate", () => {
	beforeEach(() => {
		authMock.mockReset();
		getConversationByIdMock.mockReset();
		getSettingsOverviewMock.mockReset();
		readWorkspaceSecretMock.mockReset();
		resolveOperatorWorkspaceAccessMock.mockReset();
		fetchMock.mockReset();
		vi.stubGlobal("fetch", fetchMock);
		authMock.mockResolvedValue({
			userId: "user-1",
			user: {
				email: "operator@example.test",
				email_confirmed_at: "now",
				user_metadata: {},
			},
		});
		resolveOperatorWorkspaceAccessMock.mockResolvedValue({
			status: "active",
			workspace: { id: "ws-1" },
			role: "member",
		});
		getSettingsOverviewMock.mockResolvedValue(enabledOverview);
		getConversationByIdMock.mockResolvedValue({
			id: "conv-1",
			isGroup: false,
			contact: { phoneNumber: "+123" },
		});
		readWorkspaceSecretMock.mockResolvedValue("test-wms-token");
	});

	it("resolves the Wildix colleague by authenticated email and starts the visible conversation phone call", async () => {
		fetchMock
			.mockResolvedValueOnce(
				jsonResponse({
					type: "result",
					result: {
						records: [
							{
								id: "wildix-user-1",
								extension: "200",
								email: "operator@example.test",
								name: "Operator",
							},
						],
					},
				}),
			)
			.mockResolvedValueOnce(
				jsonResponse({ message: "Call originate accepted" }),
			);

		const response = await POST(
			request({
				conversationId: "conv-1",
				destination: "+123",
				displayName: "Test Contact",
			}),
		);

		expect(auth).toBe(authMock);
		expect(resolveOperatorWorkspaceAccessMock).toHaveBeenCalledWith(
			expect.objectContaining({
				userId: "user-1",
				email: "operator@example.test",
			}),
		);
		expect(getConversationByIdMock).toHaveBeenCalledWith("conv-1", "ws-1");
		expect(readWorkspaceSecretMock).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			kind: "wildix-wms-token",
		});
		const colleagueUrl = new URL(fetchMock.mock.calls[0][0] as string);
		expect(colleagueUrl.origin).toBe("https://gbhotels.wildixin.com");
		expect(colleagueUrl.pathname).toBe("/api/v1/PBX/Colleagues");
		expect(colleagueUrl.searchParams.get("filter[email][]")).toBe(
			"operator@example.test",
		);
		expect(fetchMock.mock.calls[0][1]).toEqual(
			expect.objectContaining({
				method: "GET",
				headers: expect.objectContaining({
					Authorization: `Bearer ${"test-wms-token"}`,
				}),
			}),
		);
		const makeCallUrl = new URL(fetchMock.mock.calls[1][0] as string);
		expect(makeCallUrl.pathname).toBe("/api/v2/call-control/make-call");
		expect(makeCallUrl.searchParams.get("user")).toBe("200");
		expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({
			destination: "+123",
		});
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			ok: true,
			message: "Call originate accepted",
		});
	});

	it("does not read the token or call Wildix when the integration is disabled", async () => {
		getSettingsOverviewMock.mockResolvedValue({
			developer: {
				integrations: [
					{
						...enabledOverview.developer.integrations[0],
						enabled: false,
					},
				],
				credentials: enabledOverview.developer.credentials,
			},
		});

		const response = await POST(
			request({ conversationId: "conv-1", destination: "+123" }),
		);

		expect(response.status).toBe(403);
		expect(await response.json()).toEqual({ error: "wildix_disabled" });
		expect(getConversationByIdMock).not.toHaveBeenCalled();
		expect(readWorkspaceSecretMock).not.toHaveBeenCalled();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("rejects arbitrary destinations that do not match the visible conversation phone", async () => {
		const response = await POST(
			request({ conversationId: "conv-1", destination: "+456" }),
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({ error: "invalid_destination" });
		expect(readWorkspaceSecretMock).not.toHaveBeenCalled();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("rejects group conversations before reading the Wildix token", async () => {
		getConversationByIdMock.mockResolvedValue({
			id: "group-1",
			isGroup: true,
			contact: { phoneNumber: "+123" },
		});

		const response = await POST(
			request({ conversationId: "group-1", destination: "+123" }),
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({ error: "invalid_destination" });
		expect(readWorkspaceSecretMock).not.toHaveBeenCalled();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("requires a confirmed operator email before Wildix identity lookup", async () => {
		authMock.mockResolvedValue({
			userId: "user-1",
			user: {
				email: "operator@example.test",
				email_confirmed_at: null,
				user_metadata: {},
			},
		});

		const response = await POST(
			request({ conversationId: "conv-1", destination: "+123" }),
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({
			error: "wildix_identity_not_found",
		});
		expect(getSettingsOverviewMock).not.toHaveBeenCalled();
		expect(readWorkspaceSecretMock).not.toHaveBeenCalled();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("fails closed when exact email lookup returns multiple Wildix colleagues", async () => {
		fetchMock.mockResolvedValueOnce(
			jsonResponse({
				type: "result",
				result: {
					records: [
						{ id: "a", extension: "200", email: "operator@example.test" },
						{ id: "b", extension: "201", email: "operator@example.test" },
					],
				},
			}),
		);

		const response = await POST(
			request({ conversationId: "conv-1", destination: "+123" }),
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({
			error: "wildix_identity_ambiguous",
		});
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});
});
