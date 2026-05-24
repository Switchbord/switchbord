import * as Sentry from "@sentry/nextjs";

export const parseError = (error: unknown): string => {
	if (error instanceof Error) {
		return error.message;
	}

	if (typeof error === "string") {
		return error;
	}

	if (error && typeof error === "object" && "message" in error) {
		return String(error.message);
	}

	return "An error occurred";
};

export const captureException = (
	error: unknown,
	context?: Record<string, unknown>,
): void => {
	const dsn = process.env.SENTRY_DSN || process.env.NEXT_PUBLIC_SENTRY_DSN;
	if (!dsn) {
		console.error(
			"[observability] Error captured without Sentry:",
			parseError(error),
		);
		return;
	}

	Sentry.captureException(error, {
		extra: context,
	});
};

export const captureMessage = (
	message: string,
	level: "fatal" | "error" | "warning" | "info" | "debug" = "info",
): void => {
	const dsn = process.env.SENTRY_DSN || process.env.NEXT_PUBLIC_SENTRY_DSN;
	if (!dsn) {
		console.log(`[observability] ${level}: ${message}`);
		return;
	}

	Sentry.captureMessage(message, level);
};

export const setUser = (user: { id: string; email?: string } | null): void => {
	Sentry.setUser(user);
};
