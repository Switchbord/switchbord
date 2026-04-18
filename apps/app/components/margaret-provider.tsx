"use client";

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
