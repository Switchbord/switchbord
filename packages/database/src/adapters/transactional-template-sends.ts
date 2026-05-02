import type { Contact, Message } from "@repo/domain";
import type { TemplateComponent } from "@repo/whatsapp";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json, Row } from "../../types";
import { normalizePhoneNumber } from "./contacts";
import {
	appendOutboundMessageInSupabase,
	findOrCreateOutboundConversationInSupabase,
	insertAuditLog,
} from "./messages";
import {
	expectData,
	extractPayloadRecord,
	mapContactRow,
	nowIso,
} from "./shared";
import { resolveWorkspaceContext } from "./workspaces";

type JsonRecord = Record<string, Json | undefined>;

type BodyVariablesInput = readonly string[] | Record<string, string>;

type ButtonUrlVariableInput = {
	readonly index: number;
	readonly text?: string;
	readonly suffix?: string;
};

type HeaderDocumentInput = {
	readonly link: string;
	readonly filename?: string;
};

type HeaderImageInput = {
	readonly link: string;
};

export type TransactionalTemplateVariablesInput = {
	readonly body?: BodyVariablesInput;
	readonly buttons?: {
		readonly url?: readonly ButtonUrlVariableInput[];
	};
	readonly header?: {
		readonly document?: HeaderDocumentInput;
		readonly image?: HeaderImageInput;
	};
};

export type TransactionalTemplateRecipientInput = {
	readonly phoneE164: string;
	readonly externalId?: string;
	readonly name?: string;
	readonly metadata?: Record<string, unknown>;
};

export type TransactionalTemplateSendInput = {
	readonly workspaceId: string;
	readonly templateName: string;
	readonly templateLocale?: string;
	readonly recipient: TransactionalTemplateRecipientInput;
	readonly variables?: TransactionalTemplateVariablesInput;
	readonly components?: TransactionalTemplateVariablesInput;
	readonly channelId?: string;
	readonly clientMessageId?: string;
	readonly idempotencyKey?: string;
	readonly metadata?: Record<string, unknown>;
	readonly source?: string;
	readonly apiKeyId?: string;
	readonly apiKeyPrefix?: string;
};

export type TransactionalTemplateSendResult = {
	readonly contactId: string;
	readonly conversationId: string;
	readonly messageId: string;
	readonly clientMessageId: string;
	readonly status: "queued";
	readonly reused: boolean;
	readonly idempotent: boolean;
};

export class TransactionalTemplateSendError extends Error {
	constructor(
		readonly code: string,
		message: string,
		readonly status = 400,
	) {
		super(message);
		this.name = "TransactionalTemplateSendError";
	}
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const asJsonObject = (
	value: Record<string, unknown> | undefined,
): JsonRecord => {
	if (!value) return {};
	return Object.fromEntries(
		Object.entries(value).filter(([, entryValue]) => entryValue !== undefined),
	) as JsonRecord;
};

const publicError = (code: string, message: string, status = 400) =>
	new TransactionalTemplateSendError(code, message, status);

const toBodyValues = (input: BodyVariablesInput): string[] => {
	if (Array.isArray(input)) {
		return input.map((value, index) => {
			const trimmed = String(value).trim();
			if (!trimmed) {
				throw publicError(
					"invalid_body_variable",
					`body variable at position ${index + 1} must be a non-empty string`,
				);
			}
			return trimmed;
		});
	}

	const values = Object.entries(input).map(([position, value]) => {
		const numericPosition = Number.parseInt(position, 10);
		if (
			!Number.isInteger(numericPosition) ||
			numericPosition < 1 ||
			String(numericPosition) !== position
		) {
			throw publicError(
				"invalid_body_variable_position",
				"body variable object keys must be 1-based numeric positions",
			);
		}
		const trimmed = String(value).trim();
		if (!trimmed) {
			throw publicError(
				"invalid_body_variable",
				`body variable at position ${numericPosition} must be a non-empty string`,
			);
		}
		return [numericPosition, trimmed] as const;
	});

	values.sort(([left], [right]) => left - right);
	return values.map(([, value]) => value);
};

const validateHttpsLink = (rawLink: string, field: string): string => {
	let url: URL;
	try {
		url = new URL(rawLink);
	} catch {
		throw publicError(
			"invalid_media_link",
			`${field} must be a valid HTTPS URL`,
		);
	}
	if (url.protocol !== "https:") {
		throw publicError("invalid_media_link", `${field} must use HTTPS`);
	}
	return url.toString();
};

export const compileTransactionalTemplateComponents = (
	input: TransactionalTemplateVariablesInput | undefined,
): TemplateComponent[] => {
	if (!input) return [];

	const components: TemplateComponent[] = [];

	if (input.header?.document) {
		const link = validateHttpsLink(
			input.header.document.link,
			"header.document.link",
		);
		const filename = input.header.document.filename?.trim();
		if (input.header.document.filename !== undefined && !filename) {
			throw publicError(
				"invalid_document_filename",
				"header.document.filename must be non-empty when provided",
			);
		}
		components.push({
			type: "header",
			parameters: [
				{
					type: "document",
					document: {
						link,
						...(filename ? { filename } : {}),
					},
				},
			],
		});
	} else if (input.header?.image) {
		const link = validateHttpsLink(
			input.header.image.link,
			"header.image.link",
		);
		components.push({
			type: "header",
			parameters: [
				{
					type: "image",
					image: { link },
				},
			],
		});
	}

	if (input.body) {
		if (Array.isArray(input.body)) {
			const bodyValues = toBodyValues(input.body);
			if (bodyValues.length > 0) {
				components.push({
					type: "body",
					parameters: bodyValues.map((text) => ({ type: "text", text })),
				});
			}
		} else {
			const entries = Object.entries(input.body);
			const hasNamedVariables = entries.some(([key]) => !/^\d+$/.test(key));
			if (hasNamedVariables) {
				components.push({
					type: "body",
					parameters: entries.map(([parameter_name, text]) => ({
						type: "text",
						parameter_name,
						text,
					})),
				});
			} else {
				const bodyValues = toBodyValues(input.body);
				if (bodyValues.length > 0) {
					components.push({
						type: "body",
						parameters: bodyValues.map((text) => ({ type: "text", text })),
					});
				}
			}
		}
	}

	for (const button of input.buttons?.url ?? []) {
		const text = (button.text ?? button.suffix ?? "").trim();
		if (!text) {
			throw publicError(
				"missing_button_url_variable",
				`URL button variable for index ${button.index} is required`,
			);
		}
		if (!Number.isInteger(button.index) || button.index < 0) {
			throw publicError(
				"invalid_button_index",
				"URL button index must be a zero-based integer",
			);
		}
		components.push({
			type: "button",
			sub_type: "url",
			index: button.index,
			parameters: [{ type: "text", text }],
		});
	}

	return components;
};

const extractUrlButtonIndexes = (template: Row<"templates">): number[] => {
	const components = Array.isArray(template.components)
		? template.components
		: [];
	const buttonsComponent = components.find(
		(component) =>
			isRecord(component) && String(component.type).toUpperCase() === "BUTTONS",
	);
	if (!isRecord(buttonsComponent) || !Array.isArray(buttonsComponent.buttons)) {
		return [];
	}
	return buttonsComponent.buttons.flatMap((button: unknown, index: number) => {
		if (!isRecord(button) || String(button.type).toUpperCase() !== "URL") {
			return [];
		}
		const url = typeof button.url === "string" ? button.url : "";
		return url.includes("{{") ? [index] : [];
	});
};

const validateButtonVariablesForTemplate = (
	template: Row<"templates">,
	components: readonly TemplateComponent[],
) => {
	const requiredIndexes = extractUrlButtonIndexes(template);
	if (requiredIndexes.length === 0) return;
	const providedIndexes = new Set(
		components
			.filter(
				(component) =>
					component.type === "button" && component.sub_type === "url",
			)
			.map((component) => component.index),
	);
	const missing = requiredIndexes.filter(
		(index) => !providedIndexes.has(index),
	);
	if (missing.length > 0) {
		throw publicError(
			"missing_button_url_variable",
			`Missing URL button variable for button index ${missing.join(", ")}`,
		);
	}
};

const validateTemplateForTransactionalSend = (template: Row<"templates">) => {
	if (template.status !== "approved") {
		throw publicError(
			"template_not_approved",
			`Template ${template.name} is not approved`,
			400,
		);
	}
	if (template.category !== "utility") {
		throw publicError(
			"template_category_not_allowed",
			"Only approved UTILITY templates may be sent through this endpoint",
			400,
		);
	}
};

const loadTemplate = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly name: string;
		readonly locale?: string;
	},
): Promise<Row<"templates">> => {
	let query = admin
		.from("templates")
		.select("*")
		.eq("workspace_id", input.workspaceId)
		.eq("name", input.name);

	if (input.locale) {
		query = query.eq("locale", input.locale);
	}

	const result = await query
		.order("updated_at", { ascending: false })
		.limit(1)
		.maybeSingle();

	if (result.error) {
		throw new Error(`load transactional template: ${result.error.message}`);
	}
	if (!result.data) {
		throw publicError("template_not_found", "Template not found", 404);
	}
	return result.data;
};

const resolveActiveChannel = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	channelId?: string,
): Promise<Row<"channels">> => {
	if (channelId) {
		const result = await admin
			.from("channels")
			.select("*")
			.eq("workspace_id", workspaceId)
			.eq("id", channelId)
			.eq("is_active", true)
			.maybeSingle();
		if (result.error) {
			throw new Error(
				`load transactional send channel: ${result.error.message}`,
			);
		}
		if (!result.data) {
			throw publicError(
				"channel_not_found",
				"Active WhatsApp channel not found",
				404,
			);
		}
		return result.data;
	}

	// Predictable default channel selection: active WhatsApp channel in the
	// workspace, ordered by most recently updated then creation time, first row.
	const result = await admin
		.from("channels")
		.select("*")
		.eq("workspace_id", workspaceId)
		.eq("provider", "meta_whatsapp_cloud")
		.eq("is_active", true)
		.order("updated_at", { ascending: false })
		.order("created_at", { ascending: false })
		.limit(1)
		.maybeSingle();
	if (result.error) {
		throw new Error(`resolve active WhatsApp channel: ${result.error.message}`);
	}
	if (!result.data) {
		throw publicError(
			"channel_not_found",
			"No active WhatsApp channel found",
			404,
		);
	}
	return result.data;
};

const findContactByExternalId = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	externalId: string | undefined,
): Promise<Row<"contacts"> | null> => {
	if (!externalId) return null;
	const result = await admin
		.from("contacts")
		.select("*")
		.eq("workspace_id", workspaceId)
		.eq("external_reference_id", externalId)
		.maybeSingle();
	if (result.error) {
		throw new Error(`load contact by external id: ${result.error.message}`);
	}
	return result.data;
};

const findContactByPhone = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	phoneE164: string,
): Promise<Row<"contacts"> | null> => {
	const result = await admin
		.from("contacts")
		.select("*")
		.eq("workspace_id", workspaceId)
		.eq("phone_e164", phoneE164)
		.maybeSingle();
	if (result.error) {
		throw new Error(`load contact by phone: ${result.error.message}`);
	}
	return result.data;
};

const findOrCreateTransactionalContact = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	recipient: TransactionalTemplateRecipientInput,
): Promise<Contact> => {
	const phoneE164 = normalizePhoneNumber(recipient.phoneE164);
	const externalMatch = await findContactByExternalId(
		admin,
		workspaceId,
		recipient.externalId,
	);
	const phoneMatch = await findContactByPhone(admin, workspaceId, phoneE164);

	if (externalMatch && phoneMatch && externalMatch.id !== phoneMatch.id) {
		throw publicError(
			"contact_identity_conflict",
			"Recipient externalId and phoneE164 match different contacts",
			409,
		);
	}

	const existing = externalMatch ?? phoneMatch;
	const metadata = asJsonObject(recipient.metadata);
	if (existing) {
		const update: Partial<Row<"contacts">> = {
			updated_at: nowIso(),
		};
		if (!existing.external_reference_id && recipient.externalId) {
			update.external_reference_id = recipient.externalId;
		}
		if (recipient.name && !existing.name) {
			update.name = recipient.name;
		}
		if (Object.keys(metadata).length > 0) {
			update.metadata = {
				...extractPayloadRecord(existing.metadata),
				...metadata,
			} as Json;
		}

		const updateResult = await admin
			.from("contacts")
			.update(update)
			.eq("workspace_id", workspaceId)
			.eq("id", existing.id)
			.select("*")
			.single();
		const row = expectData(
			updateResult.data,
			updateResult.error,
			"update transactional send contact",
		);
		return mapContactRow(row, []);
	}

	const insertResult = await admin
		.from("contacts")
		.insert({
			workspace_id: workspaceId,
			phone_e164: phoneE164,
			external_reference_id: recipient.externalId ?? null,
			name: recipient.name ?? null,
			metadata,
			subscriber_status: "subscribed",
			locale: "en-US",
		})
		.select("*")
		.single();
	const row = expectData(
		insertResult.data,
		insertResult.error,
		"create transactional send contact",
	);
	await insertAuditLog(admin, {
		workspaceId,
		actorType: "integration",
		action: "contact.created",
		entityType: "contact",
		entityId: row.id,
		summary: "Created contact from transactional template send.",
	});
	return mapContactRow(row, []);
};

const findExistingMessage = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly clientMessageId: string;
	},
): Promise<Message | null> => {
	const result = await admin
		.from("messages")
		.select("*")
		.eq("workspace_id", input.workspaceId)
		.eq("client_message_id", input.clientMessageId)
		.maybeSingle();
	if (result.error) {
		throw new Error(
			`load existing transactional message: ${result.error.message}`,
		);
	}
	if (!result.data) return null;
	const { mapMessageRow } = await import("./conversations");
	return mapMessageRow(result.data);
};

const messageClientId = (message: Message): string | undefined =>
	message.meta?.clientMessageId ?? message.meta?.client_message_id;

export const sendTransactionalTemplateInSupabase = async (
	admin: SupabaseClient<Database>,
	input: TransactionalTemplateSendInput,
): Promise<TransactionalTemplateSendResult> => {
	const { workspaceId } = await resolveWorkspaceContext(admin, {
		workspaceId: input.workspaceId,
	});
	const idempotencyKey = input.clientMessageId ?? input.idempotencyKey;
	const variableInput = input.components ?? input.variables;
	const template = await loadTemplate(admin, {
		workspaceId,
		name: input.templateName,
		locale: input.templateLocale,
	});
	validateTemplateForTransactionalSend(template);
	const templateComponents =
		compileTransactionalTemplateComponents(variableInput);
	validateButtonVariablesForTemplate(template, templateComponents);

	if (idempotencyKey) {
		const existing = await findExistingMessage(admin, {
			workspaceId,
			clientMessageId: idempotencyKey,
		});
		if (existing) {
			const existingRowResult = await admin
				.from("messages")
				.select("contact_id, conversation_id")
				.eq("workspace_id", workspaceId)
				.eq("id", existing.id)
				.maybeSingle();
			const existingRow = expectData(
				existingRowResult.data,
				existingRowResult.error,
				"load existing transactional message identity",
			);
			return {
				contactId: existingRow.contact_id,
				conversationId: existingRow.conversation_id,
				messageId: existing.id,
				clientMessageId: messageClientId(existing) ?? idempotencyKey,
				status: "queued",
				reused: true,
				idempotent: true,
			};
		}
	}

	const channel = await resolveActiveChannel(
		admin,
		workspaceId,
		input.channelId,
	);
	const contact = await findOrCreateTransactionalContact(
		admin,
		workspaceId,
		input.recipient,
	);
	const conversation = await findOrCreateOutboundConversationInSupabase(admin, {
		workspaceId,
		channelId: channel.id,
		contactId: contact.id,
	});

	const message = await appendOutboundMessageInSupabase(
		admin,
		conversation.id,
		{
			body: input.templateName,
			sendMode: "template",
			clientMessageId: idempotencyKey,
			templateName: input.templateName,
			templateLocale: template.locale,
			templateComponents,
			authorLabel: "API",
			skipOperatorTemplatePickerValidation: true,
		},
		workspaceId,
	);
	if (!message) {
		throw publicError("conversation_not_found", "Conversation not found", 404);
	}

	const createdClientMessageId = messageClientId(message);
	if (!createdClientMessageId) {
		throw new Error(
			"transactional template send message missing clientMessageId",
		);
	}

	await insertAuditLog(admin, {
		workspaceId,
		actorType: "integration",
		action: "api.template_sends.queued",
		entityType: "message",
		entityId: message.id,
		summary: `Queued transactional template ${input.templateName}.`,
	});

	const messageRow = await admin
		.from("messages")
		.select("payload")
		.eq("workspace_id", workspaceId)
		.eq("id", message.id)
		.maybeSingle();
	if (!messageRow.error && messageRow.data) {
		const payload = extractPayloadRecord(messageRow.data.payload);
		await admin
			.from("messages")
			.update({
				payload: {
					...payload,
					source: input.source ?? "api.template_sends",
					apiKeyId: input.apiKeyId,
					apiKeyPrefix: input.apiKeyPrefix,
					externalId: input.recipient.externalId,
					idempotencyKey,
					metadata: asJsonObject(input.metadata),
				} as Json,
			})
			.eq("workspace_id", workspaceId)
			.eq("id", message.id);
	}

	return {
		contactId: contact.id,
		conversationId: conversation.id,
		messageId: message.id,
		clientMessageId: createdClientMessageId,
		status: "queued",
		reused: false,
		idempotent: Boolean(idempotencyKey),
	};
};
