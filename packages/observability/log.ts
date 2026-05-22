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

/**
 * Structured JSON logger. Each call emits a single-line JSON object that is
 * picked up by Vercel log drain → Sentry Logs.
 *
 * Usage:
 *   import { log } from "@repo/observability/log";
 *   log.warn("arcjet.denied", { ip, rule });
 *
 * The `service` field defaults to "app". To use a different service tag, use
 * createLogger() from "@repo/observability" instead:
 *   const logger = createLogger("campaign-scheduler");
 */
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
