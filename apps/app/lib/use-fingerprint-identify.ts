"use client";

import { useVisitorData } from "@fingerprint/react";
import { useCallback, useEffect, useRef } from "react";
import { posthog } from "@/lib/posthog";

/**
 * Client timeout for the @fingerprint/agent identification call (ms).
 *
 * The default in @fingerprint/agent v4 is 10 000 ms, but in production we have
 * observed slow operator devices (Windows tablets on hotel Wi-Fi, Android
 * devices behind corporate proxies) blowing past 5 s while still completing
 * cleanly within ~8 s. We pin this explicitly to 10 000 ms so the value is
 * documented at the call site and survives any future change to the agent
 * default.
 */
const FP_VISITOR_DATA_TIMEOUT_MS = 10_000;

/**
 * Maximum time we will wait for a browser idle slot before starting Fingerprint
 * identification anyway. This keeps the network work off app/inbox first paint
 * while avoiding a permanently skipped identify on very busy pages.
 */
const FP_IDENTIFY_IDLE_TIMEOUT_MS = 2_000;

/**
 * Schedules Fingerprint identification for a browser idle slot. Exported so the
 * scheduling contract can be tested without depending on @fingerprint/react.
 */
export const scheduleFingerprintIdentify = (
	identify: () => void,
): (() => void) => {
	if (typeof window === "undefined") return () => {};

	if (typeof window.requestIdleCallback === "function") {
		const handle = window.requestIdleCallback(identify, {
			timeout: FP_IDENTIFY_IDLE_TIMEOUT_MS,
		});
		return () => {
			window.cancelIdleCallback?.(handle);
		};
	}

	const timeoutId = window.setTimeout(identify, FP_IDENTIFY_IDLE_TIMEOUT_MS);
	return () => {
		window.clearTimeout(timeoutId);
	};
};

/**
 * Storage key for the device-local pseudo visitor id used as a fallback when
 * the Fingerprint Pro request errors (timeout, ad-blocker, regional firewall).
 *
 * Prefixed `inbox_` so it shows up alongside the inbox local-cache state in
 * DevTools → Application → Local Storage and is easy to clear from a support
 * session without nuking unrelated app state.
 */
const PSEUDO_VISITOR_ID_KEY = "inbox_pseudo_visitor_id";

/**
 * Returns a stable per-device UUID stored in localStorage. Generated lazily on
 * first call and reused thereafter. SSR-safe — returns null if `window` is not
 * available so callers can short-circuit cleanly.
 *
 * The id is *not* a substitute for a Fingerprint visitorId: it is per-browser
 * and resets when the user clears site data. We use it strictly so that
 * PostHog cohorting and event super-properties keep working when Fingerprint
 * is unreachable.
 */
const getOrCreatePseudoVisitorId = (): string | null => {
	if (typeof window === "undefined") return null;
	try {
		const existing = window.localStorage.getItem(PSEUDO_VISITOR_ID_KEY);
		if (existing) return existing;
		// crypto.randomUUID is available in all browsers we support (Chrome 92+,
		// Safari 15.4+, Firefox 95+) and in jsdom under Node 20+.
		const generated =
			typeof crypto !== "undefined" && "randomUUID" in crypto
				? crypto.randomUUID()
				: `pseudo-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
		window.localStorage.setItem(PSEUDO_VISITOR_ID_KEY, generated);
		return generated;
	} catch {
		// localStorage can throw in privacy mode / quota-exceeded / disabled
		// storage. Return null so the caller treats it as "no pseudo id" rather
		// than crashing the inbox.
		return null;
	}
};

/**
 * Format a Fingerprint hook error for the console. We want a single grep-able
 * tag so on-call can `grep '[fingerprint]'` in browser console captures.
 *
 *   [fingerprint] visitor-data timeout            ← Client timeout
 *   [fingerprint] visitor-data error: <message>   ← anything else (key, region…)
 */
const formatFingerprintError = (error: unknown): string => {
	const message =
		error instanceof Error ? error.message : String(error ?? "unknown error");
	if (/timeout/i.test(message)) {
		return "[fingerprint] visitor-data timeout";
	}
	return `[fingerprint] visitor-data error: ${message}`;
};

/**
 * Runs Fingerprint identification and:
 *   1. Registers fp_visitor_id as a PostHog super-property so all events
 *      carry a stable cross-session identifier.
 *   2. Calls /api/fingerprint/identify (server-side FP API) to validate the
 *      requestId and enrich PostHog with IP, geo, incognito, and device data.
 *   3. When userId is known, calls posthog.identify() to link the FP
 *      visitorId to the authenticated user's PostHog person profile.
 *
 * Failure mode: if Fingerprint times out or errors (slow network, ad-blocker,
 * regional firewall, FP outage), we still call posthog.identify() with a
 * stable localStorage-backed pseudo visitor id under `fp_pseudo_visitor_id`.
 * That keeps PostHog cohorting and session merging working without any
 * Fingerprint dependency. The hook NEVER throws.
 *
 * Note on `immediate: false`: @fingerprint/react v3 hardcodes a
 * `console.error("Failed to fetch visitor data on mount: …")` inside its
 * own auto-fetch useEffect (see node_modules/.../fingerprint-react.mjs:194).
 * That log is not configurable and gets recaptured by rrweb session-replay,
 * producing an ~80-line stack trace in production for every timeout. We
 * therefore opt out of the library's auto-fetch and drive `getData()`
 * ourselves so we control all logging via `formatFingerprintError`.
 *
 * Must be called inside a FingerprintProvider tree.
 */
export const useFingerprintIdentify = (userId?: string | null) => {
	const { data, isLoading, error, getData } = useVisitorData({
		immediate: false,
		timeout: FP_VISITOR_DATA_TIMEOUT_MS,
	});

	// Track whether we've already called the server identify for this session
	// to avoid duplicate enrichment calls on re-renders.
	const identifiedRef = useRef<string | null>(null);
	// Track whether we've already registered a pseudo-id fallback so we don't
	// log/repeat the warning on every render once the hook settles in error.
	// This guard is shared between two code paths that may both fire for the
	// same failure: (a) our manual `getData()` catch on mount, and (b) the
	// hook's `error` state surfacing through the data/isLoading/error effect.
	const pseudoFallbackAppliedRef = useRef(false);

	const applyPseudoFallback = useCallback(
		(failure: unknown) => {
			if (pseudoFallbackAppliedRef.current) return;
			pseudoFallbackAppliedRef.current = true;

			console.warn(formatFingerprintError(failure));

			const pseudoId = getOrCreatePseudoVisitorId();
			if (!pseudoId) return;

			try {
				posthog.register({ fp_pseudo_visitor_id: pseudoId });
				if (userId) {
					posthog.identify(userId, { fp_pseudo_visitor_id: pseudoId });
				}
			} catch (posthogError) {
				// PostHog is best-effort; never let an analytics throw escape into
				// the React render path.
				console.warn(
					"[fingerprint] pseudo-id posthog identify failed:",
					posthogError,
				);
			}
		},
		[userId],
	);

	// Manually drive the visitor-data fetch after the browser reaches an idle
	// slot so Fingerprint network work does not compete with app/inbox first
	// paint. This also bypasses the library's hardcoded `console.error` in its
	// `immediate: true` branch (fingerprint-react.mjs:194). The hook's internal
	// `getData` callback still updates `{ data, isLoading, error }` state on both
	// success and throw paths, so the effect below continues to fire normally.
	useEffect(() => {
		let cancelled = false;
		const cancelScheduledIdentify = scheduleFingerprintIdentify(() => {
			if (cancelled) return;
			getData().catch((failure) => {
				if (cancelled) return;
				applyPseudoFallback(failure);
			});
		});
		return () => {
			cancelled = true;
			cancelScheduledIdentify();
		};
		// `getData` identity is stable across renders for a given options object
		// (memoised inside @fingerprint/react). We deliberately depend only on
		// `getData` so this effect runs exactly once per provider session.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [getData]);

	useEffect(() => {
		// Still in flight — wait.
		if (isLoading) return;

		// FP failed (timeout/blocked/key/region). Apply the localStorage pseudo-id
		// fallback exactly once so PostHog identify isn't blocked. Guarded by
		// `pseudoFallbackAppliedRef` inside `applyPseudoFallback` so this and
		// the manual `getData()` catch above can't double-fire.
		if (error) {
			applyPseudoFallback(error);
			return;
		}

		if (!data) return;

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
				console.warn("[fingerprint] server identify failed:", err);
			});
	}, [data, isLoading, error, userId, applyPseudoFallback]);

	return { visitorId: data?.visitor_id, isLoading, error };
};
