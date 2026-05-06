import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types";
import { expectData, extractPayloadRecord, nowIso } from "./shared";

const WIDGET_SESSION_TOKEN_PREFIX = "widget_session_";
const WEBSITE_WIDGET_CONTACT_PHONE_PREFIX = "widget:";

const sha256 = (value: string) =>
	createHash("sha256").update(value).digest("hex");

const createSessionToken = () =>
	`${WIDGET_SESSION_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;

const normalizeMetadata = (value: unknown): Record<string, unknown> => {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		return {};
	}
	return value as Record<string, unknown>;
};

const buildWidgetContactPhone = (channelId: string, visitorId: string) =>
	`${WEBSITE_WIDGET_CONTACT_PHONE_PREFIX}${channelId}:${visitorId}`;

const getString = (value: unknown): string | null =>
	typeof value === "string" && value.trim().length > 0 ? value.trim() : null;

type WebsiteWidgetVisitorRow = {
	readonly id: string;
	readonly workspace_id: string;
	readonly channel_id: string;
	readonly external_visitor_id: string | null;
	readonly display_name: string | null;
	readonly email: string | null;
	readonly metadata: Json;
	readonly first_seen_at: string;
	readonly last_seen_at: string;
};

type WebsiteWidgetSessionRow = {
	readonly id: string;
	readonly workspace_id: string;
	readonly channel_id: string;
	readonly visitor_id: string;
	readonly conversation_id: string | null;
	readonly session_token_hash: string;
	readonly page_url: string | null;
	readonly referrer: string | null;
	readonly origin: string | null;
	readonly user_agent: string | null;
	readonly metadata: Json;
	readonly started_at: string;
	readonly last_seen_at: string;
	readonly closed_at: string | null;
};

type WebsiteWidgetSessionContext = WebsiteWidgetSessionRow & {
	readonly contact_id: string;
};

type MessageRow = {
	readonly id: string;
	readonly workspace_id: string;
	readonly conversation_id: string;
	readonly channel_id: string;
	readonly contact_id: string;
	readonly provider_message_id: string | null;
	readonly client_message_id: string | null;
	readonly direction: "inbound" | "outbound" | "system";
	readonly status: string;
	readonly body: string;
	readonly payload: Json;
	readonly author_label: string | null;
	readonly created_at: string;
	readonly updated_at: string;
};

export type WebsiteWidgetSessionEnvelope = {
	readonly sessionId: string;
	readonly sessionToken: string;
	readonly visitorId: string;
	readonly contactId: string;
	readonly conversationId: string;
	readonly channelId: string;
	readonly startedAt: string;
};

export type WebsiteWidgetInboundMessage = {
	readonly id: string;
	readonly clientMessageId: string | null;
	readonly sessionId: string;
	readonly visitorId: string;
	readonly conversationId: string;
	readonly channelId: string;
	readonly direction: "inbound";
	readonly text: string;
	readonly status: string;
	readonly createdAt: string;
};

export type WebsiteWidgetTranscriptMessage = {
	readonly id: string;
	readonly clientMessageId: string | null;
	readonly direction: "inbound" | "outbound" | "internal";
	readonly text: string;
	readonly status: string;
	readonly authorLabel: string | null;
	readonly createdAt: string;
};

export const hashWebsiteWidgetSessionToken = (token: string) => sha256(token);

export const createWebsiteWidgetSessionInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly channelId: string;
		readonly externalVisitorId?: string;
		readonly displayName?: string;
		readonly email?: string;
		readonly pageUrl?: string;
		readonly referrer?: string;
		readonly origin?: string | null;
		readonly userAgent?: string | null;
		readonly metadata?: Record<string, unknown>;
	},
): Promise<WebsiteWidgetSessionEnvelope> => {
	const now = nowIso();
	const externalVisitorId = getString(input.externalVisitorId ?? null);
	const existingVisitor = externalVisitorId
		? await (admin as any)
				.from("website_widget_visitors")
				.select("*")
				.eq("workspace_id", input.workspaceId)
				.eq("channel_id", input.channelId)
				.eq("external_visitor_id", externalVisitorId)
				.maybeSingle()
		: { data: null, error: null };

	if (existingVisitor.error) {
		throw new Error(
			`load website widget visitor: ${existingVisitor.error.message}`,
		);
	}

	const visitorRow = existingVisitor.data
		? expectData(
				(
					await (admin as any)
						.from("website_widget_visitors")
						.update({
							display_name:
								input.displayName ?? existingVisitor.data.display_name ?? null,
							email: input.email ?? existingVisitor.data.email ?? null,
							metadata: {
								...normalizeMetadata(existingVisitor.data.metadata),
								...(input.metadata ?? {}),
							},
							last_seen_at: now,
						})
						.eq("workspace_id", input.workspaceId)
						.eq("id", existingVisitor.data.id)
						.select("*")
						.single()
				).data as WebsiteWidgetVisitorRow | null,
				null,
				"update website widget visitor",
			)
		: expectData(
				(
					await (admin as any)
						.from("website_widget_visitors")
						.insert({
							workspace_id: input.workspaceId,
							channel_id: input.channelId,
							provider: "website_widget",
							external_visitor_id: externalVisitorId,
							display_name: input.displayName ?? null,
							email: input.email ?? null,
							metadata: input.metadata ?? {},
							last_seen_at: now,
						})
						.select("*")
						.single()
				).data as WebsiteWidgetVisitorRow | null,
				null,
				"create website widget visitor",
			);

	const contactPhone = buildWidgetContactPhone(input.channelId, visitorRow.id);
	const contactResult = await admin
		.from("contacts")
		.upsert(
			{
				workspace_id: input.workspaceId,
				external_reference_id: `website_widget:${visitorRow.id}`,
				phone_e164: contactPhone,
				name: input.displayName ?? visitorRow.display_name ?? "Website visitor",
				email: input.email ?? visitorRow.email ?? null,
				locale: "en-US",
				subscriber_status: "subscribed",
				metadata: {
					source: "website_widget",
					websiteWidgetVisitorId: visitorRow.id,
					websiteWidgetChannelId: input.channelId,
				},
				updated_at: now,
			},
			{ onConflict: "workspace_id,external_reference_id" },
		)
		.select("id")
		.single();
	const contact = expectData(
		contactResult.data,
		contactResult.error,
		"upsert widget contact",
	);

	const conversationResult = await admin
		.from("conversations")
		.insert({
			workspace_id: input.workspaceId,
			channel_id: input.channelId,
			contact_id: contact.id,
			subject: "Website chat",
			queue: "general",
			status: "open",
			unread_count: 0,
			tags: [],
			service_window_state: "open",
			last_message_at: now,
			metadata: {
				source: "website_widget",
				websiteWidgetVisitorId: visitorRow.id,
			},
		})
		.select("id")
		.single();
	const conversation = expectData(
		conversationResult.data,
		conversationResult.error,
		"create widget conversation",
	);

	const sessionToken = createSessionToken();
	const sessionResult = await (admin as any)
		.from("website_widget_sessions")
		.insert({
			workspace_id: input.workspaceId,
			channel_id: input.channelId,
			provider: "website_widget",
			visitor_id: visitorRow.id,
			conversation_id: conversation.id,
			session_token_hash: hashWebsiteWidgetSessionToken(sessionToken),
			page_url: input.pageUrl ?? null,
			referrer: input.referrer ?? null,
			origin: input.origin ?? null,
			user_agent: input.userAgent ?? null,
			metadata: input.metadata ?? {},
			last_seen_at: now,
		})
		.select("*")
		.single();
	const session = expectData(
		sessionResult.data as WebsiteWidgetSessionRow | null,
		sessionResult.error,
		"create website widget session",
	);

	return {
		sessionId: session.id,
		sessionToken,
		visitorId: visitorRow.id,
		contactId: contact.id,
		conversationId: conversation.id,
		channelId: input.channelId,
		startedAt: session.started_at,
	};
};

export const readWebsiteWidgetSessionByTokenInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly channelId: string;
		readonly sessionId: string;
		readonly sessionToken: string;
	},
): Promise<WebsiteWidgetSessionContext | null> => {
	const result = await (admin as any)
		.from("website_widget_sessions")
		.select("*")
		.eq("workspace_id", input.workspaceId)
		.eq("channel_id", input.channelId)
		.eq("id", input.sessionId)
		.eq("session_token_hash", hashWebsiteWidgetSessionToken(input.sessionToken))
		.is("closed_at", null)
		.maybeSingle();
	if (result.error) {
		throw new Error(`load website widget session: ${result.error.message}`);
	}
	const session = result.data as WebsiteWidgetSessionRow | null;
	if (!session?.conversation_id) return null;

	const conversationResult = await admin
		.from("conversations")
		.select("contact_id")
		.eq("workspace_id", input.workspaceId)
		.eq("channel_id", input.channelId)
		.eq("id", session.conversation_id)
		.maybeSingle();
	if (conversationResult.error) {
		throw new Error(
			`load website widget conversation: ${conversationResult.error.message}`,
		);
	}
	if (!conversationResult.data) return null;

	return {
		...session,
		contact_id: conversationResult.data.contact_id,
	};
};

export const appendWebsiteWidgetVisitorMessageInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly channelId: string;
		readonly sessionId: string;
		readonly sessionToken: string;
		readonly text: string;
		readonly clientMessageId?: string;
	},
): Promise<WebsiteWidgetInboundMessage | null> => {
	const session = await readWebsiteWidgetSessionByTokenInSupabase(admin, input);
	if (!session?.conversation_id) return null;

	const scopedClientMessageId = input.clientMessageId
		? `widget:${session.id}:${input.clientMessageId}`
		: null;
	const existing = scopedClientMessageId
		? await admin
				.from("messages")
				.select("*")
				.eq("workspace_id", input.workspaceId)
				.eq("conversation_id", session.conversation_id)
				.eq("channel_id", input.channelId)
				.eq("client_message_id", scopedClientMessageId)
				.maybeSingle()
		: { data: null, error: null };
	if (existing.error) {
		throw new Error(
			`load widget message idempotency key: ${existing.error.message}`,
		);
	}
	if (existing.data) {
		return mapWebsiteWidgetInboundMessage(existing.data as MessageRow, session);
	}

	const now = nowIso();
	const messageResult = await admin
		.from("messages")
		.insert({
			workspace_id: input.workspaceId,
			conversation_id: session.conversation_id,
			channel_id: input.channelId,
			contact_id: session.contact_id,
			provider_message_id: `website_widget:${randomUUID()}`,
			client_message_id: scopedClientMessageId,
			direction: "inbound",
			status: "accepted",
			send_mode: "freeform",
			author_label: "Website visitor",
			body: input.text,
			payload: {
				source: "website_widget",
				websiteWidgetSessionId: session.id,
				websiteWidgetVisitorId: session.visitor_id,
			},
			created_at: now,
			updated_at: now,
		})
		.select("*")
		.single();
	const message = expectData(
		messageResult.data as MessageRow | null,
		messageResult.error,
		"append website widget message",
	);

	await Promise.all([
		admin
			.from("conversations")
			.update({
				last_message_at: now,
				unread_count: 1,
				updated_at: now,
			})
			.eq("workspace_id", input.workspaceId)
			.eq("id", session.conversation_id),
		(admin as any)
			.from("website_widget_sessions")
			.update({ last_seen_at: now })
			.eq("workspace_id", input.workspaceId)
			.eq("id", session.id),
	]);

	return mapWebsiteWidgetInboundMessage(message, session);
};

export const listWebsiteWidgetMessagesInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly channelId: string;
		readonly sessionId: string;
		readonly sessionToken: string;
		readonly limit?: number;
		readonly after?: string;
	},
): Promise<WebsiteWidgetTranscriptMessage[] | null> => {
	const session = await readWebsiteWidgetSessionByTokenInSupabase(admin, input);
	if (!session?.conversation_id) return null;

	let query = admin
		.from("messages")
		.select(
			"id, client_message_id, direction, status, body, payload, author_label, created_at, updated_at",
		)
		.eq("workspace_id", input.workspaceId)
		.eq("conversation_id", session.conversation_id)
		.in("direction", ["inbound", "outbound"])
		.order("created_at", { ascending: true })
		.order("id", { ascending: true })
		.limit(Math.min(Math.max(input.limit ?? 50, 1), 100));
	if (input.after) {
		query = query.gt("created_at", input.after);
	}
	const result = await query;
	const rows = expectData(
		result.data as MessageRow[] | null,
		result.error,
		"list website widget messages",
	);
	return rows.map((row) => mapWebsiteWidgetTranscriptMessage(row, session));
};

const unscopeWidgetClientMessageId = (
	clientMessageId: string | null,
	sessionId: string,
) => {
	const prefix = `widget:${sessionId}:`;
	return clientMessageId?.startsWith(prefix)
		? clientMessageId.slice(prefix.length)
		: clientMessageId;
};

const mapWebsiteWidgetInboundMessage = (
	row: MessageRow,
	session: WebsiteWidgetSessionRow,
): WebsiteWidgetInboundMessage => ({
	id: row.id,
	clientMessageId: unscopeWidgetClientMessageId(
		row.client_message_id,
		session.id,
	),
	sessionId: session.id,
	visitorId: session.visitor_id,
	conversationId: session.conversation_id ?? "",
	channelId: row.channel_id,
	direction: "inbound",
	text: row.body,
	status: row.status,
	createdAt: row.created_at,
});

const mapWebsiteWidgetTranscriptMessage = (
	row: MessageRow,
	session: WebsiteWidgetSessionRow,
): WebsiteWidgetTranscriptMessage => {
	const payload = extractPayloadRecord(row.payload);
	return {
		id: row.id,
		clientMessageId: unscopeWidgetClientMessageId(
			row.client_message_id,
			session.id,
		),
		direction: row.direction === "system" ? "internal" : row.direction,
		text: row.body,
		status: row.status,
		authorLabel:
			getString(payload?.authorLabel) ?? getString(row.author_label) ?? null,
		createdAt: row.created_at,
	};
};
