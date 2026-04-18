"use client";

import type { Conversation } from "@repo/domain";
import { useState } from "react";
import { usePageContext } from "@/hooks/use-page-context";
import { MargaretPanel } from "./ai-assistant/margaret-panel";
import { OperatorSidebar } from "./operator-sidebar";

type SidebarWorkspace = {
	readonly workspace: {
		readonly id: string;
		readonly slug: string;
		readonly name: string;
	};
	readonly role: string;
};

interface AppShellClientProps {
	environmentLabel: string;
	workspaceName: string;
	workspaceSlug: string;
	workspaceId: string;
	workspaceRole: string;
	workspaces: readonly SidebarWorkspace[];
	onboardingComplete: boolean;
	children: React.ReactNode;
}

/**
 * Conversation context for the sidebar — provided by the inbox page.
 * This uses React context to avoid prop-drilling through the server component app-shell.
 */
import { createContext, useContext } from "react";

interface SidebarConversationContextValue {
	conversations: Conversation[];
	selectedConversationId: string | null;
	onConversationSelect: (id: string) => void;
	unreadOnly: boolean;
	onUnreadToggle: (v: boolean) => void;
}

const SidebarConversationContext =
	createContext<SidebarConversationContextValue | null>(null);

export function useSidebarConversations() {
	return useContext(SidebarConversationContext);
}

export { SidebarConversationContext };

export function MargaretProvider({
	environmentLabel,
	workspaceName,
	workspaceSlug,
	workspaceId,
	workspaceRole,
	workspaces,
	onboardingComplete,
	children,
}: AppShellClientProps) {
	const [isMargaretOpen, setIsMargaretOpen] = useState(false);
	const pageContext = usePageContext();
	const sidebarConversations = useSidebarConversations();

	return (
		<>
			<OperatorSidebar
				environmentLabel={environmentLabel}
				workspaceName={workspaceName}
				workspaceSlug={workspaceSlug}
				workspaceId={workspaceId}
				workspaceRole={workspaceRole}
				workspaces={workspaces}
				onboardingComplete={onboardingComplete}
				onMargaretOpen={() => setIsMargaretOpen(true)}
				conversations={sidebarConversations?.conversations}
				selectedConversationId={sidebarConversations?.selectedConversationId}
				onConversationSelect={sidebarConversations?.onConversationSelect}
				unreadOnly={sidebarConversations?.unreadOnly}
				onUnreadToggle={sidebarConversations?.onUnreadToggle}
			/>
			{children}
			<MargaretPanel
				isOpen={isMargaretOpen}
				onClose={() => setIsMargaretOpen(false)}
				pageContext={pageContext}
			/>
		</>
	);
}
