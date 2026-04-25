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
 * PostHog is initialised once in instrumentation-client.ts (Next.js 15.3+
 * lifecycle hook) which fires before React mounts. Calling initPostHog()
 * here as well causes the "PostHog already initialized" console warning.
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
