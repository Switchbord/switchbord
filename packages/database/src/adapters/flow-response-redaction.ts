const FLOW_RESPONSE_SENSITIVE_KEYS = new Set([
	"name",
	"firstname",
	"lastname",
	"fullname",
	"email",
	"phone",
	"mobile",
	"address",
	"taxcode",
	"codicefiscale",
	"document",
	"documentnumber",
]);

const FLOW_RESPONSE_HIDDEN_KEYS = new Set(["flowtoken", "screen", "screenid"]);

const normalizeFlowKey = (key: string) =>
	key.replace(/[_-]+/g, "").toLowerCase();

const redactFlowEntry = (key: string, value: unknown): unknown | undefined => {
	const normalizedKey = normalizeFlowKey(key);
	if (FLOW_RESPONSE_HIDDEN_KEYS.has(normalizedKey)) return undefined;
	if (FLOW_RESPONSE_SENSITIVE_KEYS.has(normalizedKey)) return "[redacted]";
	return redactFlowValue(value);
};

const redactFlowValue = (value: unknown): unknown | undefined => {
	if (Array.isArray(value)) {
		const entries = value
			.map((entry) => redactFlowValue(entry))
			.filter((entry) => entry !== undefined);
		return entries.length > 0 ? entries : undefined;
	}
	if (value && typeof value === "object") {
		const entries = Object.entries(value as Record<string, unknown>).flatMap(
			([key, entry]) => {
				const redacted = redactFlowEntry(key, entry);
				return redacted === undefined ? [] : [[key, redacted] as const];
			},
		);
		return entries.length > 0 ? Object.fromEntries(entries) : undefined;
	}
	return value;
};

export const redactFlowResponseForStorage = (
	value: Record<string, unknown> | null | undefined,
): Record<string, unknown> | null => {
	const redacted = redactFlowValue(value);
	return redacted && typeof redacted === "object" && !Array.isArray(redacted)
		? (redacted as Record<string, unknown>)
		: null;
};

export const sanitizeFlowResponseForInbox = (
	value: unknown,
): Record<string, unknown> | undefined => {
	const redacted = redactFlowValue(value);
	return redacted && typeof redacted === "object" && !Array.isArray(redacted)
		? (redacted as Record<string, unknown>)
		: undefined;
};
