import * as Sentry from "@sentry/nextjs";

const SENTRY_DSN = process.env.SENTRY_DSN || process.env.NEXT_PUBLIC_SENTRY_DSN;

export const onRequestError = SENTRY_DSN
	? Sentry.captureRequestError
	: () => undefined;

export const initializeSentry = async (): Promise<void> => {
	if (!SENTRY_DSN) {
		return;
	}

	if (process.env.NEXT_RUNTIME === "nodejs") {
		await import("./server");
	}

	if (process.env.NEXT_RUNTIME === "edge") {
		await import("./edge");
	}
};
