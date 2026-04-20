"use client";

import { type ReactNode, useEffect } from "react";
import { initPostHog, setPostHogWorkspaceId } from "@/lib/posthog";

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
