"use client";

import { initPostHog, setPostHogWorkspaceId } from "@/lib/posthog";
import { useEffect, type ReactNode } from "react";

interface PostHogProviderProps {
	children: ReactNode;
	workspaceId?: string | null;
}

/**
 * PostHog provider component.
 * Initializes PostHog on mount and tracks workspace_id as a super property.
 * No-op if NEXT_PUBLIC_POSTHOG_KEY is not set.
 */
export const PostHogProvider = ({
	children,
	workspaceId,
}: PostHogProviderProps) => {
	useEffect(() => {
		initPostHog();
	}, []);

	useEffect(() => {
		setPostHogWorkspaceId(workspaceId ?? null);
	}, [workspaceId]);

	return <>{children}</>;
};
