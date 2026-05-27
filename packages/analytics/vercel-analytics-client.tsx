"use client";

import { Analytics as VercelAnalytics } from "@vercel/analytics/next";
import { stripSensitiveData } from "./strip-sensitive-data";

/**
 * Client-only wrapper around `<VercelAnalytics />` that owns the `beforeSend`
 * closure. Must be a client component because function props cannot cross the
 * RSC boundary; rendering `<VercelAnalytics beforeSend={fn} />` directly from
 * a Server Component layout throws an opaque digest at request time
 * ("Error 3008093043" in v0.16.49).
 */
export const VercelAnalyticsWithRedaction = () => (
	<VercelAnalytics beforeSend={stripSensitiveData} />
);
