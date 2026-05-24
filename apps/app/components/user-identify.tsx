"use client";

import { setUser } from "@repo/observability/error";
import { useEffect } from "react";
import { identifyPostHogUser } from "@/lib/posthog";
import { useFingerprintIdentify } from "@/lib/use-fingerprint-identify";

interface UserIdentifyProps {
	userId: string;
	email?: string | null;
	workspaceId?: string | null;
}

/**
 * Invisible component that performs PostHog + Fingerprint + Sentry user identification.
 *
 * Mount once inside any authenticated layout that has access to userId.
 * It ties the Supabase userId to the PostHog Person profile and enriches it
 * with the stable Fingerprint visitorId so pre-login and post-login events
 * are linked in the PostHog UI. It also sets the Sentry user context so every
 * error event carries user.id and user.email for authenticated operators.
 *
 * Renders nothing — purely a side-effect component.
 */
export const UserIdentify = ({
	userId,
	email,
	workspaceId,
}: UserIdentifyProps) => {
	// Fingerprint: get stable visitorId and register as PostHog super-prop.
	// Also calls posthog.identify() with fp_visitor_id when userId is present.
	useFingerprintIdentify(userId);

	// Sentry identification: attach user.id + email to every error event.
	// Cleared on unmount so unauthenticated sessions have no stale user context.
	useEffect(() => {
		setUser({ id: userId, ...(email ? { email } : {}) });
		return () => {
			setUser(null);
		};
	}, [userId, email]);

	// Core PostHog identification: link userId → Person with email + workspace_id.
	useEffect(() => {
		identifyPostHogUser(userId, {
			...(email ? { email } : {}),
			...(workspaceId ? { workspace_id: workspaceId } : {}),
		});
	}, [userId, email, workspaceId]);

	return null;
};
