import { z } from "zod";

export const messageStatusSchema = z.enum([
	"accepted",
	"queued",
	"sent",
	"delivered",
	"read",
	"failed",
]);

export const outboundMessageSchema = z.object({
	to: z.string().min(1),
	type: z.enum(["text", "template", "interactive", "media"]),
	body: z.string().optional(),
	templateName: z.string().optional(),
	language: z.string().optional(),
	metadata: z.record(z.string(), z.unknown()).optional(),
});

export const contactUpdateSchema = z.object({
	external_reference_id: z.string().optional(),
	phone_number: z.string().min(1),
	source_type: z.string().default("internal"),
	person_properties: z.record(z.string(), z.unknown()).default({}),
});

export const journeyTriggerSchema = z.object({
	phone_number: z.string().min(1),
	flow_id: z.string().optional(),
	trigger_id: z.string().optional(),
	payload: z.record(z.string(), z.unknown()).default({}),
});

export const webhookEnvelopeSchema = z.object({
	object: z.string(),
	entry: z.array(
		z.object({
			id: z.string(),
			changes: z.array(z.record(z.string(), z.unknown())),
		}),
	),
});

export type MessageStatus = z.infer<typeof messageStatusSchema>;
export type OutboundMessage = z.infer<typeof outboundMessageSchema>;
export type ContactUpdate = z.infer<typeof contactUpdateSchema>;
export type JourneyTrigger = z.infer<typeof journeyTriggerSchema>;
export type WebhookEnvelope = z.infer<typeof webhookEnvelopeSchema>;

export interface NormalizedWebhookMessage {
	readonly providerMessageId: string;
	readonly phoneNumberId?: string;
	readonly displayPhoneNumber?: string;
	readonly wabaId?: string;
	readonly from: string;
	readonly profileName?: string;
	readonly timestamp: string;
	readonly type: string;
	readonly body: string;
	readonly raw: Record<string, unknown>;
}

export interface NormalizedWebhookStatus {
	readonly providerMessageId: string;
	readonly phoneNumberId?: string;
	readonly displayPhoneNumber?: string;
	readonly wabaId?: string;
	readonly recipientId?: string;
	readonly status: string;
	readonly timestamp?: string;
	readonly conversationId?: string;
	readonly conversationOriginType?: string;
	readonly conversationExpiration?: string;
	readonly errorCode?: string;
	readonly raw: Record<string, unknown>;
}

export interface NormalizedWebhookEnvelope {
	readonly messages: readonly NormalizedWebhookMessage[];
	readonly statuses: readonly NormalizedWebhookStatus[];
}

export interface MetaTextSendPayload {
	readonly messaging_product: "whatsapp";
	readonly recipient_type: "individual";
	readonly to: string;
	readonly type: "text";
	readonly text: {
		readonly preview_url: boolean;
		readonly body: string;
	};
}

export interface MetaTemplateSendPayload {
	readonly messaging_product: "whatsapp";
	readonly recipient_type: "individual";
	readonly to: string;
	readonly type: "template";
	readonly template: {
		readonly name: string;
		readonly language: {
			readonly code: string;
		};
	};
}

export type MetaSendPayload = MetaTextSendPayload | MetaTemplateSendPayload;

export interface MetaSendResponse {
	readonly contacts: readonly {
		readonly input?: string;
		readonly wa_id?: string;
	}[];
	readonly messages: readonly {
		readonly id: string;
		readonly message_status?: string;
	}[];
}

export const providerConstraints = {
	apiVersion: "v23.0",
	serviceWindowHours: 24,
	pairRateLimitSeconds: 6,
	defaultThroughputMessagesPerSecond: 80,
	eligibleUpgradeThroughputMessagesPerSecond: 1000,
} as const;

const asRecord = (value: unknown): Record<string, unknown> | null =>
	typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;

const asString = (value: unknown): string | undefined =>
	typeof value === "string" && value.length > 0 ? value : undefined;

const asArray = (value: unknown): readonly unknown[] =>
	Array.isArray(value) ? value : [];

const toIsoTimestamp = (value: unknown): string => {
	if (typeof value === "number") {
		return new Date(value * 1000).toISOString();
	}

	if (typeof value === "string" && /^\d+$/.test(value)) {
		return new Date(Number(value) * 1000).toISOString();
	}

	if (typeof value === "string") {
		const parsed = new Date(value);

		if (!Number.isNaN(parsed.getTime())) {
			return parsed.toISOString();
		}
	}

	return new Date().toISOString();
};

const getMessageBody = (message: Record<string, unknown>): string => {
	const type = asString(message.type) ?? "unknown";

	if (type === "text") {
		return asString(asRecord(message.text)?.body) ?? "";
	}

	if (type === "button") {
		return asString(asRecord(message.button)?.text) ?? "[button reply]";
	}

	if (type === "interactive") {
		const interactive = asRecord(message.interactive);
		const buttonReply = asRecord(interactive?.button_reply);
		const listReply = asRecord(interactive?.list_reply);

		return (
			asString(buttonReply?.title) ??
			asString(listReply?.title) ??
			`[interactive:${asString(interactive?.type) ?? "unknown"}]`
		);
	}

	if (type === "reaction") {
		const emoji = asString(asRecord(message.reaction)?.emoji);

		return emoji ? `[reaction] ${emoji}` : "[reaction]";
	}

	if (
		type === "image" ||
		type === "video" ||
		type === "audio" ||
		type === "document" ||
		type === "sticker" ||
		type === "location"
	) {
		return `[${type} message]`;
	}

	return `[${type} message]`;
};

export const normalizeMetaRecipient = (recipient: string) => {
	const trimmed = recipient.trim();
	if (trimmed.startsWith("+")) {
		return trimmed;
	}

	return `+${trimmed.replace(/\D+/g, "")}`;
};

export const normalizeMetaTemplateLanguage = (language: string) =>
	language.replace(/-/g, "_");

export const buildMetaSendPayload = (input: {
	readonly to: string;
	readonly body: string;
	readonly sendMode: "freeform" | "template";
	readonly templateName?: string;
	readonly templateLanguage?: string;
	readonly previewUrl?: boolean;
}): MetaSendPayload => {
	const to = normalizeMetaRecipient(input.to);

	if (input.sendMode === "template") {
		if (!input.templateName) {
			throw new Error("template_name_required");
		}

		return {
			messaging_product: "whatsapp",
			recipient_type: "individual",
			to,
			type: "template",
			template: {
				name: input.templateName,
				language: {
					code: normalizeMetaTemplateLanguage(
						input.templateLanguage ?? "en_US",
					),
				},
			},
		};
	}

	return {
		messaging_product: "whatsapp",
		recipient_type: "individual",
		to,
		type: "text",
		text: {
			preview_url: input.previewUrl ?? true,
			body: input.body,
		},
	};
};

export const parseMetaSendResponse = (
	value: unknown,
): MetaSendResponse | null => {
	const payload =
		typeof value === "object" && value !== null && !Array.isArray(value)
			? (value as Record<string, unknown>)
			: null;

	if (!payload) {
		return null;
	}

	const contacts = Array.isArray(payload.contacts)
		? payload.contacts
				.map((entry) =>
					typeof entry === "object" && entry !== null && !Array.isArray(entry)
						? {
								input:
									typeof (entry as Record<string, unknown>).input === "string"
										? ((entry as Record<string, unknown>).input as string)
										: undefined,
								wa_id:
									typeof (entry as Record<string, unknown>).wa_id === "string"
										? ((entry as Record<string, unknown>).wa_id as string)
										: undefined,
							}
						: null,
				)
				.filter((entry): entry is NonNullable<typeof entry> => entry !== null)
		: [];

	const messages = Array.isArray(payload.messages)
		? payload.messages
				.map((entry) => {
					if (
						typeof entry !== "object" ||
						entry === null ||
						Array.isArray(entry)
					) {
						return null;
					}

					const record = entry as Record<string, unknown>;
					return typeof record.id === "string"
						? {
								id: record.id,
								message_status:
									typeof record.message_status === "string"
										? record.message_status
										: undefined,
							}
						: null;
				})
				.filter((entry): entry is NonNullable<typeof entry> => entry !== null)
		: [];

	if (messages.length === 0) {
		return null;
	}

	return {
		contacts,
		messages,
	};
};

export const extractMetaWebhookSignals = (
	input: WebhookEnvelope,
): NormalizedWebhookEnvelope => {
	const messages: NormalizedWebhookMessage[] = [];
	const statuses: NormalizedWebhookStatus[] = [];

	for (const entry of input.entry) {
		for (const change of entry.changes) {
			const value = asRecord(change.value);
			const metadata = asRecord(value?.metadata);
			const contacts = asArray(value?.contacts);

			for (const item of asArray(value?.messages)) {
				const message = asRecord(item);

				if (!message) {
					continue;
				}

				const providerMessageId = asString(message.id);
				const from = asString(message.from);

				if (!providerMessageId || !from) {
					continue;
				}

				const matchingContact =
					contacts.find(
						(contact) => asString(asRecord(contact)?.wa_id) === from,
					) ?? contacts[0];

				const contactProfile = asRecord(asRecord(matchingContact)?.profile);

				messages.push({
					providerMessageId,
					phoneNumberId: asString(metadata?.phone_number_id),
					displayPhoneNumber: asString(metadata?.display_phone_number),
					wabaId: entry.id,
					from,
					profileName: asString(contactProfile?.name),
					timestamp: toIsoTimestamp(message.timestamp),
					type: asString(message.type) ?? "unknown",
					body: getMessageBody(message),
					raw: message,
				});
			}

			for (const item of asArray(value?.statuses)) {
				const status = asRecord(item);

				if (!status) {
					continue;
				}

				const providerMessageId = asString(status.id);

				if (!providerMessageId) {
					continue;
				}

				const errorCode = asString(asRecord(asArray(status.errors)[0])?.code);
				const conversation = asRecord(status.conversation);
				const origin = asRecord(conversation?.origin);

				statuses.push({
					providerMessageId,
					phoneNumberId: asString(metadata?.phone_number_id),
					displayPhoneNumber: asString(metadata?.display_phone_number),
					wabaId: entry.id,
					recipientId: asString(status.recipient_id),
					status: asString(status.status) ?? "unknown",
					timestamp: status.timestamp
						? toIsoTimestamp(status.timestamp)
						: undefined,
					conversationId: asString(conversation?.id),
					conversationOriginType: asString(origin?.type),
					conversationExpiration: asString(conversation?.expiration_timestamp),
					errorCode,
					raw: status,
				});
			}
		}
	}

	return {
		messages,
		statuses,
	};
};

export const summarizeWebhookEnvelope = (input: WebhookEnvelope) => {
	const normalized = extractMetaWebhookSignals(input);
	const firstField = input.entry[0]?.changes[0]?.field;
	const changeCount = input.entry.reduce(
		(total, current) => total + current.changes.length,
		0,
	);
	const topic =
		normalized.messages.length > 0
			? "messages"
			: normalized.statuses.length > 0
				? "message_status"
				: typeof firstField === "string" && firstField.length > 0
					? firstField
					: "unknown";

	return {
		object: input.object,
		entries: input.entry.length,
		changeCount,
		topic,
		messageCount:
			normalized.messages.length > 0
				? normalized.messages.length
				: topic === "messages"
					? changeCount
					: 0,
		statusCount: normalized.statuses.length,
	};
};
