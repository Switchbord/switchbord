import type { Conversation, WorkspaceContext } from "@repo/domain";

export type MobileSessionState =
	| { readonly status: "checking" }
	| { readonly status: "signed-out" }
	| { readonly status: "signed-in"; readonly operatorLabel: string };

export type MobileState = {
	readonly session: MobileSessionState;
	readonly workspaces: readonly WorkspaceContext[];
	readonly selectedWorkspace: WorkspaceContext | null;
	readonly conversations: readonly Conversation[];
	readonly selectedConversationId: string | null;
};

export const createEmptyMobileState = (): MobileState => ({
	session: { status: "checking" },
	workspaces: [],
	selectedWorkspace: null,
	conversations: [],
	selectedConversationId: null,
});

export const setSessionReady = (
	state: MobileState,
	operatorLabel: string,
): MobileState => ({
	...state,
	session: { status: "signed-in", operatorLabel },
});

export const selectWorkspace = (
	state: MobileState,
	workspace: WorkspaceContext,
	conversations: readonly Conversation[],
): MobileState => ({
	...state,
	workspaces: state.workspaces.some((item) => item.id === workspace.id)
		? state.workspaces
		: [...state.workspaces, workspace],
	selectedWorkspace: workspace,
	conversations,
	selectedConversationId: null,
});

export const selectConversation = (
	state: MobileState,
	conversationId: string,
): MobileState => ({
	...state,
	selectedConversationId: state.conversations.some(
		(conversation) => conversation.id === conversationId,
	)
		? conversationId
		: state.selectedConversationId,
});

export const getActiveConversation = (
	state: MobileState,
): Conversation | null =>
	state.conversations.find(
		(conversation) => conversation.id === state.selectedConversationId,
	) ?? null;
