import { beforeEach, describe, expect, it, vi } from "vitest";

const requireWorkspaceSettingsAccessMock = vi.hoisted(() => vi.fn());
const getInboxFlagRulesMock = vi.hoisted(() => vi.fn());
const createInboxFlagRuleMock = vi.hoisted(() => vi.fn());
const updateInboxFlagRuleMock = vi.hoisted(() => vi.fn());
const deleteInboxFlagRuleMock = vi.hoisted(() => vi.fn());
const captureExceptionMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/settings-auth", () => ({
	requireWorkspaceSettingsAccess: requireWorkspaceSettingsAccessMock,
}));

vi.mock("@repo/database", () => ({
	INBOX_FLAG_COLORS: ["amber", "rose", "violet", "sky", "emerald"],
	getInboxFlagRulesFromSupabase: getInboxFlagRulesMock,
	createInboxFlagRuleInSupabase: createInboxFlagRuleMock,
	updateInboxFlagRuleInSupabase: updateInboxFlagRuleMock,
	deleteInboxFlagRuleFromSupabase: deleteInboxFlagRuleMock,
}));

vi.mock("@repo/observability/error", () => ({
	captureException: captureExceptionMock,
}));

const rule = {
	id: "rule-1",
	workspaceId: "ws-1",
	matchText: "refund",
	color: "amber",
	behavior: "send_to_top",
	isActive: true,
	createdAt: "2026-07-10T00:00:00.000Z",
	updatedAt: "2026-07-10T00:00:00.000Z",
};

describe("/api/settings/inbox-flags", () => {
	beforeEach(() => {
		requireWorkspaceSettingsAccessMock.mockReset();
		getInboxFlagRulesMock.mockReset();
		createInboxFlagRuleMock.mockReset();
		updateInboxFlagRuleMock.mockReset();
		deleteInboxFlagRuleMock.mockReset();
		requireWorkspaceSettingsAccessMock.mockResolvedValue({
			workspaceId: "ws-1",
		});
	});

	it("creates a workspace-scoped chat-contains rule with the fixed behavior", async () => {
		createInboxFlagRuleMock.mockResolvedValue(rule);
		const { POST } = await import("./route");
		const response = await POST(
			new Request("http://localhost/api/settings/inbox-flags", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ matchText: " refund ", color: "amber" }),
			}),
		);

		expect(response.status).toBe(201);
		expect(createInboxFlagRuleMock).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			matchText: "refund",
			color: "amber",
		});
		await expect(response.json()).resolves.toEqual({ rule });
	});

	it("rejects colors outside the server-side safe palette", async () => {
		const { POST } = await import("./route");
		const response = await POST(
			new Request("http://localhost/api/settings/inbox-flags", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					matchText: "refund",
					color: "url(javascript:alert(1))",
				}),
			}),
		);

		expect(response.status).toBe(400);
		expect(createInboxFlagRuleMock).not.toHaveBeenCalled();
	});

	it("updates only the requested workspace rule", async () => {
		updateInboxFlagRuleMock.mockResolvedValue({ ...rule, isActive: false });
		const { PATCH } = await import("./route");
		const response = await PATCH(
			new Request("http://localhost/api/settings/inbox-flags", {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ ruleId: "rule-1", isActive: false }),
			}),
		);

		expect(response.status).toBe(200);
		expect(updateInboxFlagRuleMock).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			ruleId: "rule-1",
			isActive: false,
		});
	});

	it("lists and deletes rules through the authenticated workspace only", async () => {
		getInboxFlagRulesMock.mockResolvedValue([rule]);
		const { DELETE, GET } = await import("./route");
		const getResponse = await GET();
		expect(getResponse.status).toBe(200);
		expect(getInboxFlagRulesMock).toHaveBeenCalledWith("ws-1");
		await expect(getResponse.json()).resolves.toEqual({ rules: [rule] });

		const deleteResponse = await DELETE(
			new Request("http://localhost/api/settings/inbox-flags", {
				method: "DELETE",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ ruleId: "rule-1" }),
			}),
		);
		expect(deleteResponse.status).toBe(200);
		expect(deleteInboxFlagRuleMock).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			ruleId: "rule-1",
		});
	});

	it("rejects an empty update before it reaches the database", async () => {
		const { PATCH } = await import("./route");
		const response = await PATCH(
			new Request("http://localhost/api/settings/inbox-flags", {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ ruleId: "rule-1" }),
			}),
		);
		expect(response.status).toBe(400);
		expect(updateInboxFlagRuleMock).not.toHaveBeenCalled();
	});
});

// BORD-1130: all four handlers answer 401/403 for the settings-auth errors and
// keep them out of Sentry; any other failure keeps its own 500 body.
describe("/api/settings/inbox-flags auth errors (BORD-1130)", () => {
	type Method = "GET" | "POST" | "PATCH" | "DELETE";
	const methods: Method[] = ["GET", "POST", "PATCH", "DELETE"];
	const jsonRequest = (method: Method, body: unknown) =>
		new Request("http://localhost/api/settings/inbox-flags", {
			method,
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		});
	const call = async (method: Method): Promise<Response> => {
		const route = await import("./route");
		if (method === "GET") return route.GET();
		if (method === "POST")
			return route.POST(
				jsonRequest("POST", { matchText: "refund", color: "amber" }),
			);
		if (method === "PATCH")
			return route.PATCH(
				jsonRequest("PATCH", { ruleId: "rule-1", isActive: false }),
			);
		return route.DELETE(jsonRequest("DELETE", { ruleId: "rule-1" }));
	};
	const dbMocks = [
		getInboxFlagRulesMock,
		createInboxFlagRuleMock,
		updateInboxFlagRuleMock,
		deleteInboxFlagRuleMock,
	];

	beforeEach(() => {
		requireWorkspaceSettingsAccessMock.mockReset();
		captureExceptionMock.mockReset();
		for (const mock of dbMocks) mock.mockReset();
	});

	it.each(
		methods.flatMap(
			(method): Array<[Method, string, number]> => [
				[method, "unauthenticated", 401],
				[method, "forbidden", 403],
			],
		),
	)("%s maps %s to %i without reporting to Sentry", async (method, message, status) => {
		requireWorkspaceSettingsAccessMock.mockRejectedValue(new Error(message));
		const response = await call(method);
		expect(response.status).toBe(status);
		await expect(response.json()).resolves.toEqual({ error: message });
		expect(captureExceptionMock).not.toHaveBeenCalled();
		for (const mock of dbMocks) expect(mock).not.toHaveBeenCalled();
	});

	it.each<[Method, string]>([
		["GET", "list_inbox_flag_rules_failed"],
		["POST", "create_inbox_flag_rule_failed"],
		["PATCH", "update_inbox_flag_rule_failed"],
		["DELETE", "delete_inbox_flag_rule_failed"],
	])("%s keeps its 500 %s body and reports any other error", async (method, body) => {
		const failure = new Error("database unavailable");
		requireWorkspaceSettingsAccessMock.mockRejectedValue(failure);
		const response = await call(method);
		expect(response.status).toBe(500);
		await expect(response.json()).resolves.toEqual({ error: body });
		expect(captureExceptionMock).toHaveBeenCalledWith(failure);
	});
});
