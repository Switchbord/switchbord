import {
	runtimeConversationFixture,
	runtimeWorkspaceFixture,
} from "../test/fixtures";
import {
	createEmptyMobileState,
	getActiveConversation,
	selectConversation,
	selectWorkspace,
} from "./mobile-state";

describe("mobile state model", () => {
	it("starts without embedded workspace, API key, or mock production data", () => {
		const state = createEmptyMobileState();

		expect(state.session.status).toBe("checking");
		expect(state.workspaces).toEqual([]);
		expect(state.conversations).toEqual([]);
		expect(JSON.stringify(state)).not.toMatch(/api[_-]?key|service[_-]?role/i);
	});

	it("stores workspace and conversation data only after runtime selection", () => {
		const scoped = selectConversation(
			selectWorkspace(createEmptyMobileState(), runtimeWorkspaceFixture, [
				runtimeConversationFixture,
			]),
			runtimeConversationFixture.id,
		);

		expect(scoped.selectedWorkspace?.id).toBe("workspace-from-runtime");
		expect(scoped.selectedConversationId).toBe("conversation-from-runtime");
		expect(getActiveConversation(scoped)?.messages[0]?.body).toContain(
			"runtime data",
		);
	});
});
