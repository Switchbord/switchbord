"use client";

import { useState } from "react";
import { useMargaretContext } from "@/hooks/use-margaret-context";
import type { Locale } from "@/i18n/routing";
import type { WorkspaceInfo } from "@/lib/workspace-context";
import { MargaretPanel } from "./ai-assistant/margaret-panel";
import { OperatorSidebar } from "./operator-sidebar";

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
	// BORD-326: source of truth is the Margaret context store, which each
	// page publishes to via `usePublishMargaretContext`. No more URL-only
	// guessing.
	const pageContext = useMargaretContext();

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
