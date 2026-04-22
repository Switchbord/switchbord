import { initializeAnalytics } from "@repo/analytics/instrumentation-client";
import { initializeSentry } from "@repo/observability/client";

// Initialize both error monitoring and product analytics on the client.
// This file is loaded by Next.js 15.3+ on every route transition, which
// gives PostHog earlier lifecycle access than a useEffect-based provider.
initializeSentry();
initializeAnalytics();

export { onRouterTransitionStart } from "@repo/observability/client";
