type LogLevel = "debug" | "info" | "warn" | "error";

type LogPayload = Record<string, unknown>;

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
		...(payload ? { payload } : {}),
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

export interface Logger {
	debug: (message: string, payload?: LogPayload) => void;
	info: (message: string, payload?: LogPayload) => void;
	warn: (message: string, payload?: LogPayload) => void;
	error: (message: string, payload?: LogPayload) => void;
}

export const createLogger = (service: string): Logger => ({
	debug: (message, payload) => write("debug", service, message, payload),
	info: (message, payload) => write("info", service, message, payload),
	warn: (message, payload) => write("warn", service, message, payload),
	error: (message, payload) => write("error", service, message, payload),
});
