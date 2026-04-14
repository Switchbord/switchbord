"use client";

import { useState } from "react";
import { usePageContext } from "@/hooks/use-page-context";
import { MargaretPanel } from "./ai-assistant/margaret-panel";
import { OperatorSidebar } from "./operator-sidebar";

interface AppShellClientProps {
	environmentLabel: string;
	workspaceName: string;
	workspaceSlug: string;
	children: React.ReactNode;
}

export function MargaretProvider({
	environmentLabel,
	workspaceName,
	workspaceSlug,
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
