type JsonRecord = Record<string, unknown>;

const compactValue = (value: unknown): unknown => {
	if (value == null) return undefined;
	if (typeof value === "string") {
		const trimmed = value.trim();
		return trimmed.length > 0 ? value : undefined;
	}
	if (Array.isArray(value)) {
		const compacted = value
			.map((entry) => compactValue(entry))
			.filter((entry) => entry !== undefined);
		return compacted.length > 0 ? compacted : undefined;
	}
	if (typeof value === "object") {
		const compacted = compactRecord(value as JsonRecord);
		return Object.keys(compacted).length > 0 ? compacted : undefined;
	}
	return value;
};

export const compactRecord = (input: JsonRecord): JsonRecord =>
	Object.fromEntries(
		Object.entries(input)
			.map(([key, value]) => [key, compactValue(value)] as const)
			.filter(([, value]) => value !== undefined),
	);

const unixSeconds = (iso: string): number => {
	const millis = Date.parse(iso);
	if (!Number.isFinite(millis)) throw new Error("meta_capi_invalid_event_time");
	return Math.floor(millis / 1000);
};

export function buildBusinessMessagingCapiPayload(input: {
	readonly eventName: string;
	readonly eventTime: string;
	readonly eventId: string;
	readonly userData: JsonRecord;
	readonly customData: JsonRecord;
	readonly testEventCode?: string | null;
	readonly partnerAgent?: string;
}): { data: JsonRecord[]; partner_agent: string; test_event_code?: string } {
	const event: JsonRecord = {
		event_name: input.eventName,
		event_time: unixSeconds(input.eventTime),
		event_id: input.eventId,
		action_source: "business_messaging",
		messaging_channel: "whatsapp",
		user_data: compactRecord(input.userData),
		custom_data: compactRecord(input.customData),
	};
	const testEventCode = input.testEventCode?.trim();
	return {
		data: [event],
		partner_agent: input.partnerAgent?.trim() || "switchbord",
		...(testEventCode ? { test_event_code: testEventCode } : {}),
	};
}
