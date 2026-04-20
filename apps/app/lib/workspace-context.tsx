"use client";

import {
	createContext,
	useContext,
	useMemo,
	type ReactNode,
} from "react";

// ─── Types ───

export type WorkspaceInfo = {
	readonly id: string;
	readonly slug: string;
	readonly name: string;
	readonly role: string;
	readonly logoUrl: string | null;
};

type WorkspaceContextValue = {
	/** Currently active workspace */
	readonly currentWorkspace: WorkspaceInfo | null;
	/** All workspaces the user belongs to */
	readonly workspaces: readonly WorkspaceInfo[];
	/** Switch to a different workspace (triggers cookie update + refresh) */
	readonly switchWorkspace: (workspaceId: string) => void;
};

// ─── Context ───

const WorkspaceReactContext = createContext<WorkspaceContextValue | null>(null);

// ─── Provider ───

export function WorkspaceContextProvider({
	currentWorkspace,
	workspaces,
	switchWorkspace,
	children,
}: {
	currentWorkspace: WorkspaceInfo | null;
	workspaces: readonly WorkspaceInfo[];
	switchWorkspace: (workspaceId: string) => void;
	children: ReactNode;
}) {
	const value = useMemo<WorkspaceContextValue>(
		() => ({
			currentWorkspace,
			workspaces,
			switchWorkspace,
		}),
		[currentWorkspace, workspaces, switchWorkspace],
	);

	return (
		<WorkspaceReactContext.Provider value={value}>
			{children}
		</WorkspaceReactContext.Provider>
	);
}

// ─── Hook ───

export function useWorkspaceContext(): WorkspaceContextValue {
	const ctx = useContext(WorkspaceReactContext);
	if (!ctx) {
		throw new Error(
			"useWorkspaceContext must be used within a WorkspaceContextProvider",
		);
	}
	return ctx;
}

export function useCurrentWorkspace(): WorkspaceInfo | null {
	return useWorkspaceContext().currentWorkspace;
}

export function useCurrentWorkspaceId(): string | null {
	return useWorkspaceContext().currentWorkspace?.id ?? null;
}

export function useUserWorkspaces(): readonly WorkspaceInfo[] {
	return useWorkspaceContext().workspaces;
}
