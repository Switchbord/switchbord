import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { auth } from "@repo/auth/server";
import { getSettingsOverview } from "@repo/database";
import {
	CONNECTOR_DRAFT_RUN_REQUEST_V1_VERSION,
	type ConnectorDraftRunRequestV1,
	type Conversation,
	type CustomerTravelContext,
	connectorDraftRunRequestV1Schema,
	GB_AGENT_CONNECTOR_ID,
	type Message,
} from "@repo/domain";
import { getFlowResponseEntries } from "@/lib/inbox-flow-response";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

// ─────────────────────────────────────────────────────────────────────────────
// Shared GB-Agent connector request helpers.
//
// Factored out of the non-stream connector-draft-run route so the streaming
// "draft with me" proxy route can reuse the EXACT same SSRF / endpoint
// hardening and the EXACT same redacted payload builder without copy-pasting
// ~300 lines. Both routes import from here.
//
// The only generalization vs. the original inlined code: parseTrustedEndpointUrl
// accepts an expected pathname so the stream route can validate
// `/api/agent/draft-stream` while the non-stream route keeps
// `/api/agent/draft-run`.
// ─────────────────────────────────────────────────────────────────────────────

// GB_AGENT_CONNECTOR_ID is canonical in @repo/domain (BORD-854); re-exported
// here because several app routes import it from this module.
export { GB_AGENT_CONNECTOR_ID };
// NB: this is the app-layer action id ("draft.run") — intentionally distinct
// from the worker job-payload action id GB_AGENT_DRAFT_RUN_ACTION_ID ("draft_run").
export const CONNECTOR_DRAFT_RUN_ACTION_ID = "draft.run" as const;
export const DRAFT_RUN_ENDPOINT_PATH = "/api/agent/draft-run" as const;
export const DRAFT_STREAM_ENDPOINT_PATH = "/api/agent/draft-stream" as const;

export const MAX_IDENTIFIER_LENGTH = 200;
export const MAX_MESSAGE_BODY_LENGTH = 4096;
export const MAX_OPERATOR_INSTRUCTIONS_LENGTH = 2000;
export const MAX_CONTEXT_MESSAGES = 30;
export const MAX_ACTIVE_INQUIRY_MESSAGES = 200;
export const MAX_ACTIVE_INQUIRY_TRANSCRIPT_LENGTH = 60_000;
export const MAX_ACTIVE_INQUIRY_SOURCE_CARDS = 20;

// The Flow-inquiry anchor (below) may only TRIM context that is clearly older
// than the live engagement. It must never starve the agent: WhatsApp customers
// fragment a single inquiry across many short messages (destination, dates,
// party size, board type on separate lines), so collapsing to just the prompt
// before a Flow response made drafts read as if they had seen only one message.
// We therefore guarantee at least this many recent visible messages reach the
// connector regardless of any Flow boundary.
export const MIN_VISIBLE_CONTEXT_MESSAGES = 12;

export type GbAgentDraftMode = "draft_reply" | "draft_with_me";

type OverviewIntegration = {
	readonly id?: unknown;
	readonly status?: unknown;
	readonly enabled?: unknown;
	readonly endpointUrl?: unknown;
};

type SettingsOverviewWithDeveloper = {
	readonly developer?: {
		readonly integrations?: readonly OverviewIntegration[];
	};
};

export type ConnectorDraftRunPayload = {
	enabled: true;
	connectorId: typeof GB_AGENT_CONNECTOR_ID;
	connectorRunId: string;
	actionId: typeof CONNECTOR_DRAFT_RUN_ACTION_ID;
	endpointUrl: string;
	expectedEndpointHost: string;
	conversationId: string;
	inboundMessageId: string;
	channelId?: string;
	locale?: string;
	contact?: {
		id: string;
		displayName?: string;
		phoneE164Redacted?: string;
		email?: string;
		emailSource?: string;
		emailOptOut?: boolean;
		locale?: string;
	};
	messages: Array<{
		id: string;
		direction: "inbound" | "outbound" | "internal";
		body: string;
		createdAt: string;
		templateName?: string;
		mediaSummary?: string;
	}>;
	context: {
		campaignId?: string;
		campaignRecipientId?: string;
		campaignSummary?: {
			source?: "ad" | "campaign" | "ctwa" | "unknown";
			campaignName?: string;
			adName?: string;
			headline?: string;
			body?: string;
			sourceUrl?: string;
		};
		activeInquiry?: {
			version: "switchbord_active_inquiry_v1";
			conversationTimezone?: string;
			latestInboundMessageId?: string;
			startedAtMessageId?: string;
			transcriptText?: string;
			messages?: Array<{
				id: string;
				direction: "inbound" | "outbound" | "internal";
				body: string;
				createdAt: string;
				templateName?: string;
				mediaSummary?: string;
				senderLabel?: string;
				displayTime?: string;
				flowResponseText?: string;
			}>;
			sourceCards?: Array<{
				type?:
					| "meta_ad"
					| "meta_post"
					| "organic_post"
					| "campaign"
					| "ctwa"
					| "unknown";
				headline?: string;
				body?: string;
				sourceUrl?: string;
				sourceId?: string;
				sourceTypeRaw?: string;
				campaignName?: string;
				adName?: string;
				adsetName?: string;
				creativeName?: string;
				utmCampaign?: string;
				utmContent?: string;
				enrichmentError?: string;
				firstSeenAt?: string;
				lastEnrichedAt?: string;
			}>;
		};
		allowedActions: ["draft_reply"];
		operatorInstructions?: string;
		customerTravelContext?: {
			version: "gb_travel_context_v1";
			promptSummary?: string;
			operatorHighlights?: string[];
			party?: {
				typicalPaxCount?: number;
				adultsCount?: number;
				childrenCount?: number;
				childrenAges?: number[];
			};
			preferences?: {
				flowDestinations?: string[];
				flowNotes?: string;
				confirmedDestinations?: string[];
				quotedDestinations?: string[];
				historicalDestinations?: string[];
				preferredMonths?: number[];
				seasonality?: string[];
			};
			history?: {
				lastConfirmedTrip?: {
					destination?: string;
					departureDate?: string;
					returnDate?: string;
					paxCount?: number;
					pricePerPax?: number;
					services?: string[];
				};
				recentQuotes?: Array<{
					destination?: string;
					departureDate?: string;
					returnDate?: string;
					paxCount?: number;
					pricePerPax?: number;
					services?: string[];
					statusName?: string;
				}>;
			};
			commercial?: {
				avgConfirmedPerPax?: number;
				lastPerPax?: number;
				budgetSignals?: string[];
			};
		};
	};
	mode: GbAgentDraftMode;
};

export const isRecord = (value: unknown): value is Record<string, unknown> =>
	Boolean(value && typeof value === "object" && !Array.isArray(value));

export const optionalTrimmedString = (value: unknown, maxLength = 200) => {
	if (typeof value !== "string") return undefined;
	const normalized = value.trim();
	if (!normalized) return undefined;
	return normalized.slice(0, maxLength);
};

const EMAIL_CONTEXT_RE = /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i;
const EMAIL_TOKEN_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

const optionalContactEmail = (value: unknown) => {
	const candidate = optionalTrimmedString(value, 320);
	return candidate && EMAIL_CONTEXT_RE.test(candidate) ? candidate : undefined;
};

const extractEmailTokens = (value: string) =>
	Array.from(value.matchAll(EMAIL_TOKEN_RE), (match) =>
		match[0].replace(/[.,;:!?]+$/g, ""),
	).flatMap((candidate) => {
		const email = optionalContactEmail(candidate);
		return email ? [email] : [];
	});

export const validateIdentifier = (value: string, label: string) => {
	const normalized = value.trim();
	if (!normalized || normalized.length > MAX_IDENTIFIER_LENGTH) {
		throw new Error(`invalid_${label}`);
	}
	return normalized;
};

export const parseJsonBody = async (request: Request) => {
	try {
		return await request.json();
	} catch {
		throw new Error("invalid_json");
	}
};

export const resolveInboxAccess = async (request: Request) => {
	const authState = await auth();
	if (!authState.userId) {
		throw new Error("unauthenticated");
	}

	const access = await resolveOperatorWorkspaceAccessForRequest({
		userId: authState.userId,
		email: authState.user?.email,
		emailConfirmed: Boolean(authState.user?.email_confirmed_at),
		request,
		userMetadata: authState.user?.user_metadata as
			| Record<string, unknown>
			| undefined,
	});

	if (access.status !== "active" || !access.workspace) {
		throw new Error("forbidden");
	}

	return { userId: authState.userId, workspaceId: access.workspace.id };
};

// ── SSRF / endpoint hardening ──────────────────────────────────────────────

const normalizeIpHost = (host: string) =>
	host.toLowerCase().replace(/^\[/, "").replace(/\]$/, "").replace(/\.$/, "");

const parseIpv4Parts = (address: string) => {
	const parts = address.split(".");
	if (parts.length !== 4) return null;
	const numbers = parts.map((part) => Number.parseInt(part, 10));
	return numbers.every(
		(part) => Number.isInteger(part) && part >= 0 && part <= 255,
	)
		? numbers
		: null;
};

const isReservedIpv4Parts = (parts: readonly number[]) => {
	const [a = 0, b = 0] = parts;
	return (
		a === 0 ||
		a === 10 ||
		a === 127 ||
		(a === 100 && b >= 64 && b <= 127) ||
		(a === 169 && b === 254) ||
		(a === 172 && b >= 16 && b <= 31) ||
		(a === 192 && b === 0) ||
		(a === 192 && b === 168) ||
		(a === 198 && (b === 18 || b === 19 || b === 51)) ||
		(a === 203 && b === 0) ||
		a >= 224
	);
};

const ipv4PartsToHexGroups = (parts: readonly number[]) => [
	((parts[0] ?? 0) << 8) | (parts[1] ?? 0),
	((parts[2] ?? 0) << 8) | (parts[3] ?? 0),
];

const parseIpv6ToBigInt = (address: string): bigint | null => {
	let normalizedAddress = normalizeIpHost(address);
	const embeddedIpv4Match = normalizedAddress.match(
		/(?:^|:)(\d{1,3}(?:\.\d{1,3}){3})$/,
	);
	if (embeddedIpv4Match?.[1]) {
		const ipv4Parts = parseIpv4Parts(embeddedIpv4Match[1]);
		if (!ipv4Parts) return null;
		const [high, low] = ipv4PartsToHexGroups(ipv4Parts);
		normalizedAddress = normalizedAddress.replace(
			embeddedIpv4Match[1],
			`${high.toString(16)}:${low.toString(16)}`,
		);
	}

	const halves = normalizedAddress.split("::");
	if (halves.length > 2) return null;
	const left = halves[0] ? halves[0].split(":") : [];
	const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
	const missing = 8 - (left.length + right.length);
	if (missing < 0 || (halves.length === 1 && missing !== 0)) return null;
	const groups = [
		...left,
		...Array.from({ length: missing }, () => "0"),
		...right,
	];
	if (groups.length !== 8) return null;

	let result = 0n;
	for (const group of groups) {
		if (!/^[0-9a-f]{1,4}$/i.test(group)) return null;
		const value = Number.parseInt(group, 16);
		if (!Number.isInteger(value) || value < 0 || value > 0xffff) return null;
		result = (result << 16n) + BigInt(value);
	}
	return result;
};

const isIpv6InCidr = (address: bigint, base: string, prefixLength: number) => {
	const baseValue = parseIpv6ToBigInt(base);
	if (baseValue === null) return true;
	const hostBits = 128n - BigInt(prefixLength);
	const mask = ((1n << 128n) - 1n) ^ ((1n << hostBits) - 1n);
	return (address & mask) === (baseValue & mask);
};

const PUBLIC_IPV6_RANGE: readonly [string, number] = ["2000::", 3];
const RESERVED_IPV6_RANGES: ReadonlyArray<readonly [string, number]> = [
	["2001::", 23],
	["2001:db8::", 32],
	["2002::", 16],
	["3fff::", 20],
];

export const isPrivateIpAddress = (address: string) => {
	const normalizedAddress = normalizeIpHost(address);
	const family = isIP(normalizedAddress);
	if (family === 4) {
		const parts = parseIpv4Parts(normalizedAddress);
		return !parts || isReservedIpv4Parts(parts);
	}
	if (family === 6) {
		const ipv6 = parseIpv6ToBigInt(normalizedAddress);
		if (ipv6 === null) return true;
		const isPublicRange = isIpv6InCidr(
			ipv6,
			PUBLIC_IPV6_RANGE[0],
			PUBLIC_IPV6_RANGE[1],
		);
		if (!isPublicRange) return true;
		return RESERVED_IPV6_RANGES.some(([base, prefixLength]) =>
			isIpv6InCidr(ipv6, base, prefixLength),
		);
	}
	return true;
};

/**
 * Parse and validate a configured endpoint URL against an expected pathname.
 *
 * Generalized from the original draft-run-only validator: callers pass the
 * exact pathname they trust (e.g. `/api/agent/draft-run` for the non-stream
 * route, `/api/agent/draft-stream` for the streaming proxy). Everything else
 * (https-only, no creds/search/hash, no localhost/internal hosts, literal
 * private IPs) is enforced identically.
 */
export const parseTrustedEndpointUrl = (
	value: string,
	expectedPathname: string = DRAFT_RUN_ENDPOINT_PATH,
) => {
	try {
		const url = new URL(value);
		if (url.protocol !== "https:" || !url.hostname) return null;
		if (url.username || url.password || url.search || url.hash) return null;
		if (url.pathname !== expectedPathname) return null;
		const hostname = normalizeIpHost(url.hostname);
		if (
			["localhost", "local", "internal"].includes(hostname) ||
			hostname.endsWith(".localhost") ||
			hostname.endsWith(".local") ||
			hostname.endsWith(".internal")
		) {
			return null;
		}
		if (isIP(hostname) && isPrivateIpAddress(hostname)) return null;
		return url;
	} catch {
		return null;
	}
};

/**
 * Resolve the configured draft-run endpoint URL into its draft-stream sibling
 * by swapping only the pathname, then re-validate it through the same trusted
 * parser. Returns null if either the source URL or the derived stream URL is
 * unsafe. Bearer/host hardening is preserved because we never widen the host.
 */
export const deriveStreamEndpointUrl = (draftRunEndpointUrl: string) => {
	const runUrl = parseTrustedEndpointUrl(
		draftRunEndpointUrl,
		DRAFT_RUN_ENDPOINT_PATH,
	);
	if (!runUrl) return null;
	const streamUrl = new URL(runUrl.toString());
	streamUrl.pathname = DRAFT_STREAM_ENDPOINT_PATH;
	return parseTrustedEndpointUrl(
		streamUrl.toString(),
		DRAFT_STREAM_ENDPOINT_PATH,
	);
};

/**
 * Assert the endpoint host resolves only to public addresses. Returns the
 * resolved public IP address (for DNS-pinned outbound requests) when the host
 * is a name; returns the literal address when the host is already an IP.
 */
export const assertPublicEndpointHost = async (endpointUrl: URL) => {
	const hostname = normalizeIpHost(endpointUrl.hostname);
	if (isIP(hostname)) {
		if (isPrivateIpAddress(hostname)) throw new Error("unsafe_endpoint");
		return hostname;
	}
	const results = await lookup(hostname, { all: true, verbatim: true });
	if (
		results.length === 0 ||
		results.some((result) => isPrivateIpAddress(result.address))
	) {
		throw new Error("unsafe_endpoint");
	}
	return results[0]?.address ?? hostname;
};

export const getConfiguredGbAgentIntegration = async (workspaceId: string) => {
	const overview = (await getSettingsOverview(
		workspaceId,
	)) as SettingsOverviewWithDeveloper;
	const integration = overview.developer?.integrations?.find(
		(candidate) => candidate.id === GB_AGENT_CONNECTOR_ID,
	);

	if (
		!integration ||
		integration.enabled !== true ||
		integration.status !== "configured" ||
		typeof integration.endpointUrl !== "string" ||
		!integration.endpointUrl.trim()
	) {
		return null;
	}

	return { endpointUrl: integration.endpointUrl.trim() };
};

// ── Redacted payload builder ───────────────────────────────────────────────

const isMaskedPhone = (value: string | undefined) =>
	value === undefined ||
	(/[*•xX]/.test(value) && value.replace(/\D/g, "").length <= 6);

const redactPhoneE164 = (value: string | undefined) => {
	if (!value) return undefined;
	if (isMaskedPhone(value)) return value;
	const digits = value.replace(/\D/g, "");
	if (digits.length < 7) return undefined;
	return `+${digits.slice(0, 2)}******${digits.slice(-3)}`.slice(0, 32);
};

const pickRedactedPhone = (contact: Conversation["contact"]) => {
	const rawContact = contact as unknown as Record<string, unknown>;
	for (const candidate of [
		rawContact.phoneE164Redacted,
		rawContact.phoneNumber,
		rawContact.phoneE164,
		rawContact.phone_e164,
		rawContact.phone,
	]) {
		const value = redactPhoneE164(optionalTrimmedString(candidate, 64));
		if (value) return value;
	}
	return undefined;
};

const hasContactEmailOptOut = (contact: Conversation["contact"]) => {
	const rawContact = contact as unknown as Record<string, unknown>;
	const subscriberStatus = optionalTrimmedString(
		contact.subscriberStatus,
		40,
	)?.toLowerCase();
	const consentState =
		optionalTrimmedString(rawContact.consentState, 40)?.toLowerCase() ??
		optionalTrimmedString(rawContact.consent_state, 40)?.toLowerCase();
	return (
		subscriberStatus === "unsubscribed" ||
		subscriberStatus === "blocked" ||
		consentState === "opted_out" ||
		rawContact.emailOptOut === true ||
		rawContact.email_opt_out === true
	);
};

const pickContactEmail = (contact: Conversation["contact"]) => {
	if (hasContactEmailOptOut(contact)) return undefined;
	return optionalContactEmail(contact.email);
};

const selectedInboundMessageHistoryEmail = (inboundMessage: Message) => {
	if (inboundMessage.direction !== "inbound") return undefined;
	const emails = extractEmailTokens(inboundMessage.body);
	return emails.length > 0 ? emails[emails.length - 1] : undefined;
};

const isPhoneLikeDisplayValue = (value: string | undefined) => {
	if (!value) return false;
	const digits = value.replace(/\D/g, "");
	return digits.length >= 7 || (/[*•xX+]/.test(value) && digits.length >= 3);
};

const buildContactContext = (
	conversation: Conversation,
	inboundMessage: Message,
) => {
	const contact = conversation.contact;
	const displayNameCandidate =
		optionalTrimmedString(contact.name, 200) ??
		optionalTrimmedString(
			(contact as unknown as Record<string, unknown>).displayName,
			200,
		);
	const displayName = isPhoneLikeDisplayValue(displayNameCandidate)
		? undefined
		: displayNameCandidate;
	const locale = optionalTrimmedString(contact.locale, 20);
	const phoneE164Redacted = pickRedactedPhone(contact);
	const emailOptOut = hasContactEmailOptOut(contact);
	const contactEmail = pickContactEmail(contact);
	const messageHistoryEmail =
		emailOptOut || contactEmail
			? undefined
			: selectedInboundMessageHistoryEmail(inboundMessage);
	const email = contactEmail ?? messageHistoryEmail;
	const emailSource = contactEmail
		? "contact_profile"
		: messageHistoryEmail
			? "message_history"
			: undefined;
	return {
		id: contact.id,
		...(displayName ? { displayName } : {}),
		...(phoneE164Redacted ? { phoneE164Redacted } : {}),
		...(email && emailSource ? { email, emailSource } : {}),
		...(emailOptOut ? { emailOptOut: true } : {}),
		...(locale ? { locale } : {}),
	};
};

const normalizeMessageCreatedAt = (message: Message) => {
	if (typeof message.createdAt === "string" && message.createdAt.trim()) {
		const timestamp = new Date(message.createdAt).getTime();
		if (Number.isFinite(timestamp)) {
			return new Date(timestamp).toISOString();
		}
	}
	return new Date().toISOString();
};

const summarizeMedia = (message: Message) => {
	if (!message.media) return undefined;
	const parts = [
		message.media.type ? `type=${message.media.type}` : undefined,
		message.media.mimeType ? `mime=${message.media.mimeType}` : undefined,
		message.media.filename ? `filename=${message.media.filename}` : undefined,
		message.media.caption ? `caption=${message.media.caption}` : undefined,
	].filter(Boolean);
	const summary = parts.join("; ").trim();
	return summary || undefined;
};

const SENSITIVE_URL_OR_TEXT_PATTERN =
	/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|\+?\d[\d\s().-]{7,}\d|\b(?:access[_-]?token|api[_-]?key|client[_-]?secret|flow[_-]?token|secret|password|passwd)\s*[=:]\s*[^\s&]+/gi;

const redactMessageText = (value: string) =>
	value.replace(SENSITIVE_URL_OR_TEXT_PATTERN, (match) =>
		/[=:]/.test(match)
			? "[redacted-token]"
			: match.includes("@")
				? "[redacted-email]"
				: "[redacted-phone]",
	);

const buildFlowResponseText = (message: Message) => {
	const entries = getFlowResponseEntries(message);
	if (entries.length === 0) return undefined;
	return [
		"Flow Response:",
		...entries.flatMap((entry) => [
			`Domanda: ${entry.label}`,
			`Risposta: ${entry.value}`,
		]),
	].join("\n");
};

const buildConnectorMessageBody = (message: Message) => {
	const baseBody = redactMessageText(message.body).trim();
	const flowText = buildFlowResponseText(message);
	const combined = flowText
		? `${baseBody && baseBody !== "Sent" ? `${baseBody}\n\n` : ""}${flowText}`
		: baseBody;
	return redactMessageText(combined).slice(0, MAX_MESSAGE_BODY_LENGTH);
};

const safeSummaryText = (value: unknown, maxLength: number) =>
	redactMessageText(optionalTrimmedString(value, maxLength) ?? "")
		.trim()
		.slice(0, maxLength) || undefined;

const safePublicUrl = (value: unknown) => {
	const candidate = optionalTrimmedString(value, 1000);
	if (!candidate || SENSITIVE_URL_OR_TEXT_PATTERN.test(candidate)) {
		SENSITIVE_URL_OR_TEXT_PATTERN.lastIndex = 0;
		return undefined;
	}
	SENSITIVE_URL_OR_TEXT_PATTERN.lastIndex = 0;
	try {
		const url = new URL(candidate);
		if (
			(url.protocol !== "https:" && url.protocol !== "http:") ||
			url.username ||
			url.password ||
			url.search ||
			url.hash
		) {
			return undefined;
		}
		return `${url.origin}${url.pathname}`;
	} catch {
		return undefined;
	}
};

type SourceSummary = {
	sourceType?: string;
	sourceId?: string;
	sourceUrl?: string;
	headline?: string;
	body?: string | null;
	welcomeMessageText?: string | null;
	firstSeenAt?: string | null;
	enrichmentError?: string | null;
	metaCampaignName?: string | null;
	metaAdName?: string | null;
	metaAdsetName?: string | null;
	creativeName?: string | null;
	utmCampaign?: string | null;
	utmContent?: string | null;
};

const connectorCampaignSource = (
	sourceType: string | undefined,
	campaign: Conversation["campaign"],
): "ad" | "campaign" | "ctwa" | "unknown" | undefined => {
	if (sourceType === "ad") return "ad";
	if (sourceType === "ctwa") return "ctwa";
	if (sourceType) return "unknown";
	return campaign ? "campaign" : undefined;
};

const sourceKindPrefix = (sourceType: string | undefined) => {
	if (!sourceType || sourceType === "ad" || sourceType === "ctwa")
		return undefined;
	if (sourceType === "post" || sourceType === "organic")
		return "Post Meta organico/post";
	return `Post Meta ${sourceType}`.slice(0, 120);
};

const sourceBodyText = (source: SourceSummary | undefined) => {
	const body = source?.body ?? source?.welcomeMessageText;
	const prefix = sourceKindPrefix(source?.sourceType);
	return [prefix, body].filter(Boolean).join("\n");
};

const referralSummaryFromMessage = (
	message: Message,
): SourceSummary | undefined => {
	const referral = isRecord(message.meta?.ctwaReferral)
		? message.meta.ctwaReferral
		: undefined;
	if (!referral) return undefined;
	return {
		sourceType: optionalTrimmedString(referral.sourceType, 80),
		sourceId: optionalTrimmedString(referral.sourceId, 200),
		sourceUrl: optionalTrimmedString(referral.sourceUrl, 1000),
		headline: optionalTrimmedString(referral.headline, 300),
		body: optionalTrimmedString(referral.body, 4000),
		welcomeMessageText: optionalTrimmedString(
			referral.welcomeMessageText,
			4000,
		),
		firstSeenAt: optionalTrimmedString(referral.firstSeenAt, 80),
	};
};

const latestReferralSummary = (
	conversation: Conversation,
	inboundMessage: Message,
) => {
	const inboundIndex = conversation.messages.findIndex(
		(message) => message.id === inboundMessage.id,
	);
	const messages =
		inboundIndex >= 0
			? conversation.messages.slice(0, inboundIndex + 1)
			: [inboundMessage];
	for (const message of [...messages].reverse()) {
		if (message.direction !== "inbound") continue;
		const summary = referralSummaryFromMessage(message);
		if (summary) return summary;
	}
	return undefined;
};

const buildCampaignSummary = (
	conversation: Conversation,
	inboundMessage: Message,
) => {
	const attribution = conversation.attribution;
	const referral = latestReferralSummary(conversation, inboundMessage);
	const campaign = conversation.campaign;
	const attributionSource: SourceSummary | undefined = attribution
		? {
				sourceType: attribution.sourceType,
				sourceId: attribution.sourceId,
				sourceUrl: attribution.sourceUrl,
				headline: attribution.headline,
				body: attribution.adBodyPreview,
				welcomeMessageText: attribution.welcomeMessageText,
				firstSeenAt: attribution.firstSeenAt,
				enrichmentError: attribution.enrichmentError,
				metaCampaignName: attribution.metaCampaignName,
				metaAdName: attribution.metaAdName,
				metaAdsetName: attribution.metaAdsetName,
				creativeName: attribution.creativeName,
				utmCampaign: attribution.utmCampaign,
				utmContent: attribution.utmContent,
			}
		: undefined;
	const source: SourceSummary | undefined =
		attributionSource || referral
			? {
					sourceType: attributionSource?.sourceType ?? referral?.sourceType,
					sourceId: attributionSource?.sourceId ?? referral?.sourceId,
					sourceUrl: attributionSource?.sourceUrl ?? referral?.sourceUrl,
					headline: attributionSource?.headline ?? referral?.headline,
					body: attributionSource?.body ?? referral?.body,
					welcomeMessageText:
						attributionSource?.welcomeMessageText ??
						referral?.welcomeMessageText,
					firstSeenAt: attributionSource?.firstSeenAt ?? referral?.firstSeenAt,
					enrichmentError:
						attributionSource?.enrichmentError ?? referral?.enrichmentError,
					metaCampaignName: attributionSource?.metaCampaignName,
					metaAdName: attributionSource?.metaAdName,
					metaAdsetName: attributionSource?.metaAdsetName,
					creativeName: attributionSource?.creativeName,
					utmCampaign: attributionSource?.utmCampaign,
					utmContent: attributionSource?.utmContent,
				}
			: undefined;
	const summary = {
		...(connectorCampaignSource(source?.sourceType, campaign)
			? { source: connectorCampaignSource(source?.sourceType, campaign) }
			: {}),
		...(safeSummaryText(source?.metaCampaignName ?? campaign?.name, 200)
			? {
					campaignName: safeSummaryText(
						source?.metaCampaignName ?? campaign?.name,
						200,
					),
				}
			: {}),
		...(safeSummaryText(source?.metaAdName, 200)
			? { adName: safeSummaryText(source?.metaAdName, 200) }
			: {}),
		...(safeSummaryText(source?.headline, 300)
			? { headline: safeSummaryText(source?.headline, 300) }
			: {}),
		...(safeSummaryText(sourceBodyText(source), 1000)
			? { body: safeSummaryText(sourceBodyText(source), 1000) }
			: {}),
		...(safePublicUrl(source?.sourceUrl)
			? { sourceUrl: safePublicUrl(source?.sourceUrl) }
			: {}),
	};
	return Object.keys(summary).length > 0 ? summary : undefined;
};

const buildMessageContext = (message: Message) => {
	const mediaSummary = summarizeMedia(message);
	return {
		id: message.id,
		direction: message.direction,
		body: buildConnectorMessageBody(message),
		createdAt: normalizeMessageCreatedAt(message),
		...(optionalTrimmedString(message.templateName, 200)
			? { templateName: optionalTrimmedString(message.templateName, 200) }
			: {}),
		...(mediaSummary
			? { mediaSummary: redactMessageText(mediaSummary).slice(0, 1000) }
			: {}),
	};
};

const optionalIsoTimestamp = (value: unknown) => {
	const candidate = optionalTrimmedString(value, 80);
	if (!candidate) return undefined;
	const timestamp = new Date(candidate).getTime();
	return Number.isFinite(timestamp)
		? new Date(timestamp).toISOString()
		: undefined;
};

const activeInquirySourceType = (
	sourceType: string | undefined,
	fallback: "campaign" | "unknown" = "unknown",
):
	| "meta_ad"
	| "meta_post"
	| "organic_post"
	| "campaign"
	| "ctwa"
	| "unknown" => {
	if (sourceType === "ad") return "meta_ad";
	if (sourceType === "post") return "meta_post";
	if (sourceType === "organic") return "organic_post";
	if (sourceType === "ctwa") return "ctwa";
	return fallback;
};

const activeInquirySourceCard = (
	source: SourceSummary | undefined,
	fallback: "campaign" | "unknown" = "unknown",
) => {
	if (!source) return undefined;
	const card = {
		...(source.sourceType
			? { type: activeInquirySourceType(source.sourceType, fallback) }
			: { type: fallback }),
		...(safeSummaryText(source.headline, 300)
			? { headline: safeSummaryText(source.headline, 300) }
			: {}),
		...(safeSummaryText(sourceBodyText(source), 4000)
			? { body: safeSummaryText(sourceBodyText(source), 4000) }
			: {}),
		...(safePublicUrl(source.sourceUrl)
			? { sourceUrl: safePublicUrl(source.sourceUrl) }
			: {}),
		...(safeSummaryText(source.sourceId, 200)
			? { sourceId: safeSummaryText(source.sourceId, 200) }
			: {}),
		...(safeSummaryText(source.sourceType, 120)
			? { sourceTypeRaw: safeSummaryText(source.sourceType, 120) }
			: {}),
		...(safeSummaryText(source.metaCampaignName, 200)
			? { campaignName: safeSummaryText(source.metaCampaignName, 200) }
			: {}),
		...(safeSummaryText(source.metaAdName, 200)
			? { adName: safeSummaryText(source.metaAdName, 200) }
			: {}),
		...(safeSummaryText(source.metaAdsetName, 200)
			? { adsetName: safeSummaryText(source.metaAdsetName, 200) }
			: {}),
		...(safeSummaryText(source.creativeName, 200)
			? { creativeName: safeSummaryText(source.creativeName, 200) }
			: {}),
		...(safeSummaryText(source.utmCampaign, 200)
			? { utmCampaign: safeSummaryText(source.utmCampaign, 200) }
			: {}),
		...(safeSummaryText(source.utmContent, 200)
			? { utmContent: safeSummaryText(source.utmContent, 200) }
			: {}),
		...(safeSummaryText(source.enrichmentError, 200)
			? { enrichmentError: safeSummaryText(source.enrichmentError, 200) }
			: {}),
		...(optionalIsoTimestamp(source.firstSeenAt)
			? { firstSeenAt: optionalIsoTimestamp(source.firstSeenAt) }
			: {}),
	};
	return Object.keys(card).length > 1 || "type" in card ? card : undefined;
};

const activeInquirySourceCards = (
	conversation: Conversation,
	inboundMessage: Message,
	campaignSummary: ReturnType<typeof buildCampaignSummary>,
) => {
	const attribution = conversation.attribution;
	const referral = latestReferralSummary(conversation, inboundMessage);
	const attributionSource: SourceSummary | undefined = attribution
		? {
				sourceType: attribution.sourceType,
				sourceId: attribution.sourceId,
				sourceUrl: attribution.sourceUrl,
				headline: attribution.headline,
				body: attribution.adBodyPreview,
				welcomeMessageText: attribution.welcomeMessageText,
				firstSeenAt: attribution.firstSeenAt,
				enrichmentError: attribution.enrichmentError,
				metaCampaignName: attribution.metaCampaignName,
				metaAdName: attribution.metaAdName,
				metaAdsetName: attribution.metaAdsetName,
				creativeName: attribution.creativeName,
				utmCampaign: attribution.utmCampaign,
				utmContent: attribution.utmContent,
			}
		: undefined;
	const campaignSource: SourceSummary | undefined = campaignSummary
		? {
				sourceType: campaignSummary.source,
				sourceUrl: campaignSummary.sourceUrl,
				headline: campaignSummary.headline,
				body: campaignSummary.body,
				metaCampaignName: campaignSummary.campaignName,
				metaAdName: campaignSummary.adName,
			}
		: conversation.campaign
			? { metaCampaignName: conversation.campaign.name }
			: undefined;
	const cards = [
		activeInquirySourceCard(attributionSource),
		activeInquirySourceCard(referral),
		activeInquirySourceCard(campaignSource, "campaign"),
	].filter((card): card is NonNullable<typeof card> => Boolean(card));
	return cards.slice(0, MAX_ACTIVE_INQUIRY_SOURCE_CARDS);
};

const buildActiveInquiryMessageContext = (message: Message) => {
	const base = buildMessageContext(message);
	const senderLabel = optionalTrimmedString(message.authorLabel, 120);
	const flowResponseText = buildFlowResponseText(message);
	return {
		...base,
		...(senderLabel && !isPhoneLikeDisplayValue(senderLabel)
			? { senderLabel }
			: {}),
		...(flowResponseText
			? { flowResponseText: redactMessageText(flowResponseText).slice(0, 2000) }
			: {}),
	};
};

const buildFullVisibleThreadContext = (
	conversation: Conversation,
	inboundMessage: Message,
) => {
	const inboundIndex = conversation.messages.findIndex(
		(message) => message.id === inboundMessage.id,
	);
	const messages =
		inboundIndex >= 0
			? conversation.messages.slice(0, inboundIndex + 1)
			: [inboundMessage];
	return messages
		.filter((message) => message.direction !== "internal")
		.slice(-MAX_ACTIVE_INQUIRY_MESSAGES)
		.map(buildActiveInquiryMessageContext);
};

const activeInquiryTranscript = (
	messages: ReturnType<typeof buildFullVisibleThreadContext>,
	sourceCards: ReturnType<typeof activeInquirySourceCards>,
) => {
	const sourceLines = sourceCards.flatMap((card, index) => [
		`Source ${index + 1}: ${[
			card.type,
			card.campaignName,
			card.adName,
			card.headline,
		]
			.filter(Boolean)
			.join(" · ")}`,
		card.body ? `Source body: ${card.body}` : undefined,
		card.sourceUrl ? `Source URL: ${card.sourceUrl}` : undefined,
	]);
	const messageLines = messages.map((message) =>
		[
			`${message.direction.toUpperCase()} ${message.createdAt}`,
			message.senderLabel ? `(${message.senderLabel})` : undefined,
			message.body,
		]
			.filter(Boolean)
			.join(" "),
	);
	return [...sourceLines, "Conversation:", ...messageLines]
		.flatMap((line) => (line ? [line] : []))
		.join("\n")
		.slice(0, MAX_ACTIVE_INQUIRY_TRANSCRIPT_LENGTH);
};

const buildActiveInquiryContext = (
	conversation: Conversation,
	inboundMessage: Message,
	campaignSummary: ReturnType<typeof buildCampaignSummary>,
) => {
	const messages = buildFullVisibleThreadContext(conversation, inboundMessage);
	const sourceCards = activeInquirySourceCards(
		conversation,
		inboundMessage,
		campaignSummary,
	);
	const transcriptText = activeInquiryTranscript(messages, sourceCards);
	return {
		version: "switchbord_active_inquiry_v1" as const,
		latestInboundMessageId: inboundMessage.id,
		...(messages[0]?.id ? { startedAtMessageId: messages[0].id } : {}),
		...(transcriptText ? { transcriptText } : {}),
		...(messages.length > 0 ? { messages } : {}),
		...(sourceCards.length > 0 ? { sourceCards } : {}),
	};
};

const findPreviousVisibleIndex = (
	messages: readonly Message[],
	fromIndex: number,
) => {
	for (let index = fromIndex - 1; index >= 0; index -= 1) {
		if (messages[index]?.direction !== "internal") return index;
	}
	return fromIndex;
};

const activeInquiryStartIndex = (
	messages: readonly Message[],
	inboundIndex: number,
) => {
	for (let index = inboundIndex; index >= 0; index -= 1) {
		const message = messages[index];
		if (message && getFlowResponseEntries(message).length > 0) {
			// A WhatsApp Flow response is a strong active-inquiry boundary. Keep the
			// immediately preceding operator/ad prompt if present, then drop older trip
			// requests so Ferragosto/old-party details do not contaminate the draft.
			return findPreviousVisibleIndex(messages, index);
		}
	}
	return 0;
};

const buildBoundedThreadContext = (
	conversation: Conversation,
	inboundMessage: Message,
) => {
	const inboundIndex = conversation.messages.findIndex(
		(message) => message.id === inboundMessage.id,
	);
	if (inboundIndex < 0) {
		return [inboundMessage].map(buildMessageContext);
	}

	// Everything up to and including the selected inbound, visible only.
	const upToInbound = conversation.messages.slice(0, inboundIndex + 1);
	const visibleUpToInbound = upToInbound.filter(
		(message) => message.direction !== "internal",
	);

	// Soft Flow-inquiry anchor: a Flow response is a strong active-inquiry
	// boundary, so we prefer to drop trip requests that predate it. BUT the
	// anchor may only TRIM older context — it must never collapse the live
	// thread below MIN_VISIBLE_CONTEXT_MESSAGES, otherwise fragmented WhatsApp
	// replies (destination/dates/party-size on separate lines) get starved and
	// the draft reads as if it saw a single message.
	const anchorStart = activeInquiryStartIndex(
		conversation.messages,
		inboundIndex,
	);
	const anchoredVisible = conversation.messages
		.slice(anchorStart, inboundIndex + 1)
		.filter((message) => message.direction !== "internal");

	const scopedVisible =
		anchoredVisible.length >= MIN_VISIBLE_CONTEXT_MESSAGES
			? anchoredVisible
			: visibleUpToInbound;

	const withInbound = scopedVisible.some(
		(message) => message.id === inboundMessage.id,
	)
		? scopedVisible
		: [...scopedVisible, inboundMessage];
	return withInbound.slice(-MAX_CONTEXT_MESSAGES).map(buildMessageContext);
};

// ── Customer travel context sanitizer (draft grounding) ────────────────────
//
// Converts the domain CustomerTravelContext (already bounded, but may carry
// first names in familyMembers and an internal clientMasterDataId) into the
// STRICT prompt-safe connector shape. Names/surnames, the master-data id, and
// raw LTV are intentionally NOT forwarded — the agent gets counts, child ages,
// destinations, last/quoted trips, and budget proxies only. Every field is
// re-clamped here so a malformed snapshot can never widen the payload, and the
// downstream connectorCustomerTravelContextSchema enforces the same ceiling.

const TRAVEL_MAX_STRING = 120;
const TRAVEL_MAX_DESTINATIONS = 12;
const TRAVEL_MAX_SERVICES = 12;
const TRAVEL_MAX_QUOTES = 5;
const TRAVEL_MAX_AGES = 16;
const TRAVEL_MAX_HIGHLIGHTS = 5;
const TRAVEL_MAX_BUDGET_SIGNALS = 8;
const TRAVEL_MAX_SEASONALITY = 8;

const clampNumber = (
	value: unknown,
	{ min, max, integer }: { min: number; max: number; integer?: boolean },
): number | undefined => {
	const num = typeof value === "number" ? value : Number(value);
	if (!Number.isFinite(num) || num < min || num > max) return undefined;
	return integer ? Math.trunc(num) : num;
};

const clampStringArray = (
	value: unknown,
	{ max, maxLen = TRAVEL_MAX_STRING }: { max: number; maxLen?: number },
): string[] | undefined => {
	if (!Array.isArray(value)) return undefined;
	const out: string[] = [];
	for (const item of value) {
		const cleaned = optionalTrimmedString(item, maxLen);
		if (cleaned && !out.includes(cleaned)) out.push(cleaned);
		if (out.length >= max) break;
	}
	return out.length > 0 ? out : undefined;
};

const clampNumberArray = (
	value: unknown,
	opts: { max: number; min: number; maxVal: number; integer?: boolean },
): number[] | undefined => {
	if (!Array.isArray(value)) return undefined;
	const out: number[] = [];
	for (const item of value) {
		const num = clampNumber(item, {
			min: opts.min,
			max: opts.maxVal,
			integer: opts.integer,
		});
		if (num !== undefined) out.push(num);
		if (out.length >= opts.max) break;
	}
	return out.length > 0 ? out : undefined;
};

const isIsoCalendarDate = (date: string) => {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
	const [year, month, day] = date.split("-").map(Number);
	if (!year || !month || !day) return false;
	const parsed = new Date(Date.UTC(year, month - 1, day));
	return (
		parsed.getUTCFullYear() === year &&
		parsed.getUTCMonth() === month - 1 &&
		parsed.getUTCDate() === day
	);
};

const optionalIsoDateString = (value: unknown) => {
	const date = optionalTrimmedString(value, 40);
	return date && isIsoCalendarDate(date) ? date : undefined;
};

const compact = <T extends Record<string, unknown>>(obj: T): T | undefined => {
	const entries = Object.entries(obj).filter(([, v]) => v !== undefined);
	return entries.length > 0 ? (Object.fromEntries(entries) as T) : undefined;
};

type ConnectorTravelTrip = NonNullable<
	NonNullable<
		ConnectorDraftRunPayload["context"]["customerTravelContext"]
	>["history"]
>["lastConfirmedTrip"];

const sanitizeTrip = (trip: unknown): ConnectorTravelTrip | undefined => {
	if (!isRecord(trip)) return undefined;
	return compact({
		destination: optionalTrimmedString(trip.destination, TRAVEL_MAX_STRING),
		departureDate: optionalIsoDateString(trip.departureDate),
		returnDate: optionalIsoDateString(trip.returnDate),
		paxCount: clampNumber(trip.paxCount, { min: 0, max: 64, integer: true }),
		pricePerPax: clampNumber(trip.pricePerPax, { min: 0, max: 1_000_000 }),
		services: clampStringArray(trip.services, { max: TRAVEL_MAX_SERVICES }),
		statusName: optionalTrimmedString(trip.statusName, 80),
	}) as ConnectorTravelTrip;
};

export const buildCustomerTravelContext = (
	travel: CustomerTravelContext | undefined | null,
): ConnectorDraftRunPayload["context"]["customerTravelContext"] => {
	if (!isRecord(travel)) return undefined;

	const party = isRecord(travel.party)
		? compact({
				typicalPaxCount: clampNumber(travel.party.typicalPaxCount, {
					min: 0,
					max: 64,
					integer: true,
				}),
				adultsCount: clampNumber(travel.party.adultsCount, {
					min: 0,
					max: 64,
					integer: true,
				}),
				childrenCount: clampNumber(travel.party.childrenCount, {
					min: 0,
					max: 64,
					integer: true,
				}),
				childrenAges: clampNumberArray(travel.party.childrenAges, {
					max: TRAVEL_MAX_AGES,
					min: 0,
					maxVal: 120,
					integer: true,
				}),
			})
		: undefined;

	const preferences = isRecord(travel.preferences)
		? compact({
				flowDestinations: clampStringArray(
					travel.preferences.flowDestinations,
					{
						max: TRAVEL_MAX_DESTINATIONS,
					},
				),
				flowNotes: optionalTrimmedString(travel.preferences.flowNotes, 1000),
				confirmedDestinations: clampStringArray(
					travel.preferences.confirmedDestinations,
					{ max: TRAVEL_MAX_DESTINATIONS },
				),
				quotedDestinations: clampStringArray(
					travel.preferences.quotedDestinations,
					{ max: TRAVEL_MAX_DESTINATIONS },
				),
				historicalDestinations: clampStringArray(
					travel.preferences.historicalDestinations,
					{ max: TRAVEL_MAX_DESTINATIONS },
				),
				preferredMonths: clampNumberArray(travel.preferences.preferredMonths, {
					max: 12,
					min: 1,
					maxVal: 12,
					integer: true,
				}),
				seasonality: clampStringArray(travel.preferences.seasonality, {
					max: TRAVEL_MAX_SEASONALITY,
					maxLen: 40,
				}),
			})
		: undefined;

	const recentQuotes = Array.isArray(travel.history?.recentQuotes)
		? travel.history.recentQuotes
				.slice(0, TRAVEL_MAX_QUOTES)
				.map(sanitizeTrip)
				.filter((t): t is NonNullable<ConnectorTravelTrip> => Boolean(t))
		: undefined;
	const history = isRecord(travel.history)
		? compact({
				lastConfirmedTrip: sanitizeTrip(travel.history.lastConfirmedTrip),
				recentQuotes:
					recentQuotes && recentQuotes.length > 0 ? recentQuotes : undefined,
			})
		: undefined;

	const commercial = isRecord(travel.commercial)
		? compact({
				avgConfirmedPerPax: clampNumber(travel.commercial.avgConfirmedPerPax, {
					min: 0,
					max: 1_000_000,
				}),
				lastPerPax: clampNumber(travel.commercial.lastPerPax, {
					min: 0,
					max: 1_000_000,
				}),
				budgetSignals: clampStringArray(travel.commercial.budgetSignals, {
					max: TRAVEL_MAX_BUDGET_SIGNALS,
					maxLen: 80,
				}),
			})
		: undefined;

	const sanitized = compact({
		party,
		preferences,
		history,
		commercial,
		operatorHighlights: clampStringArray(travel.operatorHighlights, {
			max: TRAVEL_MAX_HIGHLIGHTS,
			maxLen: 240,
		}),
		promptSummary: optionalTrimmedString(travel.promptSummary, 1500),
	});
	// Nothing prompt-safe to forward beyond the version literal.
	if (!sanitized) return undefined;
	return { version: "gb_travel_context_v1", ...sanitized };
};

export const buildPayload = (input: {
	readonly conversation: Conversation;
	readonly inboundMessage: Message;
	readonly endpointUrl: URL;
	readonly operatorInstructions?: string;
	readonly mode: GbAgentDraftMode;
}): ConnectorDraftRunPayload => {
	const {
		conversation,
		inboundMessage,
		endpointUrl,
		operatorInstructions,
		mode,
	} = input;
	const clientContext = isRecord(conversation.clientContext)
		? conversation.clientContext
		: undefined;
	const contactLocale = optionalTrimmedString(conversation.contact.locale, 20);
	const campaignId =
		optionalTrimmedString(clientContext?.campaignId, 200) ??
		optionalTrimmedString(conversation.campaign?.id, 200);
	const campaignRecipientId = optionalTrimmedString(
		clientContext?.campaignRecipientId,
		200,
	);
	const campaignSummary = buildCampaignSummary(conversation, inboundMessage);
	const activeInquiry = buildActiveInquiryContext(
		conversation,
		inboundMessage,
		campaignSummary,
	);
	const customerTravelContext = buildCustomerTravelContext(
		isRecord(clientContext?.travel)
			? (clientContext.travel as CustomerTravelContext)
			: undefined,
	);

	return {
		enabled: true,
		connectorId: GB_AGENT_CONNECTOR_ID,
		connectorRunId: randomUUID(),
		actionId: CONNECTOR_DRAFT_RUN_ACTION_ID,
		endpointUrl: endpointUrl.toString(),
		expectedEndpointHost: endpointUrl.host,
		conversationId: conversation.id,
		inboundMessageId: inboundMessage.id,
		...(optionalTrimmedString(conversation.channel?.id, 200)
			? { channelId: optionalTrimmedString(conversation.channel?.id, 200) }
			: {}),
		...(contactLocale ? { locale: contactLocale } : {}),
		contact: buildContactContext(conversation, inboundMessage),
		messages: buildBoundedThreadContext(conversation, inboundMessage),
		context: {
			...(campaignId ? { campaignId } : {}),
			...(campaignRecipientId ? { campaignRecipientId } : {}),
			...(campaignSummary ? { campaignSummary } : {}),
			activeInquiry,
			// Both draft_reply and draft_with_me only ever PROPOSE a draft — the
			// stream still never auto-sends, so allowedActions stays draft_reply.
			allowedActions: ["draft_reply"],
			...(operatorInstructions ? { operatorInstructions } : {}),
			...(customerTravelContext ? { customerTravelContext } : {}),
		},
		mode,
	};
};

/**
 * Convert the internal queued-job payload into GBCA's STRICT connector request
 * envelope. The worker performs this conversion for queued `draft_run` jobs;
 * the streaming proxy must do the same before calling GBCA directly.
 */
export const buildConnectorDraftRunRequest = (
	payload: ConnectorDraftRunPayload,
	input: { readonly workspaceId: string },
): ConnectorDraftRunRequestV1 =>
	connectorDraftRunRequestV1Schema.parse({
		version: CONNECTOR_DRAFT_RUN_REQUEST_V1_VERSION,
		connectorId: payload.connectorId,
		actionId: payload.actionId,
		runId: payload.connectorRunId,
		workspaceId: input.workspaceId,
		conversation: {
			id: payload.conversationId,
			channel: {
				provider: payload.channelId ? "whatsapp" : "unknown",
				...(payload.channelId ? { id: payload.channelId } : {}),
			},
			...(payload.locale ? { locale: payload.locale } : {}),
		},
		...(payload.contact ? { contact: payload.contact } : {}),
		messages: payload.messages,
		context: payload.context,
	});
