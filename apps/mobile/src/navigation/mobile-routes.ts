export type MobileRouteName =
	| "boot"
	| "workspace-picker"
	| "inbox"
	| "conversation"
	| "settings";

export type MobileRouteDescriptor = {
	readonly id: MobileRouteName;
	readonly title: string;
	readonly description: string;
	readonly requiresAuth: boolean;
	readonly requiresWorkspace: boolean;
	readonly requiresConversation: boolean;
};

export type MobileRouteState =
	| { readonly name: "boot" }
	| { readonly name: "workspace-picker" }
	| { readonly name: "settings"; readonly workspaceId?: string }
	| { readonly name: "inbox"; readonly workspaceId: string }
	| {
			readonly name: "conversation";
			readonly workspaceId: string;
			readonly conversationId: string;
	  };

export type MobileRouteEvent =
	| { readonly type: "AUTH_READY" }
	| { readonly type: "WORKSPACE_SELECTED"; readonly workspaceId: string }
	| { readonly type: "CONVERSATION_SELECTED"; readonly conversationId: string }
	| { readonly type: "BACK_TO_INBOX" }
	| { readonly type: "OPEN_SETTINGS" }
	| { readonly type: "BACK_TO_WORKSPACES" }
	| { readonly type: "SIGN_OUT" };

export const mobileRoutes = [
	{
		id: "boot",
		title: "Boot / Auth",
		description: "Initial session check and sign-in placeholder.",
		requiresAuth: false,
		requiresWorkspace: false,
		requiresConversation: false,
	},
	{
		id: "workspace-picker",
		title: "Workspace picker",
		description: "Runtime workspace selection after authentication.",
		requiresAuth: true,
		requiresWorkspace: false,
		requiresConversation: false,
	},
	{
		id: "inbox",
		title: "Inbox",
		description: "Operator conversation queue for the selected workspace.",
		requiresAuth: true,
		requiresWorkspace: true,
		requiresConversation: false,
	},
	{
		id: "conversation",
		title: "Conversation thread",
		description: "Message timeline and reply placeholder.",
		requiresAuth: true,
		requiresWorkspace: true,
		requiresConversation: true,
	},
	{
		id: "settings",
		title: "Settings / Diagnostics",
		description: "Mobile-safe diagnostics and configuration visibility.",
		requiresAuth: true,
		requiresWorkspace: false,
		requiresConversation: false,
	},
] as const satisfies readonly MobileRouteDescriptor[];

export const initialMobileRoute = (): MobileRouteState => ({ name: "boot" });

export const getRouteDescriptor = (
	name: MobileRouteName,
): MobileRouteDescriptor => {
	const descriptor = mobileRoutes.find((route) => route.id === name);

	if (!descriptor) {
		throw new Error(`Unknown mobile route: ${name}`);
	}

	return descriptor;
};

export const transitionMobileRoute = (
	current: MobileRouteState,
	event: MobileRouteEvent,
): MobileRouteState => {
	switch (event.type) {
		case "AUTH_READY":
			return { name: "workspace-picker" };
		case "WORKSPACE_SELECTED":
			return { name: "inbox", workspaceId: event.workspaceId };
		case "CONVERSATION_SELECTED": {
			if (current.name !== "inbox") {
				return current;
			}

			return {
				name: "conversation",
				workspaceId: current.workspaceId,
				conversationId: event.conversationId,
			};
		}
		case "BACK_TO_INBOX":
			if (current.name !== "conversation") {
				return current;
			}

			return { name: "inbox", workspaceId: current.workspaceId };
		case "OPEN_SETTINGS":
			return {
				name: "settings",
				workspaceId: "workspaceId" in current ? current.workspaceId : undefined,
			};
		case "BACK_TO_WORKSPACES":
			return { name: "workspace-picker" };
		case "SIGN_OUT":
			return { name: "boot" };
		default: {
			const exhaustive: never = event;
			return exhaustive;
		}
	}
};
