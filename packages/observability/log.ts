type LogLevel = "debug" | "info" | "warn" | "error";

type LogPayload = Record<string, unknown>;

const serializePayload = (payload: LogPayload): LogPayload => {
	const result: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(payload)) {
		if (value instanceof Error) {
			result[key] = {
				message: value.message,
				name: value.name,
				stack: value.stack,
				...(Object.keys(value).length > 0 ? value : {}),
			};
		} else {
			result[key] = value;
		}
	}
	return result;
};

const write = (
	level: LogLevel,
	service: string,
	message: string,
	payload?: LogPayload,
) => {
	const entry = {
		timestamp: new Date().toISOString(),
		level,
		service,
		message,
		...(payload ? { payload: serializePayload(payload) } : {}),
	};

	const line = JSON.stringify(entry);

	if (level === "error") {
		console.error(line);
		return;
	}

	if (level === "warn") {
		console.warn(line);
		return;
	}

	console.log(line);
};

export const log = {
	debug: (message: string, payload?: LogPayload) =>
		write("debug", "app", message, payload),
	info: (message: string, payload?: LogPayload) =>
		write("info", "app", message, payload),
	warn: (message: string, payload?: LogPayload) =>
		write("warn", "app", message, payload),
	error: (message: string, payload?: LogPayload) =>
		write("error", "app", message, payload),
};

/**
 * Service-tagged logger factory. Mirrors src/logger.ts createLogger but lives
 * on the "./log" subpath, which is the only @repo/observability entry point
 * that Next.js (apps/app, apps/api) can bundle — the root "." export maps to
 * src/index.ts whose `export * from "./logger.js"` does not resolve under
 * the Next webpack build (module appears to have no exports). Worker code
 * (tsx runtime) may keep importing createLogger from the root.
 */
export const createLogger = (service: string) => ({
	debug: (message: string, payload?: LogPayload) =>
		write("debug", service, message, payload),
	info: (message: string, payload?: LogPayload) =>
		write("info", service, message, payload),
	warn: (message: string, payload?: LogPayload) =>
		write("warn", service, message, payload),
	error: (message: string, payload?: LogPayload) =>
		write("error", service, message, payload),
});
