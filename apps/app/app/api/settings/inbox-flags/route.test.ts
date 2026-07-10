import { beforeEach, describe, expect, it, vi } from "vitest";

const requireWorkspaceSettingsAccessMock = vi.hoisted(() => vi.fn());
const getInboxFlagRulesMock = vi.hoisted(() => vi.fn());
const createInboxFlagRuleMock = vi.hoisted(() => vi.fn());
const updateInboxFlagRuleMock = vi.hoisted(() => vi.fn());
const deleteInboxFlagRuleMock = vi.hoisted(() => vi.fn());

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
