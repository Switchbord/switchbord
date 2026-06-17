import "server-only";
import { PostHog } from "posthog-node";
import { keys } from "./keys";

const { NEXT_PUBLIC_POSTHOG_KEY, NEXT_PUBLIC_POSTHOG_HOST } = keys();

export const analytics =
	NEXT_PUBLIC_POSTHOG_KEY && NEXT_PUBLIC_POSTHOG_HOST
		? new PostHog(NEXT_PUBLIC_POSTHOG_KEY, {
				host: NEXT_PUBLIC_POSTHOG_HOST,

				// Don't batch events and flush immediately - we're running in a serverless environment
				flushAt: 1,
				flushInterval: 0,
			})
		: undefined;

/**
 * Flush queued analytics events WITHOUT blocking (or failing) the request that
 * triggered them.
 *
 * Why this exists: request handlers used to `await analytics?.shutdown()` before
 * returning their response. `shutdown()` performs a synchronous network flush to
 * PostHog (and tears the client down). On a hot operator path — e.g. sending an
 * inbox reply — that puts an external HTTP round-trip on the critical path: if
 * PostHog is slow, rate-limited, or degraded under campaign load, the operator's
 * send hangs and can time out at the platform edge AFTER the message was already
 * persisted + enqueued for dispatch. The operator then sees a false "failed"
 * send and may re-send, producing duplicate outbound messages.
 *
 * With `flushAt: 1` the event is already handed to the client on `capture()`;
 * this helper just kicks the flush and swallows any error so it can never affect
 * the response. Fire-and-forget — do NOT await it in a request handler.
 */
export const flushAnalyticsBackground = (): void => {
	if (!analytics) return;
	void Promise.resolve(analytics.flush()).catch(() => {
		// Never let an analytics flush failure surface on the request path.
	});
};
