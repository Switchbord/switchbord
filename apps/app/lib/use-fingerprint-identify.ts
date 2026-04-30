"use client";

import { useVisitorData } from "@fingerprint/react";
import { useEffect, useRef } from "react";
import { posthog } from "@/lib/posthog";

/**
 * Runs Fingerprint identification and:
 *   1. Registers fp_visitor_id as a PostHog super-property so all events
 *      carry a stable cross-session identifier.
 *   2. Calls /api/fingerprint/identify (server-side FP API) to validate the
 *      requestId and enrich PostHog with IP, geo, incognito, and device data.
 *   3. When userId is known, calls posthog.identify() to link the FP
 *      visitorId to the authenticated user's PostHog person profile.
 *
 * Must be called inside a FingerprintProvider tree.
 * Best-effort: silently no-ops on any FP or API error.
 */
export const useFingerprintIdentify = (userId?: string | null) => {
	const { data, isLoading, error } = useVisitorData({ immediate: true });

	// Track whether we've already called the server identify for this session
	// to avoid duplicate enrichment calls on re-renders.
	const identifiedRef = useRef<string | null>(null);

	useEffect(() => {
		if (isLoading || error || !data) return;

		// The Fingerprint agent SDK uses snake_case field names. The public
		// request identifier is exposed as event_id in @fingerprint/agent v4.
		const visitorId = data.visitor_id;
		const requestId = data.event_id;

		if (!visitorId) return; // visitor_id can be absent in zeroTrust mode

		// Register as PostHog super-property — all future events will carry this.
		posthog.register({
			fp_visitor_id: visitorId,
			fp_request_id: requestId,
		});

		// When the user is authenticated, tie the FP visitorId to their PostHog
		// Person profile. This links anonymous pre-login events to the account.
		if (userId) {
			posthog.identify(userId, {
				fp_visitor_id: visitorId,
			});
		}

		// Call server-side identify exactly once per requestId to enrich
		// PostHog with IP/geo/device data validated against the FP Server API.
		// Skip if no userId (unauthenticated) or already done for this request.
		if (!userId || identifiedRef.current === requestId) return;
		identifiedRef.current = requestId;

		fetch("/api/fingerprint/identify", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ requestId, visitorId }),
		})
			.then(async (res) => {
				if (!res.ok) return;
				const body = await res.json();
				if (!body.enrichment) return;

				// Push the server-validated enrichment to the PostHog person profile.
				// This sets IP, geo, and device as person properties — visible in the
				// PostHog People tab against this userId.
				posthog.identify(userId, body.enrichment);
			})
			.catch((err) => {
				// Non-fatal — enrichment is best-effort.
				console.warn("[fingerprint] Server identify failed:", err);
			});
	}, [data, isLoading, error, userId]);

	return { visitorId: data?.visitor_id, isLoading, error };
};
