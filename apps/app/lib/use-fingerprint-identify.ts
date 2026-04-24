"use client";

import { useVisitorData } from "@fingerprint/react";
import { useEffect } from "react";
import { posthog } from "@/lib/posthog";

/**
 * Runs Fingerprint identification and registers the visitorId as a PostHog
 * super-property (fp_visitor_id) so ALL subsequent events carry it.
 *
 * Must be called inside a FingerprintProvider tree.
 * Best-effort: silently no-ops if FP is blocked, unavailable, or the API key
 * is not configured.
 *
 * Integration flow:
 *  1. fp_visitor_id is a stable cross-session identifier (survives incognito /
 *     cookie clears) — useful for linking anonymous and authenticated sessions.
 *  2. Registered as a super-prop immediately so pre-login events also carry it.
 *  3. When userId is known, posthog.identify() is called with fp_visitor_id so
 *     PostHog can merge the anonymous pre-login person with the authenticated one.
 *  4. fp_request_id is stored per-visit for fraud / bot lookups via the FP dashboard.
 */
export const useFingerprintIdentify = (userId?: string | null) => {
	const { data, isLoading, error } = useVisitorData({ immediate: true });

	useEffect(() => {
		if (isLoading || error || !data) return;

		// The Fingerprint agent SDK uses snake_case field names.
		const visitorId = data.visitor_id;
		const eventId = data.event_id;

		if (!visitorId) return; // visitor_id can be absent in zeroTrust mode

		// Register as PostHog super-property — all future events will carry this.
		posthog.register({
			fp_visitor_id: visitorId,
			fp_event_id: eventId,
		});

		// When the user is authenticated, tie the FP visitorId to their PostHog
		// Person profile. This links anonymous pre-login events to the account.
		if (userId) {
			posthog.identify(userId, {
				fp_visitor_id: visitorId,
			});
		}
	}, [data, isLoading, error, userId]);

	return { visitorId: data?.visitor_id, isLoading, error };
};
