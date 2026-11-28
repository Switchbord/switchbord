"use client";

import { type ReactNode, useEffect } from "react";
import { setPostHogWorkspaceId } from "@/lib/posthog";

interface PostHogProviderProps {
	children: ReactNode;
	workspaceId?: string | null;
}

/**
 * PostHog provider component.
 * Tracks workspace_id as a super property.
 *
 * PostHog is loaded and initialised once, from instrumentation-client.ts
 * (`startPostHog(initializeAnalytics)` in an idle callback). Calls made before
 * that are queued by @/lib/posthog and replayed after init.
 * No-op if NEXT_PUBLIC_POSTHOG_KEY is not set.
 */
export const PostHogProvider = ({
	children,
	workspaceId,
}: PostHogProviderProps) => {
	useEffect(() => {
		setPostHogWorkspaceId(workspaceId ?? null);
	}, [workspaceId]);

	return <>{children}</>;
};
