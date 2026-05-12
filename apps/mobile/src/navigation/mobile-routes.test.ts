import {
	getRouteDescriptor,
	initialMobileRoute,
	mobileRoutes,
	transitionMobileRoute,
} from "./mobile-routes";

describe("mobile route descriptors", () => {
	it("defines the MVP operator surfaces", () => {
		expect(mobileRoutes.map((route) => route.id)).toEqual([
			"boot",
			"workspace-picker",
			"inbox",
			"conversation",
			"settings",
		]);
	});

	it("starts at boot and transitions through auth, workspace, inbox, and thread", () => {
		const boot = initialMobileRoute();
		const workspace = transitionMobileRoute(boot, { type: "AUTH_READY" });
		const inbox = transitionMobileRoute(workspace, {
			type: "WORKSPACE_SELECTED",
			workspaceId: "runtime-selected-workspace",
		});
		const thread = transitionMobileRoute(inbox, {
			type: "CONVERSATION_SELECTED",
			conversationId: "conversation-1",
		});

		expect(boot.name).toBe("boot");
		expect(workspace.name).toBe("workspace-picker");
		expect(inbox).toEqual({
			name: "inbox",
			workspaceId: "runtime-selected-workspace",
		});
		expect(thread).toEqual({
			name: "conversation",
			workspaceId: "runtime-selected-workspace",
			conversationId: "conversation-1",
		});
	});

	it("requires runtime workspace and conversation params for scoped routes", () => {
		expect(getRouteDescriptor("workspace-picker").requiresWorkspace).toBe(
			false,
		);
		expect(getRouteDescriptor("inbox").requiresWorkspace).toBe(true);
		expect(getRouteDescriptor("conversation").requiresConversation).toBe(true);
	});
});
