import { GoogleAnalytics } from "@next/third-parties/google";
import type { ReactNode } from "react";
import { keys } from "./keys";
import { VercelAnalyticsWithRedaction } from "./vercel-analytics-client";

interface AnalyticsProviderProps {
	readonly children: ReactNode;
}

const { NEXT_PUBLIC_GA_MEASUREMENT_ID } = keys();

/**
 * Server-safe analytics wrapper.
 *
 * Vercel Analytics is mounted via a dedicated client component
 * (`VercelAnalyticsWithRedaction`) so the `beforeSend` function prop —
 * required for stripping Supabase auth tokens, invite tokens, and other
 * sensitive query/path/fragment data from the URL before it leaves the
 * browser — lives inside the client boundary. Passing functions as props
 * from a Server Component (`apps/app/app/layout.tsx`) into a non-client
 * subtree triggers an RSC serialization failure, which surfaced in
 * production v0.16.49 as `Error 3008093043` / "An error occurred in the
 * Server Components render", bricking authenticated pages including the
 * inbox thread view.
 *
 * Google Analytics stays here because `@next/third-parties/google` exports
 * `<GoogleAnalytics />` as a self-contained client component and accepts
 * only a serializable string id.
 */
export const AnalyticsProvider = ({ children }: AnalyticsProviderProps) => (
	<>
		{children}
		<VercelAnalyticsWithRedaction />
		{NEXT_PUBLIC_GA_MEASUREMENT_ID && (
			<GoogleAnalytics gaId={NEXT_PUBLIC_GA_MEASUREMENT_ID} />
		)}
	</>
);
