"use client";

import { useState } from "react";
import { usePageContext } from "@/hooks/use-page-context";
import { MargaretPanel } from "./ai-assistant/margaret-panel";
import { OperatorSidebar } from "./operator-sidebar";
import type { Locale } from "@/i18n/routing";
import type { WorkspaceInfo } from "@/lib/workspace-context";

interface AppShellClientProps {
	environmentLabel: string;
	currentWorkspace: WorkspaceInfo;
	workspaces: readonly WorkspaceInfo[];
	onboardingComplete: boolean;
	locale?: Locale;
	children: React.ReactNode;
}

export function MargaretProvider({
	environmentLabel,
	currentWorkspace,
	workspaces,
	onboardingComplete,
	locale = "en",
	children,
}: AppShellClientProps) {
	const [isMargaretOpen, setIsMargaretOpen] = useState(false);
	const pageContext = usePageContext();

	return (
		<>
			<OperatorSidebar
				environmentLabel={environmentLabel}
				currentWorkspace={currentWorkspace}
				workspaces={workspaces}
				onboardingComplete={onboardingComplete}
				onMargaretOpen={() => setIsMargaretOpen(true)}
				locale={locale}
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
