import { createHash, randomBytes, randomUUID } from "node:crypto";
import { PROACTIVE_DRAFT_JOB_TYPE } from "@repo/domain";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types";
import { broadcastEvent } from "../broadcast";
import { CONVERSATION_UPDATED, MESSAGE_RECEIVED } from "../broadcast-events";
import {
	cancelPendingProactiveDraftsInSupabase,
	getGbAgentWorkspaceSettingsFromSupabase,
} from "./gb-agent-settings";
import {
	isOutboxDoorbellEnabled,
	OUTBOX_DOORBELL_JOB_COLUMNS,
	ringOutboxDoorbellsForRows,
} from "./outbox-doorbell";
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
	readonly anonymous_id?: string | null;
	readonly verified_external_id?: string | null;
	readonly identity_state?: "anonymous" | "claimed" | "verified";
	readonly identity_verified_at?: string | null;
	readonly identity_last_seen_at?: string | null;
	readonly verified_email?: string | null;
	readonly verified_phone_e164?: string | null;
	readonly verified_name?: string | null;
	readonly verified_locale?: string | null;
	readonly verified_avatar_url?: string | null;
	readonly verified_custom_fields?: Json;
	readonly attributes?: Json;
	readonly contact_id?: string | null;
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

/** A session row as resolved by readWebsiteWidgetSessionByTokenInSupabase. */
export type WebsiteWidgetSessionContext = WebsiteWidgetSessionRow & {
	readonly contact_id: string;
	readonly identity_state?: "anonymous" | "claimed" | "verified";
	readonly verified_external_id?: string | null;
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
	readonly identityState?: "anonymous" | "claimed" | "verified";
	readonly verifiedExternalId?: string;
};

export type WebsiteWidgetVerifiedIdentity = {
	readonly externalId: string;
	readonly email?: string;
	readonly phone?: string;
	readonly name?: string;
	readonly locale?: string;
	readonly avatarUrl?: string;
	readonly customFields?: Record<string, unknown>;
};

export type WebsiteWidgetIdentityResult = {
	readonly session: WebsiteWidgetSessionEnvelope;
	readonly messages: readonly WebsiteWidgetTranscriptMessage[];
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
		readonly anonymousId?: string;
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
	const anonymousId = getString(input.anonymousId ?? null);
	const externalVisitorId = getString(input.externalVisitorId ?? null);
	let existingVisitor: {
		data: WebsiteWidgetVisitorRow | null;
		error: Error | null;
	} = {
		data: null,
		error: null,
	};
	if (anonymousId) {
		// biome-ignore lint/suspicious/noExplicitAny: test/widget dynamic shape — pre-existing, typed at boundary
		existingVisitor = (await (admin as unknown as any)
			.from("website_widget_visitors")
			.select("*")
			.eq("workspace_id", input.workspaceId)
			.eq("channel_id", input.channelId)
			.eq("anonymous_id", anonymousId)
			.maybeSingle()) as typeof existingVisitor;
	} else if (externalVisitorId) {
		// biome-ignore lint/suspicious/noExplicitAny: test/widget dynamic shape — pre-existing, typed at boundary
		existingVisitor = (await (admin as unknown as any)
			.from("website_widget_visitors")
			.select("*")
			.eq("workspace_id", input.workspaceId)
			.eq("channel_id", input.channelId)
			.eq("external_visitor_id", externalVisitorId)
			.maybeSingle()) as typeof existingVisitor;
	}

	if (existingVisitor.error) {
		throw new Error(
			`load website widget visitor: ${existingVisitor.error.message}`,
		);
	}

	const visitorRow = existingVisitor.data
		? expectData(
				(
					await // biome-ignore lint/suspicious/noExplicitAny: widget admin client cast at the boundary — pre-existing
					(admin as unknown as any)
						.from("website_widget_visitors")
						.update({
							anonymous_id:
								anonymousId ?? existingVisitor.data.anonymous_id ?? null,
							external_visitor_id:
								externalVisitorId ??
								existingVisitor.data.external_visitor_id ??
								null,
							display_name:
								existingVisitor.data.identity_state === "verified"
									? existingVisitor.data.display_name
									: (input.displayName ??
										existingVisitor.data.display_name ??
										null),
							email:
								existingVisitor.data.identity_state === "verified"
									? existingVisitor.data.email
									: (input.email ?? existingVisitor.data.email ?? null),
							attributes: {
								...normalizeMetadata(existingVisitor.data.attributes),
								...(input.metadata ?? {}),
							},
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
					await // biome-ignore lint/suspicious/noExplicitAny: widget admin client cast at the boundary — pre-existing
					(admin as unknown as any)
						.from("website_widget_visitors")
						.insert({
							workspace_id: input.workspaceId,
							channel_id: input.channelId,
							provider: "website_widget",
							external_visitor_id: externalVisitorId,
							anonymous_id: anonymousId,
							identity_state: "anonymous",
							display_name: input.displayName ?? null,
							email: input.email ?? null,
							metadata: input.metadata ?? {},
							attributes: input.metadata ?? {},
							last_seen_at: now,
						})
						.select("*")
						.single()
				).data as WebsiteWidgetVisitorRow | null,
				null,
				"create website widget visitor",
			);

	const { contactId, conversationId } =
		await ensureWidgetContactAndConversation(admin, {
			workspaceId: input.workspaceId,
			channelId: input.channelId,
			visitor: visitorRow,
			now,
		});

	const sessionToken = createSessionToken();
	// biome-ignore lint/suspicious/noExplicitAny: test/widget dynamic shape — pre-existing, typed at boundary
	const sessionResult = await (admin as unknown as any)
		.from("website_widget_sessions")
		.insert({
			workspace_id: input.workspaceId,
			channel_id: input.channelId,
			provider: "website_widget",
			visitor_id: visitorRow.id,
			conversation_id: conversationId,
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
		contactId,
		conversationId,
		channelId: input.channelId,
		startedAt: session.started_at,
		identityState: visitorRow.identity_state ?? "anonymous",
		verifiedExternalId: visitorRow.verified_external_id ?? undefined,
	};
};

const ensureWidgetContactAndConversation = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly channelId: string;
		readonly visitor: WebsiteWidgetVisitorRow;
		readonly now: string;
	},
): Promise<{ readonly contactId: string; readonly conversationId: string }> => {
	const visitor = input.visitor;
	const verifiedName = getString(visitor.verified_name);
	const verifiedEmail = getString(visitor.verified_email);
	const verifiedLocale = getString(visitor.verified_locale) ?? "en-US";
	const contactPhone = buildWidgetContactPhone(input.channelId, visitor.id);
	const customFields = normalizeMetadata(visitor.verified_custom_fields);
	// biome-ignore lint/suspicious/noExplicitAny: custom_fields may lag generated Supabase types.
	const contactResult = await (admin as unknown as any)
		.from("contacts")
		.upsert(
			{
				workspace_id: input.workspaceId,
				external_reference_id: `website_widget:${visitor.id}`,
				phone_e164: contactPhone,
				name: verifiedName ?? visitor.display_name ?? "Website visitor",
				email: verifiedEmail ?? visitor.email ?? null,
				locale: verifiedLocale,
				subscriber_status: "subscribed",
				metadata: {
					source: "website_widget",
					websiteWidgetVisitorId: visitor.id,
					websiteWidgetChannelId: input.channelId,
					verifiedExternalId: visitor.verified_external_id ?? undefined,
					verifiedPhoneE164: visitor.verified_phone_e164 ?? undefined,
					avatarUrl: visitor.verified_avatar_url ?? undefined,
				},
				custom_fields: customFields,
				updated_at: input.now,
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

	if (visitor.contact_id !== contact.id) {
		// biome-ignore lint/suspicious/noExplicitAny: test/widget dynamic shape — pre-existing, typed at boundary
		await (admin as unknown as any)
			.from("website_widget_visitors")
			.update({ contact_id: contact.id })
			.eq("workspace_id", input.workspaceId)
			.eq("id", visitor.id);
	}

	await proposeWidgetContactMergeSuggestions(admin, {
		workspaceId: input.workspaceId,
		sourceContactId: contact.id,
		verifiedEmail,
		verifiedPhone: getString(visitor.verified_phone_e164),
		verifiedExternalId: getString(visitor.verified_external_id),
	});

	const existingConversation = await admin
		.from("conversations")
		.select("id")
		.eq("workspace_id", input.workspaceId)
		.eq("channel_id", input.channelId)
		.eq("contact_id", contact.id)
		.neq("status", "resolved")
		.order("last_message_at", { ascending: false })
		.limit(1)
		.maybeSingle();
	if (existingConversation.error) {
		throw new Error(
			`load widget conversation for visitor: ${existingConversation.error.message}`,
		);
	}
	if (existingConversation.data?.id) {
		return {
			contactId: contact.id,
			conversationId: existingConversation.data.id,
		};
	}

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
			last_message_at: input.now,
			metadata: {
				source: "website_widget",
				websiteWidgetVisitorId: visitor.id,
				verifiedExternalId: visitor.verified_external_id ?? undefined,
			},
		})
		.select("id")
		.single();
	const conversation = expectData(
		conversationResult.data,
		conversationResult.error,
		"create widget conversation",
	);
	return { contactId: contact.id, conversationId: conversation.id };
};

const proposeWidgetContactMergeSuggestions = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly sourceContactId: string;
		readonly verifiedEmail: string | null;
		readonly verifiedPhone: string | null;
		readonly verifiedExternalId: string | null;
	},
) => {
	const candidates: Array<{
		readonly targetContactId: string;
		readonly reason:
			| "email"
			| "phone"
			| "external_reference_id"
			| "widget_verified_external_id";
		readonly evidence: Record<string, unknown>;
	}> = [];
	if (input.verifiedEmail) {
		const result = await admin
			.from("contacts")
			.select("id, email")
			.eq("workspace_id", input.workspaceId)
			.ilike("email", input.verifiedEmail)
			.limit(5);
		if (result.error)
			throw new Error(`find contacts by email: ${result.error.message}`);
		for (const row of result.data ?? []) {
			if (row.id !== input.sourceContactId) {
				candidates.push({
					targetContactId: row.id,
					reason: "email",
					evidence: { email: input.verifiedEmail },
				});
			}
		}
	}
	if (input.verifiedPhone) {
		const result = await admin
			.from("contacts")
			.select("id, phone_e164")
			.eq("workspace_id", input.workspaceId)
			.eq("phone_e164", input.verifiedPhone)
			.limit(5);
		if (result.error)
			throw new Error(`find contacts by phone: ${result.error.message}`);
		for (const row of result.data ?? []) {
			if (row.id !== input.sourceContactId) {
				candidates.push({
					targetContactId: row.id,
					reason: "phone",
					evidence: { phone: input.verifiedPhone },
				});
			}
		}
	}
	if (input.verifiedExternalId) {
		const result = await admin
			.from("contacts")
			.select("id, external_reference_id")
			.eq("workspace_id", input.workspaceId)
			.eq("external_reference_id", input.verifiedExternalId)
			.limit(5);
		if (result.error) {
			throw new Error(
				`find contacts by external reference: ${result.error.message}`,
			);
		}
		for (const row of result.data ?? []) {
			if (row.id !== input.sourceContactId) {
				candidates.push({
					targetContactId: row.id,
					reason: "external_reference_id",
					evidence: { externalReferenceId: input.verifiedExternalId },
				});
			}
		}
	}
	const seen = new Set<string>();
	for (const candidate of candidates) {
		const key = `${candidate.targetContactId}:${candidate.reason}`;
		if (seen.has(key)) continue;
		seen.add(key);
		// biome-ignore lint/suspicious/noExplicitAny: test/widget dynamic shape — pre-existing, typed at boundary
		const existing = await (admin as unknown as any)
			.from("contact_merge_suggestions")
			.select("id")
			.eq("workspace_id", input.workspaceId)
			.eq("source_contact_id", input.sourceContactId)
			.eq("target_contact_id", candidate.targetContactId)
			.eq("reason", candidate.reason)
			.eq("status", "pending")
			.maybeSingle();
		if (existing.error) {
			throw new Error(
				`load contact merge suggestion: ${existing.error.message}`,
			);
		}
		if (existing.data) continue;
		// biome-ignore lint/suspicious/noExplicitAny: test/widget dynamic shape — pre-existing, typed at boundary
		await (admin as unknown as any).from("contact_merge_suggestions").insert({
			workspace_id: input.workspaceId,
			source_contact_id: input.sourceContactId,
			target_contact_id: candidate.targetContactId,
			source: "website_widget_identity",
			reason: candidate.reason,
			confidence: 0.9,
			evidence: candidate.evidence,
			status: "pending",
		});
	}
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
	// biome-ignore lint/suspicious/noExplicitAny: test/widget dynamic shape — pre-existing, typed at boundary
	const result = await (admin as unknown as any)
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

	// Both reads depend only on the session row, so they run together. The
	// results are checked in the old order: a conversation error or a missing
	// conversation wins over anything the visitor read returned.
	const [conversationResult, visitorResult] = await Promise.all([
		admin
			.from("conversations")
			.select("contact_id")
			.eq("workspace_id", input.workspaceId)
			.eq("channel_id", input.channelId)
			.eq("id", session.conversation_id)
			.maybeSingle(),
		// biome-ignore lint/suspicious/noExplicitAny: test/widget dynamic shape — pre-existing, typed at boundary
		(admin as unknown as any)
			.from("website_widget_visitors")
			.select("identity_state, verified_external_id")
			.eq("workspace_id", input.workspaceId)
			.eq("channel_id", input.channelId)
			.eq("id", session.visitor_id)
			.maybeSingle(),
	]);
	if (conversationResult.error) {
		throw new Error(
			`load website widget conversation: ${conversationResult.error.message}`,
		);
	}
	if (!conversationResult.data) return null;

	if (visitorResult.error) {
		throw new Error(
			`load website widget visitor for session: ${visitorResult.error.message}`,
		);
	}
	const visitor = visitorResult.data as WebsiteWidgetVisitorRow | null;

	return {
		...session,
		contact_id: conversationResult.data.contact_id,
		identity_state: visitor?.identity_state ?? "anonymous",
		verified_external_id: visitor?.verified_external_id ?? null,
	};
};

/**
 * The session for a message list or append. A caller that already read it
 * in this request (the messages route's identity-required check) passes it
 * as `session`, so it is not read a second time. It is used only when it is
 * the row the token read returns for this input: same workspace, channel and
 * session id, the hash of this request's token, and not closed. Otherwise
 * the session is read again, so the checks are the same either way.
 */
const resolveWebsiteWidgetSession = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly channelId: string;
		readonly sessionId: string;
		readonly sessionToken: string;
		readonly session?: WebsiteWidgetSessionContext | null;
	},
): Promise<WebsiteWidgetSessionContext | null> => {
	const known = input.session;
	if (
		known &&
		known.workspace_id === input.workspaceId &&
		known.channel_id === input.channelId &&
		known.id === input.sessionId &&
		known.closed_at == null &&
		known.session_token_hash ===
			hashWebsiteWidgetSessionToken(input.sessionToken)
	) {
		return known;
	}
	return readWebsiteWidgetSessionByTokenInSupabase(admin, input);
};

const sessionEnvelopeFromContext = (
	session: WebsiteWidgetSessionContext,
	sessionToken: string,
): WebsiteWidgetSessionEnvelope => ({
	sessionId: session.id,
	sessionToken,
	visitorId: session.visitor_id,
	contactId: session.contact_id,
	conversationId: session.conversation_id ?? "",
	channelId: session.channel_id,
	startedAt: session.started_at,
});

export const updateWebsiteWidgetVisitorIdentityInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly channelId: string;
		readonly sessionId: string;
		readonly sessionToken: string;
		readonly action: "setVisitor" | "setAttributes" | "login" | "logout";
		readonly anonymousId?: string;
		readonly displayName?: string;
		readonly email?: string;
		readonly attributes?: Record<string, unknown>;
		readonly verifiedIdentity?: WebsiteWidgetVerifiedIdentity;
	},
): Promise<WebsiteWidgetIdentityResult | null> => {
	const session = await readWebsiteWidgetSessionByTokenInSupabase(admin, input);
	if (!session?.conversation_id) return null;
	const now = nowIso();

	if (input.action === "logout") {
		// biome-ignore lint/suspicious/noExplicitAny: test/widget dynamic shape — pre-existing, typed at boundary
		await (admin as unknown as any)
			.from("website_widget_sessions")
			.update({ closed_at: now, last_seen_at: now })
			.eq("workspace_id", input.workspaceId)
			.eq("id", session.id);
		const anonymousSession = await createWebsiteWidgetSessionInSupabase(admin, {
			workspaceId: input.workspaceId,
			channelId: input.channelId,
			anonymousId: input.anonymousId,
			metadata: input.attributes,
		});
		const messages = await listWebsiteWidgetMessagesInSupabase(admin, {
			workspaceId: input.workspaceId,
			channelId: input.channelId,
			sessionId: anonymousSession.sessionId,
			sessionToken: anonymousSession.sessionToken,
		});
		return { session: anonymousSession, messages: messages ?? [] };
	}

	// biome-ignore lint/suspicious/noExplicitAny: test/widget dynamic shape — pre-existing, typed at boundary
	const visitorResult = await (admin as unknown as any)
		.from("website_widget_visitors")
		.select("*")
		.eq("workspace_id", input.workspaceId)
		.eq("channel_id", input.channelId)
		.eq("id", session.visitor_id)
		.maybeSingle();
	if (visitorResult.error) {
		throw new Error(
			`load website widget visitor identity: ${visitorResult.error.message}`,
		);
	}
	const currentVisitor = visitorResult.data as WebsiteWidgetVisitorRow | null;
	if (!currentVisitor) return null;

	let visitor = currentVisitor;
	if (input.action === "login" && input.verifiedIdentity) {
		// biome-ignore lint/suspicious/noExplicitAny: test/widget dynamic shape — pre-existing, typed at boundary
		const existingVerified = await (admin as unknown as any)
			.from("website_widget_visitors")
			.select("*")
			.eq("workspace_id", input.workspaceId)
			.eq("channel_id", input.channelId)
			.eq("verified_external_id", input.verifiedIdentity.externalId)
			.maybeSingle();
		if (existingVerified.error) {
			throw new Error(
				`load verified widget visitor: ${existingVerified.error.message}`,
			);
		}
		const targetVisitor =
			(existingVerified.data as WebsiteWidgetVisitorRow | null) ??
			currentVisitor;
		const mergedAttributes = {
			...normalizeMetadata(targetVisitor.attributes),
			...normalizeMetadata(input.attributes),
		};
		const anonymousAlreadyOwned =
			input.anonymousId &&
			targetVisitor.id !== currentVisitor.id &&
			currentVisitor.anonymous_id === input.anonymousId;
		// biome-ignore lint/suspicious/noExplicitAny: test/widget dynamic shape — pre-existing, typed at boundary
		const update = await (admin as unknown as any)
			.from("website_widget_visitors")
			.update({
				anonymous_id: anonymousAlreadyOwned
					? (targetVisitor.anonymous_id ?? null)
					: (input.anonymousId ?? targetVisitor.anonymous_id ?? null),
				external_visitor_id:
					targetVisitor.external_visitor_id ??
					(anonymousAlreadyOwned ? null : input.anonymousId) ??
					null,
				verified_external_id: input.verifiedIdentity.externalId,
				identity_state: "verified",
				identity_verified_at: targetVisitor.identity_verified_at ?? now,
				identity_last_seen_at: now,
				verified_email:
					input.verifiedIdentity.email ?? targetVisitor.verified_email ?? null,
				verified_phone_e164:
					input.verifiedIdentity.phone ??
					targetVisitor.verified_phone_e164 ??
					null,
				verified_name:
					input.verifiedIdentity.name ?? targetVisitor.verified_name ?? null,
				verified_locale:
					input.verifiedIdentity.locale ??
					targetVisitor.verified_locale ??
					null,
				verified_avatar_url:
					input.verifiedIdentity.avatarUrl ??
					targetVisitor.verified_avatar_url ??
					null,
				verified_custom_fields: {
					...normalizeMetadata(targetVisitor.verified_custom_fields),
					...(input.verifiedIdentity.customFields ?? {}),
				},
				attributes: mergedAttributes,
				metadata: {
					...normalizeMetadata(targetVisitor.metadata),
					...mergedAttributes,
				},
				display_name:
					input.verifiedIdentity.name ?? targetVisitor.display_name ?? null,
				email: input.verifiedIdentity.email ?? targetVisitor.email ?? null,
				last_seen_at: now,
			})
			.eq("workspace_id", input.workspaceId)
			.eq("id", targetVisitor.id)
			.select("*")
			.single();
		visitor = expectData(
			update.data as WebsiteWidgetVisitorRow | null,
			update.error,
			"update verified website widget visitor",
		);
	} else {
		const patch: Record<string, unknown> = {
			anonymous_id: input.anonymousId ?? currentVisitor.anonymous_id ?? null,
			attributes: {
				...normalizeMetadata(currentVisitor.attributes),
				...normalizeMetadata(input.attributes),
			},
			metadata: {
				...normalizeMetadata(currentVisitor.metadata),
				...normalizeMetadata(input.attributes),
			},
			last_seen_at: now,
		};
		if (currentVisitor.identity_state !== "verified") {
			patch.display_name =
				input.displayName ?? currentVisitor.display_name ?? null;
			patch.email = input.email ?? currentVisitor.email ?? null;
			patch.identity_state =
				input.action === "setVisitor"
					? "claimed"
					: (currentVisitor.identity_state ?? "anonymous");
		}
		// biome-ignore lint/suspicious/noExplicitAny: test/widget dynamic shape — pre-existing, typed at boundary
		const update = await (admin as unknown as any)
			.from("website_widget_visitors")
			.update(patch)
			.eq("workspace_id", input.workspaceId)
			.eq("id", currentVisitor.id)
			.select("*")
			.single();
		visitor = expectData(
			update.data as WebsiteWidgetVisitorRow | null,
			update.error,
			"update website widget visitor attributes",
		);
	}

	const ensured = await ensureWidgetContactAndConversation(admin, {
		workspaceId: input.workspaceId,
		channelId: input.channelId,
		visitor,
		now,
	});
	// biome-ignore lint/suspicious/noExplicitAny: test/widget dynamic shape — pre-existing, typed at boundary
	await (admin as unknown as any)
		.from("website_widget_sessions")
		.update({
			visitor_id: visitor.id,
			conversation_id: ensured.conversationId,
			last_seen_at: now,
		})
		.eq("workspace_id", input.workspaceId)
		.eq("id", session.id);
	const refreshedSession = {
		...session,
		visitor_id: visitor.id,
		contact_id: ensured.contactId,
		conversation_id: ensured.conversationId,
	};
	const messages = await listWebsiteWidgetMessagesInSupabase(admin, {
		workspaceId: input.workspaceId,
		channelId: input.channelId,
		sessionId: refreshedSession.id,
		sessionToken: input.sessionToken,
	});
	return {
		session: {
			...sessionEnvelopeFromContext(refreshedSession, input.sessionToken),
			identityState: visitor.identity_state ?? "anonymous",
			verifiedExternalId: visitor.verified_external_id ?? undefined,
		},
		messages: messages ?? [],
	};
};

/**
 * Scoped inbound-message broadcast payload for widget messages. Mirrors the
 * shape produced by buildScopedInboundMessagePayload in webhook.ts (the shape
 * the inbox client applies without refetching). Widget messages are always
 * plain text — media/reaction/interactive fields are null.
 */
const buildWidgetInboundBroadcastPayload = (
	webhookEventId: string,
	message: MessageRow,
) => ({
	webhookEventId,
	conversationId: message.conversation_id,
	messageId: message.id,
	id: message.id,
	providerMessageId: message.provider_message_id ?? "",
	direction: "inbound" as const,
	body: message.body,
	createdAt: message.created_at,
	authorLabel: message.author_label,
	status: message.status,
	messageType: null,
	unsupported: null,
	mediaType: null,
	mediaUrl: null,
	mediaMimeType: null,
	mediaCaption: null,
	mediaFilename: null,
	mediaSizeBytes: null,
	reactionTargetProviderMessageId: null,
	reactionEmoji: null,
	quotedProviderMessageId: null,
	replyKind: null,
	interactiveReplyId: null,
	interactiveReplyTitle: null,
	interactiveReplyDescription: null,
});

type WebsiteWidgetAiMode = "off" | "draft" | "auto_send";

const readWidgetAiMode = (settings: unknown): WebsiteWidgetAiMode => {
	const record = normalizeMetadata(settings);
	const aiMode = record.aiMode;
	return aiMode === "draft" || aiMode === "auto_send" ? aiMode : "off";
};

const WIDGET_PROACTIVE_DRAFT_PRIORITY = 55;
const WIDGET_PROACTIVE_DRAFT_MAX_ATTEMPTS = 3;
// Minimum scheduling debounce for widget-triggered connector runs — see the
// cost-amplification guard comment in maybeQueueWidgetProactiveDraft.
const WIDGET_PROACTIVE_DRAFT_MIN_DELAY_SECONDS = 5;

/**
 * Queue a GB-Agent proactive draft for a new inbound widget message.
 *
 * Gating (widget-specific, intentionally NOT queueProactiveDraftInSupabase):
 *   1. The widget channel's own settings.aiMode must be 'draft' or
 *      'auto_send' ('off'/absent skips).
 *   2. The workspace GB-Agent master switch must be enabled.
 * The WhatsApp-workspace proactiveDraftEnabled flag and label filters must
 * NOT gate widget traffic, so the outbox job is inserted inline here with
 * replace-pending semantics (cancel stale pending jobs for the conversation,
 * then enqueue for the latest message).
 */
const maybeQueueWidgetProactiveDraft = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly channelId: string;
		readonly conversationId: string;
		readonly messageId: string;
	},
): Promise<void> => {
	// biome-ignore lint/suspicious/noExplicitAny: website_widget_channels is intentionally introduced before generated types refresh.
	const widgetChannelResult = await (admin as any)
		.from("website_widget_channels")
		.select("settings")
		.eq("workspace_id", input.workspaceId)
		.eq("channel_id", input.channelId)
		.maybeSingle();
	if (widgetChannelResult.error) {
		throw new Error(
			`load website widget channel settings: ${widgetChannelResult.error.message}`,
		);
	}
	const aiMode = readWidgetAiMode(widgetChannelResult.data?.settings);
	if (aiMode !== "draft" && aiMode !== "auto_send") return;

	const gbAgentSettings = await getGbAgentWorkspaceSettingsFromSupabase(
		admin,
		input.workspaceId,
	);
	if (!gbAgentSettings.enabled) return;

	// Replace-pending semantics (same as the WhatsApp webhook path): cancel
	// stale pending jobs for this conversation, then enqueue for the latest
	// inbound message.
	await cancelPendingProactiveDraftsInSupabase(admin, {
		workspaceId: input.workspaceId,
		conversationId: input.conversationId,
	});

	// Cost-amplification guard: public visitors are unauthenticated, so the
	// widget enqueue enforces a MINIMUM debounce delay even when the workspace
	// configures proactiveDraftDelaySeconds=0. Without it, every visitor
	// message that beats the worker's claim produces its own paid connector
	// (LLM) run; with it, rapid-fire messages keep cancelling the pending job
	// and only the last message in a burst reaches the connector. The
	// workspace rate limit (120 req/min via secureApiWithWorkspaceLimit)
	// bounds the message rate itself; this bounds connector spend.
	const delaySeconds = Math.max(
		WIDGET_PROACTIVE_DRAFT_MIN_DELAY_SECONDS,
		gbAgentSettings.proactiveDraftDelaySeconds,
	);
	const scheduledAt = new Date(Date.now() + delaySeconds * 1000).toISOString();
	const dedupeKey = `gb-agent-proactive:${input.conversationId}:${input.messageId}`;

	const doorbell = isOutboxDoorbellEnabled();
	// biome-ignore lint/suspicious/noExplicitAny: outbox_jobs generated types lag migration
	const insertResult = await (admin as any)
		.from("outbox_jobs")
		.upsert(
			{
				workspace_id: input.workspaceId,
				job_type: PROACTIVE_DRAFT_JOB_TYPE,
				status: "pending",
				priority: WIDGET_PROACTIVE_DRAFT_PRIORITY,
				scheduled_at: scheduledAt,
				attempt_count: 0,
				max_attempts: WIDGET_PROACTIVE_DRAFT_MAX_ATTEMPTS,
				dedupe_key: dedupeKey,
				payload: {
					conversationId: input.conversationId,
					inboundMessageId: input.messageId,
					triggerReason: "website_widget",
				},
			},
			{ onConflict: "workspace_id,dedupe_key", ignoreDuplicates: true },
		)
		// BORD-1091: the doorbell needs the row; flag-off request unchanged.
		.select(doorbell ? OUTBOX_DOORBELL_JOB_COLUMNS : "id")
		.single();

	if (insertResult.error) {
		// ignoreDuplicates means no data on conflict — treat as "already queued"
		if (
			insertResult.error.message?.includes("duplicate") ||
			insertResult.error.message?.includes("No rows") ||
			insertResult.error.message?.includes("multiple")
		) {
			return;
		}
		throw new Error(
			`queue widget proactive draft failed: ${insertResult.error.message}`,
		);
	}
	if (doorbell) await ringOutboxDoorbellsForRows(insertResult.data);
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
		/** Already resolved in this request; see resolveWebsiteWidgetSession. */
		readonly session?: WebsiteWidgetSessionContext | null;
	},
): Promise<WebsiteWidgetInboundMessage | null> => {
	const session = await resolveWebsiteWidgetSession(admin, input);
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
		// biome-ignore lint/suspicious/noExplicitAny: test/widget dynamic shape — pre-existing, typed at boundary
		(admin as unknown as any)
			.from("website_widget_sessions")
			.update({ last_seen_at: now })
			.eq("workspace_id", input.workspaceId)
			.eq("id", session.id),
	]);

	// Realtime broadcast so operators watching /inbox see widget messages
	// instantly. There is no real webhook event for widget traffic — use a
	// synthetic `website_widget:{messageId}` event id. Fire-and-forget: a
	// broadcast failure must never fail the visitor's API response.
	const webhookEventId = `website_widget:${message.id}`;
	try {
		void broadcastEvent(
			input.workspaceId,
			MESSAGE_RECEIVED,
			buildWidgetInboundBroadcastPayload(webhookEventId, message),
		);
		void broadcastEvent(input.workspaceId, CONVERSATION_UPDATED, {
			webhookEventId,
		});
	} catch (error) {
		console.warn(
			"[website-widget] realtime broadcast failed (non-critical):",
			error,
		);
	}

	// GB-Agent proactive-draft enqueue (per-widget aiMode). Non-critical: any
	// failure here is logged and swallowed — it must never fail the message.
	try {
		await maybeQueueWidgetProactiveDraft(admin, {
			workspaceId: input.workspaceId,
			channelId: input.channelId,
			conversationId: session.conversation_id,
			messageId: message.id,
		});
	} catch (error) {
		console.warn(
			"[website-widget] proactive draft enqueue failed (non-critical):",
			error,
		);
	}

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
		/** Already resolved in this request; see resolveWebsiteWidgetSession. */
		readonly session?: WebsiteWidgetSessionContext | null;
	},
): Promise<WebsiteWidgetTranscriptMessage[] | null> => {
	const session = await resolveWebsiteWidgetSession(admin, input);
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
