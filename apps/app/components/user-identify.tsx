"use client";

import { useEffect } from "react";
import { identifyPostHogUser } from "@/lib/posthog";
import { useFingerprintIdentify } from "@/lib/use-fingerprint-identify";

interface UserIdentifyProps {
	userId: string;
	email?: string | null;
	workspaceId?: string | null;
}

/**
 * Invisible component that performs PostHog + Fingerprint user identification.
 *
 * Mount once inside any authenticated layout that has access to userId.
 * It ties the Supabase userId to the PostHog Person profile and enriches it
 * with the stable Fingerprint visitorId so pre-login and post-login events
 * are linked in the PostHog UI.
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

	// Core PostHog identification: link userId → Person with email + workspace_id.
	useEffect(() => {
		identifyPostHogUser(userId, {
			...(email ? { email } : {}),
			...(workspaceId ? { workspace_id: workspaceId } : {}),
		});
	}, [userId, email, workspaceId]);

	return null;
};
