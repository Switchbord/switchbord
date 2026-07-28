import { lookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import {
	broadcastEvent,
	CONNECTOR_DRAFT_RUN_COMPLETED,
	CONNECTOR_DRAFT_RUN_FAILED,
	CONNECTOR_DRAFT_RUN_STARTED,
	type createAdminClient,
	readWorkspaceSecret,
	recordConnectorDraftRunFailureInSupabase,
	recordConnectorDraftRunInSupabase,
} from "@repo/database";
import {
	buildCustomerTravelContext,
	CONNECTOR_DRAFT_RUN_REQUEST_V1_VERSION,
	type ConnectorAutomationContext,
	type ConnectorDraftRunRequestV1,
	type ConnectorNoReplyReason,
	type CustomerTravelContext,
	connectorDraftRunRequestV1Schema,
	connectorDraftRunResponseV1Schema,
	GB_AGENT_DRAFT_GENERATE_ACTION_ID,
	GB_AGENT_SECRET_KIND,
	type OutboxJob,
} from "@repo/domain";

const DEFAULT_CONNECTOR_DRAFT_RUN_VERSION = "connector:draft-run:v1" as const;

type AdminClient = ReturnType<typeof createAdminClient>;

type ConnectorActiveInquirySourceType =
	| "meta_ad"
	| "meta_post"
	| "organic_post"
	| "campaign"
	| "ctwa"
	| "unknown";

type ConnectorActiveInquiry = {
	readonly version: "switchbord_active_inquiry_v1";
	readonly conversationTimezone?: string;
	readonly latestInboundMessageId?: string;
	readonly startedAtMessageId?: string;
	readonly transcriptText?: string;
	readonly messages?: ReadonlyArray<{
		readonly id: string;
		readonly direction: "inbound" | "outbound" | "internal";
		readonly body: string;
		readonly createdAt: string;
		readonly templateName?: string;
		readonly mediaSummary?: string;
		readonly senderLabel?: string;
		readonly displayTime?: string;
		readonly flowResponseText?: string;
	}>;
	readonly sourceCards?: ReadonlyArray<{
		readonly type?: ConnectorActiveInquirySourceType;
		readonly headline?: string;
		readonly body?: string;
		readonly sourceUrl?: string;
		readonly sourceId?: string;
		readonly sourceTypeRaw?: string;
		readonly campaignName?: string;
		readonly adName?: string;
		readonly adsetName?: string;
		readonly creativeName?: string;
		readonly utmCampaign?: string;
		readonly utmContent?: string;
		readonly enrichmentError?: string;
		readonly firstSeenAt?: string;
		readonly lastEnrichedAt?: string;
	}>;
};

export type ConnectorDraftRunJobPayload = {
	readonly enabled: boolean;
	readonly connectorId: string;
	readonly connectorRunId: string;
	readonly actionId: string;
	readonly endpointUrl?: string;
	readonly expectedEndpointHost: string;
	readonly conversationId: string;
	readonly inboundMessageId: string;
	readonly channelId?: string | null;
	/**
	 * Actual channel provider for the conversation (e.g. 'website_widget').
	 * Optional for backward compatibility with in-flight jobs enqueued before
	 * the website-widget trigger shipped — absent means WhatsApp.
	 */
	readonly channelProvider?: string;
	readonly locale?: string | null;
	readonly labelIds?: readonly string[];
	readonly contact?: {
		readonly id: string;
		readonly displayName?: string;
		readonly phoneE164Redacted?: string;
		readonly email?: string;
		readonly emailSource?: string;
		readonly emailOptOut?: boolean;
		readonly locale?: string;
	};
	readonly messages: ReadonlyArray<{
		readonly id: string;
		readonly direction: "inbound" | "outbound" | "internal";
		readonly body: string;
		readonly createdAt: string;
		readonly templateName?: string;
		readonly mediaSummary?: string;
	}>;
	readonly context: {
		readonly campaignId?: string;
		readonly campaignRecipientId?: string;
		readonly campaignSummary?: {
			readonly source?: "ad" | "campaign" | "ctwa" | "unknown";
			readonly campaignName?: string;
			readonly adName?: string;
			readonly headline?: string;
			readonly body?: string;
			readonly sourceUrl?: string;
		};
		readonly activeInquiry?: ConnectorActiveInquiry;
		readonly allowedActions: ReadonlyArray<"draft_reply" | "human_review">;
		readonly operatorInstructions?: string;
		readonly customerTravelContext?: ReturnType<
			typeof buildCustomerTravelContext
		>;
		/**
		 * Soft-end (PR B): bounded automation metadata (trigger reason +
		 * autonomous-continuation boolean) forwarded verbatim to GBCA. Must survive
		 * this allowlist parser — adding it only in `buildProactivePayload` would
		 * be silently dropped here before the outbound request is built.
		 */
		readonly automation?: ConnectorAutomationContext;
	};
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
	Boolean(value && typeof value === "object" && !Array.isArray(value));

const optionalString = (
	value: unknown,
	maxLength = 2000,
): string | undefined =>
	typeof value === "string" && value.trim()
		? value.trim().slice(0, maxLength)
		: undefined;

const EMAIL_CONTEXT_RE = /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i;

const optionalContactEmail = (value: unknown) => {
	const candidate = optionalString(value, 320);
	return candidate && EMAIL_CONTEXT_RE.test(candidate) ? candidate : undefined;
};

const parseContact = (
	value: unknown,
): ConnectorDraftRunJobPayload["contact"] | undefined => {
	if (!isRecord(value) || typeof value.id !== "string") return undefined;
	const emailOptOut = value.emailOptOut === true;
	const email = emailOptOut ? undefined : optionalContactEmail(value.email);
	return {
		id: value.id,
		...(optionalString(value.displayName)
			? { displayName: optionalString(value.displayName) }
			: {}),
		...(optionalString(value.phoneE164Redacted)
			? { phoneE164Redacted: optionalString(value.phoneE164Redacted) }
			: {}),
		...(email ? { email } : {}),
		...(email && optionalString(value.emailSource, 80)
			? { emailSource: optionalString(value.emailSource, 80) }
			: {}),
		...(emailOptOut ? { emailOptOut: true } : {}),
		...(optionalString(value.locale)
			? { locale: optionalString(value.locale) }
			: {}),
	};
};

const parseMessages = (
	value: unknown,
): ConnectorDraftRunJobPayload["messages"] =>
	Array.isArray(value)
		? value.flatMap((message) => {
				if (!isRecord(message)) return [];
				if (
					typeof message.id !== "string" ||
					typeof message.body !== "string" ||
					typeof message.createdAt !== "string" ||
					(message.direction !== "inbound" &&
						message.direction !== "outbound" &&
						message.direction !== "internal")
				) {
					return [];
				}
				return [
					{
						id: message.id,
						direction: message.direction,
						body: message.body,
						createdAt: message.createdAt,
						...(optionalString(message.templateName)
							? { templateName: optionalString(message.templateName) }
							: {}),
						...(optionalString(message.mediaSummary)
							? { mediaSummary: optionalString(message.mediaSummary) }
							: {}),
					},
				];
			})
		: [];

const allowedAction = (
	value: unknown,
): value is "draft_reply" | "human_review" =>
	value === "draft_reply" || value === "human_review";

const campaignSource = (
	value: unknown,
): "ad" | "campaign" | "ctwa" | "unknown" | undefined =>
	value === "ad" ||
	value === "campaign" ||
	value === "ctwa" ||
	value === "unknown"
		? value
		: undefined;

// Canonical gbviaggi.it/book/<slug> checkout links carry phone-shaped date/
// occupancy digit runs in the slug (e.g. .../book/porto-rhoca-19-26-7-26-2ad-946).
// The sensitive-pattern replacement below would otherwise mangle that slug into
// .../book/porto-rhoca-[redacted]ad-946 — a NON-canonical URL that GBCA's
// checkout-fabrication guard then flags, forcing every such conversation to
// human_review (BORD-944 Defect B). This is the WORKER-side counterpart of the
// same protection @repo/domain's redactMessageText already applies when building
// the payload: the domain pass builds a clean transcript, but this worker pass
// re-redacts the normalized request (incl. activeInquiry.transcriptText) and was
// re-introducing the corruption. So mask canonical /book URLs, redact, restore.
const CONNECTOR_CANONICAL_BOOK_URL_RE =
	/(?:https?:\/\/)?(?:www\.)?gbviaggi\.it\/book\/[a-z0-9][a-z0-9-]*/gi;
const CONNECTOR_BOOK_URL_DELIMITER = "\u0000";
const CONNECTOR_SENSITIVE_RE =
	/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|\+?\d[\d\s().-]{7,}\d|\b(?:access[_-]?token|api[_-]?key|client[_-]?secret|flow[_-]?token|secret|password|passwd)\s*[=:]\s*[^\s&]+/gi;

const redactConnectorText = (value: string) => {
	const preservedBookUrls: string[] = [];
	CONNECTOR_CANONICAL_BOOK_URL_RE.lastIndex = 0;
	const masked = value.replace(CONNECTOR_CANONICAL_BOOK_URL_RE, (match) => {
		const index = preservedBookUrls.length;
		preservedBookUrls.push(match);
		return `${CONNECTOR_BOOK_URL_DELIMITER}BOOKURL${index}${CONNECTOR_BOOK_URL_DELIMITER}`;
	});
	CONNECTOR_SENSITIVE_RE.lastIndex = 0;
	const redacted = masked.replace(CONNECTOR_SENSITIVE_RE, "[redacted]");
	if (preservedBookUrls.length === 0) return redacted;
	return preservedBookUrls.reduce(
		(text, url, index) =>
			text.replaceAll(
				`${CONNECTOR_BOOK_URL_DELIMITER}BOOKURL${index}${CONNECTOR_BOOK_URL_DELIMITER}`,
				url,
			),
		redacted,
	);
};

const optionalRedactedString = (value: unknown, maxLength: number) => {
	const text = optionalString(value, maxLength);
	return text ? redactConnectorText(text).slice(0, maxLength) : undefined;
};

const optionalSafeUrl = (value: unknown) => {
	const candidate = optionalString(value, 1000);
	if (!candidate || redactConnectorText(candidate) !== candidate)
		return undefined;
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

const parseCampaignSummary = (
	value: unknown,
): ConnectorDraftRunJobPayload["context"]["campaignSummary"] | undefined => {
	if (!isRecord(value)) return undefined;
	const summary = {
		...(campaignSource(value.source)
			? { source: campaignSource(value.source) }
			: {}),
		...(optionalRedactedString(value.campaignName, 200)
			? { campaignName: optionalRedactedString(value.campaignName, 200) }
			: {}),
		...(optionalRedactedString(value.adName, 200)
			? { adName: optionalRedactedString(value.adName, 200) }
			: {}),
		...(optionalRedactedString(value.headline, 300)
			? { headline: optionalRedactedString(value.headline, 300) }
			: {}),
		...(optionalRedactedString(value.body, 1000)
			? { body: optionalRedactedString(value.body, 1000) }
			: {}),
		...(optionalSafeUrl(value.sourceUrl)
			? { sourceUrl: optionalSafeUrl(value.sourceUrl) }
			: {}),
	};
	return Object.keys(summary).length > 0 ? summary : undefined;
};

const activeInquirySourceType = (
	value: unknown,
): ConnectorActiveInquirySourceType => {
	if (
		value === "meta_ad" ||
		value === "meta_post" ||
		value === "organic_post" ||
		value === "campaign" ||
		value === "ctwa" ||
		value === "unknown"
	) {
		return value;
	}
	return "unknown";
};

const optionalIsoTimestamp = (value: unknown) => {
	const text = optionalString(value, 80);
	if (!text) return undefined;
	const timestamp = new Date(text).getTime();
	return Number.isFinite(timestamp)
		? new Date(timestamp).toISOString()
		: undefined;
};

const parseActiveInquiryMessages = (
	value: unknown,
): NonNullable<ConnectorActiveInquiry["messages"]> =>
	parseMessages(value)
		.slice(0, 200)
		.map((message) => {
			const source = Array.isArray(value)
				? value.find(
						(candidate) => isRecord(candidate) && candidate.id === message.id,
					)
				: undefined;
			return {
				...message,
				...(isRecord(source) && optionalRedactedString(source.senderLabel, 120)
					? { senderLabel: optionalRedactedString(source.senderLabel, 120) }
					: {}),
				...(isRecord(source) && optionalRedactedString(source.displayTime, 120)
					? { displayTime: optionalRedactedString(source.displayTime, 120) }
					: {}),
				...(isRecord(source) &&
				optionalRedactedString(source.flowResponseText, 2000)
					? {
							flowResponseText: optionalRedactedString(
								source.flowResponseText,
								2000,
							),
						}
					: {}),
			};
		});

const parseActiveInquirySourceCards = (
	value: unknown,
): NonNullable<ConnectorActiveInquiry["sourceCards"]> => {
	if (!Array.isArray(value)) return [];
	return value
		.flatMap((item) => {
			if (!isRecord(item)) return [];
			const card = {
				type: activeInquirySourceType(item.type),
				...(optionalRedactedString(item.headline, 300)
					? { headline: optionalRedactedString(item.headline, 300) }
					: {}),
				...(optionalRedactedString(item.body, 4000)
					? { body: optionalRedactedString(item.body, 4000) }
					: {}),
				...(optionalSafeUrl(item.sourceUrl)
					? { sourceUrl: optionalSafeUrl(item.sourceUrl) }
					: {}),
				...(optionalRedactedString(item.sourceId, 200)
					? { sourceId: optionalRedactedString(item.sourceId, 200) }
					: {}),
				...(optionalRedactedString(item.sourceTypeRaw, 120)
					? { sourceTypeRaw: optionalRedactedString(item.sourceTypeRaw, 120) }
					: {}),
				...(optionalRedactedString(item.campaignName, 200)
					? { campaignName: optionalRedactedString(item.campaignName, 200) }
					: {}),
				...(optionalRedactedString(item.adName, 200)
					? { adName: optionalRedactedString(item.adName, 200) }
					: {}),
				...(optionalRedactedString(item.adsetName, 200)
					? { adsetName: optionalRedactedString(item.adsetName, 200) }
					: {}),
				...(optionalRedactedString(item.creativeName, 200)
					? { creativeName: optionalRedactedString(item.creativeName, 200) }
					: {}),
				...(optionalRedactedString(item.utmCampaign, 200)
					? { utmCampaign: optionalRedactedString(item.utmCampaign, 200) }
					: {}),
				...(optionalRedactedString(item.utmContent, 200)
					? { utmContent: optionalRedactedString(item.utmContent, 200) }
					: {}),
				...(optionalRedactedString(item.enrichmentError, 200)
					? {
							enrichmentError: optionalRedactedString(
								item.enrichmentError,
								200,
							),
						}
					: {}),
				...(optionalIsoTimestamp(item.firstSeenAt)
					? { firstSeenAt: optionalIsoTimestamp(item.firstSeenAt) }
					: {}),
				...(optionalIsoTimestamp(item.lastEnrichedAt)
					? { lastEnrichedAt: optionalIsoTimestamp(item.lastEnrichedAt) }
					: {}),
			};
			return [card];
		})
		.slice(0, 20);
};

const parseActiveInquiry = (
	value: unknown,
): ConnectorActiveInquiry | undefined => {
	if (!isRecord(value) || value.version !== "switchbord_active_inquiry_v1") {
		return undefined;
	}
	const messages = parseActiveInquiryMessages(value.messages);
	const sourceCards = parseActiveInquirySourceCards(value.sourceCards);
	const activeInquiry: ConnectorActiveInquiry = {
		version: "switchbord_active_inquiry_v1",
		...(optionalRedactedString(value.conversationTimezone, 80)
			? {
					conversationTimezone: optionalRedactedString(
						value.conversationTimezone,
						80,
					),
				}
			: {}),
		...(optionalString(value.latestInboundMessageId, 200)
			? {
					latestInboundMessageId: optionalString(
						value.latestInboundMessageId,
						200,
					),
				}
			: {}),
		...(optionalString(value.startedAtMessageId, 200)
			? { startedAtMessageId: optionalString(value.startedAtMessageId, 200) }
			: {}),
		...(optionalRedactedString(value.transcriptText, 60000)
			? { transcriptText: optionalRedactedString(value.transcriptText, 60000) }
			: {}),
		...(messages.length > 0 ? { messages } : {}),
		...(sourceCards.length > 0 ? { sourceCards } : {}),
	};
	return activeInquiry;
};

const AUTOMATION_TRIGGER_REASONS = new Set([
	"all_inbound",
	"flow_completion",
	"keyword",
	"continuation",
	"website_widget",
]);

/**
 * Soft-end (PR B): preserve the bounded automation block through the worker's
 * allowlist context parser. Fails CLOSED — a malformed/unknown trigger reason or
 * a non-boolean flag drops the whole block rather than forwarding a shape GBCA's
 * strict schema would reject (which would fail the entire draft run).
 */
const parseAutomation = (
	value: unknown,
): ConnectorAutomationContext | undefined => {
	if (!isRecord(value)) return undefined;
	const triggerReason = value.triggerReason;
	if (
		typeof triggerReason !== "string" ||
		!AUTOMATION_TRIGGER_REASONS.has(triggerReason)
	) {
		return undefined;
	}
	if (typeof value.autonomousContinuation !== "boolean") return undefined;
	return {
		triggerReason: triggerReason as ConnectorAutomationContext["triggerReason"],
		autonomousContinuation: value.autonomousContinuation,
	};
};

const parseContext = (
	value: unknown,
): ConnectorDraftRunJobPayload["context"] => {
	const record = isRecord(value) ? value : {};
	const allowedActions = Array.isArray(record.allowedActions)
		? record.allowedActions.filter(allowedAction)
		: [];
	const automation = parseAutomation(record.automation);
	return {
		...(optionalString(record.campaignId)
			? { campaignId: optionalString(record.campaignId) }
			: {}),
		...(optionalString(record.campaignRecipientId)
			? { campaignRecipientId: optionalString(record.campaignRecipientId) }
			: {}),
		...(parseCampaignSummary(record.campaignSummary)
			? { campaignSummary: parseCampaignSummary(record.campaignSummary) }
			: {}),
		...(parseActiveInquiry(record.activeInquiry)
			? { activeInquiry: parseActiveInquiry(record.activeInquiry) }
			: {}),
		allowedActions:
			allowedActions.length > 0 ? allowedActions : ["draft_reply"],
		...(optionalString(record.operatorInstructions)
			? { operatorInstructions: optionalString(record.operatorInstructions) }
			: {}),
		...(buildCustomerTravelContext(
			record.customerTravelContext as CustomerTravelContext | undefined,
		)
			? {
					customerTravelContext: buildCustomerTravelContext(
						record.customerTravelContext as CustomerTravelContext | undefined,
					),
				}
			: {}),
		...(automation ? { automation } : {}),
	};
};

export const parseConnectorDraftRunJobPayload = (
	payload: unknown,
): ConnectorDraftRunJobPayload => {
	const record = isRecord(payload) ? payload : {};
	return {
		enabled: record.enabled === true,
		connectorId: optionalString(record.connectorId) ?? "",
		connectorRunId: optionalString(record.connectorRunId) ?? "",
		actionId: optionalString(record.actionId) ?? "draft.run",
		...(optionalString(record.endpointUrl)
			? { endpointUrl: optionalString(record.endpointUrl) }
			: {}),
		expectedEndpointHost: optionalString(record.expectedEndpointHost) ?? "",
		conversationId: optionalString(record.conversationId) ?? "",
		inboundMessageId: optionalString(record.inboundMessageId) ?? "",
		...(optionalString(record.channelId)
			? { channelId: optionalString(record.channelId) }
			: {}),
		...(optionalString(record.channelProvider)
			? { channelProvider: optionalString(record.channelProvider) }
			: {}),
		...(optionalString(record.locale)
			? { locale: optionalString(record.locale) }
			: {}),
		...(Array.isArray(record.labelIds)
			? {
					labelIds: record.labelIds.filter(
						(id): id is string => typeof id === "string",
					),
				}
			: {}),
		...(parseContact(record.contact)
			? { contact: parseContact(record.contact) }
			: {}),
		messages: parseMessages(record.messages),
		context: parseContext(record.context),
	};
};

const isMaskedPhone = (value: string | undefined) =>
	value === undefined ||
	(/[*•xX]/.test(value) && value.replace(/\D/g, "").length <= 6);

const safeContact = (contact: ConnectorDraftRunJobPayload["contact"]) => {
	if (!contact || !isMaskedPhone(contact.phoneE164Redacted)) return undefined;
	return {
		id: contact.id,
		...(contact.displayName ? { displayName: contact.displayName } : {}),
		...(contact.phoneE164Redacted
			? { phoneE164Redacted: contact.phoneE164Redacted }
			: {}),
		...(contact.email && !contact.emailOptOut ? { email: contact.email } : {}),
		...(contact.email && !contact.emailOptOut && contact.emailSource
			? { emailSource: contact.emailSource }
			: {}),
		...(contact.emailOptOut ? { emailOptOut: true } : {}),
		...(contact.locale ? { locale: contact.locale } : {}),
	};
};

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

const isPrivateIpAddress = (address: string) => {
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

const resolvePublicEndpointAddress = async (endpointUrl: URL) => {
	const hostname = normalizeIpHost(endpointUrl.hostname);
	if (isIP(hostname)) {
		if (isPrivateIpAddress(hostname)) {
			throw new Error("connector.draft_run unsafe endpoint");
		}
		return hostname;
	}
	const results = await lookup(hostname, { all: true, verbatim: true });
	if (
		results.length === 0 ||
		results.some((result) => isPrivateIpAddress(result.address))
	) {
		throw new Error("connector.draft_run unsafe endpoint");
	}
	return results[0].address;
};

const validateEndpoint = (payload: ConnectorDraftRunJobPayload) => {
	if (!payload.expectedEndpointHost) {
		throw new Error("connector.draft_run missing trusted endpoint host");
	}
	let url: URL;
	try {
		url = new URL(
			payload.endpointUrl ??
				`https://${payload.expectedEndpointHost}/api/agent/draft-run`,
		);
	} catch {
		throw new Error("connector.draft_run invalid endpointUrl");
	}
	if (
		url.protocol !== "https:" ||
		url.username ||
		url.password ||
		url.search ||
		url.hash ||
		url.pathname !== "/api/agent/draft-run"
	) {
		throw new Error("connector.draft_run invalid endpointUrl");
	}
	if (url.host !== payload.expectedEndpointHost) {
		throw new Error("connector.draft_run endpoint host mismatch");
	}
	return url.toString();
};

const validatePayloadBeforeSecretRead = async (
	payload: ConnectorDraftRunJobPayload,
) => {
	const endpointUrl = validateEndpoint(payload);
	const endpointAddress = await resolvePublicEndpointAddress(
		new URL(endpointUrl),
	);
	if (
		!payload.connectorId ||
		!payload.connectorRunId ||
		!payload.conversationId ||
		!payload.inboundMessageId
	) {
		throw new Error("connector.draft_run missing required identifiers");
	}
	if (
		payload.contact?.phoneE164Redacted &&
		!isMaskedPhone(payload.contact.phoneE164Redacted)
	) {
		throw new Error("connector.draft_run raw phone context rejected");
	}
	return { endpointAddress, endpointUrl };
};

type SafeConnectorFetchResult = {
	readonly ok: boolean;
	readonly status: number;
	readonly json: () => Promise<unknown>;
};

const fetchConnectorDraftRun = async (input: {
	readonly endpointUrl: string;
	readonly endpointAddress: string;
	readonly token: string;
	readonly request: ConnectorDraftRunRequestV1;
	readonly signal: AbortSignal;
	readonly timeoutMs: number;
}): Promise<SafeConnectorFetchResult> => {
	const url = new URL(input.endpointUrl);
	const useNativeFetch = process.env.NODE_ENV === "test";
	if (useNativeFetch) {
		const response = await fetch(input.endpointUrl, {
			method: "POST",
			redirect: "error",
			signal: input.signal,
			headers: {
				Authorization: `Bearer ${input.token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify(input.request),
		});
		return {
			ok: response.ok,
			status: response.status,
			json: () => response.json() as Promise<unknown>,
		};
	}

	return new Promise((resolve, reject) => {
		const body = JSON.stringify(input.request);
		const connectorRequest = httpsRequest(
			{
				protocol: "https:",
				hostname: input.endpointAddress,
				port: url.port ? Number(url.port) : 443,
				path: `${url.pathname}${url.search}`,
				method: "POST",
				headers: {
					Authorization: `Bearer ${input.token}`,
					"Content-Type": "application/json",
					"Content-Length": Buffer.byteLength(body),
					Host: url.host,
				},
				servername: url.hostname,
				timeout: input.timeoutMs,
			},
			(response) => {
				let responseBody = "";
				response.setEncoding("utf8");
				response.on("data", (chunk) => {
					responseBody += chunk;
				});
				response.on("end", () => {
					resolve({
						ok:
							(response.statusCode ?? 0) >= 200 &&
							(response.statusCode ?? 0) < 300,
						status: response.statusCode ?? 0,
						json: async () => JSON.parse(responseBody),
					});
				});
			},
		);
		const abort = () => connectorRequest.destroy(new Error("aborted"));
		input.signal.addEventListener("abort", abort, { once: true });
		connectorRequest.on("error", reject);
		connectorRequest.on("close", () => {
			input.signal.removeEventListener("abort", abort);
		});
		connectorRequest.end(body);
	});
};

const buildRequest = (
	job: OutboxJob,
	payload: ConnectorDraftRunJobPayload,
): ConnectorDraftRunRequestV1 =>
	connectorDraftRunRequestV1Schema.parse({
		version: CONNECTOR_DRAFT_RUN_REQUEST_V1_VERSION,
		connectorId: payload.connectorId,
		actionId: payload.actionId,
		runId: payload.connectorRunId,
		workspaceId: job.workspaceId,
		conversation: {
			id: payload.conversationId,
			channel: {
				// Domain schema allows whatsapp|email|sms|web|unknown. Widget
				// conversations map to 'web'; everything else (including legacy
				// payloads without channelProvider) keeps the WhatsApp default.
				provider:
					payload.channelProvider === "website_widget" ? "web" : "whatsapp",
				...(payload.channelId ? { id: payload.channelId } : {}),
			},
			...(payload.locale ? { locale: payload.locale } : {}),
			...(payload.labelIds ? { labelIds: payload.labelIds } : {}),
		},
		...(safeContact(payload.contact)
			? { contact: safeContact(payload.contact) }
			: {}),
		messages: payload.messages,
		context: {
			...payload.context,
			allowedActions: payload.context.allowedActions.filter(
				(action) => action === "draft_reply" || action === "human_review",
			),
		},
	});

/**
 * BORD-738: terminal-state broadcast payload shape. The inbox subscribes to
 * these on the workspace :conversations channel and retires its in-flight
 * "thinking" affordance the instant a run resolves — completion OR failure —
 * instead of leaning on the 60s client timeout or the pending-draft banner.
 *
 * Soft-end (PR B): a `completed` broadcast now also carries the TERMINAL SHAPE
 * (connector status / persisted route / finalizer action, plus the closed-enum
 * no-reply reason when present) so the inbox can tell a quiet `no_reply` apart
 * from an amber `human_review` WITHOUT re-querying drafts. Strictly bounded
 * identifiers/enums — never draft bodies, customer text, contact data, tool
 * output, or raw evidence. All new fields are OPTIONAL so consumers on an older
 * bundle keep working during a rolling deploy.
 */
export type ConnectorDraftRunOutcomeBroadcast = {
	readonly runId: string;
	readonly conversationId: string;
	readonly status: "started" | "completed" | "failed";
	readonly inboundMessageId?: string;
	readonly reason?: string;
	readonly connectorStatus?: "draft_created" | "human_review" | "no_reply";
	readonly route?: "draft_reply" | "human_review" | "no_reply";
	readonly action?: "created_draft" | "duplicate_skipped" | "skipped_no_draft";
	readonly noReplyReason?: ConnectorNoReplyReason;
};

/**
 * Best-effort broadcast of a connector draft run terminal state. Failures to
 * publish are swallowed by broadcastEvent() itself, so this never blocks or
 * fails the worker job. The `reason` is redacted to keep PII/secret material
 * out of the realtime channel.
 */
const broadcastConnectorDraftRunOutcome = async (
	workspaceId: string,
	outcome: ConnectorDraftRunOutcomeBroadcast,
): Promise<void> => {
	const event =
		outcome.status === "started"
			? CONNECTOR_DRAFT_RUN_STARTED
			: outcome.status === "completed"
				? CONNECTOR_DRAFT_RUN_COMPLETED
				: CONNECTOR_DRAFT_RUN_FAILED;
	const payload: ConnectorDraftRunOutcomeBroadcast = {
		runId: outcome.runId,
		conversationId: outcome.conversationId,
		status: outcome.status,
		...(outcome.inboundMessageId
			? { inboundMessageId: outcome.inboundMessageId }
			: {}),
		...(outcome.reason
			? { reason: redactConnectorText(outcome.reason).slice(0, 300) }
			: {}),
		...(outcome.connectorStatus
			? { connectorStatus: outcome.connectorStatus }
			: {}),
		...(outcome.route ? { route: outcome.route } : {}),
		...(outcome.action ? { action: outcome.action } : {}),
		...(outcome.noReplyReason ? { noReplyReason: outcome.noReplyReason } : {}),
	};
	await broadcastEvent(workspaceId, event, payload);
};

export const runConnectorDraftRunJob = async (input: {
	readonly admin: AdminClient;
	readonly job: OutboxJob;
	readonly payload: ConnectorDraftRunJobPayload;
	readonly signal?: AbortSignal;
	/**
	 * BORD-922: per-call hard ceiling for the connector HTTPS request. The
	 * playground-style "draft.generate" action path (proactive + auto-send-first
	 * + Draft-with-me draining) legitimately takes 30-60s; the deterministic
	 * path stays tight. When omitted, defaults to 240s for draft.generate and
	 * 30s for everything else (preserves the prior v0.18.69 behavior for the
	 * manual `connector.draft_run` job type). The proactive runtime passes the
	 * workspace's `proactiveDraftGenerationTimeoutSeconds` setting (default
	 * 300s, configurable 30-600s) here so a stuck GBCA call can never hold the
	 * violet "thinking" cell open for the operator.
	 */
	readonly timeoutMs?: number;
}): Promise<{ readonly jobType: string; readonly summary: string }> => {
	const { admin, job, payload } = input;
	if (payload.enabled !== true) {
		return {
			jobType: job.jobType,
			summary: `connector.draft_run disabled for job ${job.id}`,
		};
	}

	// BORD-738: from here on a connector run is genuinely in flight, so any
	// thrown failure must (a) record a failure outcome row for telemetry and
	// (b) broadcast a terminal FAILED event so the inbox stops spinning. We
	// rethrow afterward so the worker's existing retry/backoff is unchanged.
	const onFailure = async (error: unknown, latencyMs: number | null) => {
		const reason =
			error instanceof Error ? error.message : "connector draft run failed";
		try {
			await recordConnectorDraftRunFailureInSupabase(admin, {
				workspaceId: job.workspaceId,
				conversationId: payload.conversationId,
				inboundMessageId: payload.inboundMessageId,
				connectorId: payload.connectorId,
				connectorRunId: payload.connectorRunId,
				connectorVersion: DEFAULT_CONNECTOR_DRAFT_RUN_VERSION,
				outcome: "failed",
				reason,
				latencyMs,
			});
		} catch {
			// Telemetry is best-effort; never mask the original failure.
		}
		await broadcastConnectorDraftRunOutcome(job.workspaceId, {
			runId: payload.connectorRunId,
			conversationId: payload.conversationId,
			status: "failed",
			reason,
		});
	};

	const started = Date.now();
	try {
		return await executeConnectorDraftRunJob({
			admin,
			job,
			payload,
			signal: input.signal,
			timeoutMs: input.timeoutMs,
		});
	} catch (error) {
		await onFailure(error, Date.now() - started);
		throw error;
	}
};

const executeConnectorDraftRunJob = async (input: {
	readonly admin: AdminClient;
	readonly job: OutboxJob;
	readonly payload: ConnectorDraftRunJobPayload;
	readonly signal?: AbortSignal;
	readonly timeoutMs?: number;
}): Promise<{ readonly jobType: string; readonly summary: string }> => {
	const { admin, job, payload } = input;
	const { endpointAddress, endpointUrl } =
		await validatePayloadBeforeSecretRead(payload);
	const token = await readWorkspaceSecret({
		workspaceId: job.workspaceId,
		kind: GB_AGENT_SECRET_KIND,
	});
	if (!token) {
		throw new Error(
			`connector.draft_run job ${job.id}: missing connector token for ${payload.connectorId}`,
		);
	}

	const request = buildRequest(job, payload);
	if (payload.actionId === GB_AGENT_DRAFT_GENERATE_ACTION_ID) {
		request.context.fullAgentMode = true;
	}
	const started = Date.now();
	// BORD-909: publish an explicit STARTED signal once the worker has passed
	// validation/secret lookup and is about to call GBCA. The inbox maps this
	// into the same per-conversation pulsing purple robot status used by
	// Draft-with-me, including proactive/auto-send-first jobs.
	await broadcastConnectorDraftRunOutcome(job.workspaceId, {
		runId: payload.connectorRunId,
		conversationId: payload.conversationId,
		inboundMessageId: payload.inboundMessageId,
		status: "started",
	});
	// BORD-922: playground-style generation (actionId "draft.generate") runs a
	// multi-step Travio price-sweep that legitimately takes 30-60s; the
	// deterministic path (default actionId) stays on the tight 30s bound. A 30s
	// cap on the generate path would abort mid-sweep -> throw -> retry -> abort
	// again (cost + reliability blow-up on a 25k campaign). 240s matches the
	// app draft-run proxy UPSTREAM_TIMEOUT_MS. The proactive runtime passes
	// the workspace's `proactiveDraftGenerationTimeoutSeconds` setting (default
	// 300s, configurable 30-600s) so a stuck GBCA call can never hold the
	// violet "thinking" cell open for the operator.
	const connectorTimeoutMs =
		input.timeoutMs ??
		(payload.actionId === GB_AGENT_DRAFT_GENERATE_ACTION_ID ? 240_000 : 30_000);
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), connectorTimeoutMs);
	input.signal?.addEventListener("abort", () => controller.abort(), {
		once: true,
	});
	let connectorResponse: ReturnType<
		typeof connectorDraftRunResponseV1Schema.parse
	>;
	try {
		const response = await fetchConnectorDraftRun({
			endpointUrl,
			endpointAddress,
			token,
			request,
			signal: controller.signal,
			timeoutMs: connectorTimeoutMs,
		});
		if (!response.ok) {
			throw new Error(
				`connector.draft_run job ${job.id}: connector responded ${response.status}`,
			);
		}
		connectorResponse = connectorDraftRunResponseV1Schema.parse(
			await response.json(),
		);
	} finally {
		clearTimeout(timeout);
	}

	if (connectorResponse.connectorId !== payload.connectorId) {
		throw new Error(
			`connector.draft_run job ${job.id}: response connectorId mismatch`,
		);
	}
	if (connectorResponse.runId !== payload.connectorRunId) {
		throw new Error(
			`connector.draft_run job ${job.id}: response runId mismatch`,
		);
	}
	if (input.signal?.aborted) {
		throw new Error(
			`connector.draft_run job ${job.id}: aborted before persistence`,
		);
	}

	const result = await recordConnectorDraftRunInSupabase(admin, {
		workspaceId: job.workspaceId,
		conversationId: payload.conversationId,
		inboundMessageId: payload.inboundMessageId,
		connectorId: payload.connectorId,
		connectorRunId: payload.connectorRunId,
		connectorVersion: DEFAULT_CONNECTOR_DRAFT_RUN_VERSION,
		response: connectorResponse,
		latencyMs: Date.now() - started,
	});

	// BORD-738: the run reached a successful terminal state — tell the inbox so
	// it can retire the in-flight affordance immediately. Best-effort.
	// Soft-end (PR B): carry the bounded terminal shape so the inbox can paint a
	// quiet `no_reply` differently from an amber `human_review` without a
	// follow-up query. Derived from the persistence result + the parsed connector
	// response only — no draft body or customer text.
	await broadcastConnectorDraftRunOutcome(job.workspaceId, {
		runId: payload.connectorRunId,
		conversationId: payload.conversationId,
		inboundMessageId: payload.inboundMessageId,
		status: "completed",
		...(connectorResponse.status === "draft_created" ||
		connectorResponse.status === "human_review" ||
		connectorResponse.status === "no_reply"
			? { connectorStatus: connectorResponse.status }
			: {}),
		route: result.route,
		action: result.action,
		...(connectorResponse.noReply?.reason
			? { noReplyReason: connectorResponse.noReply.reason }
			: {}),
	});

	return {
		jobType: job.jobType,
		summary: `connector.draft_run ${result.action} connector=${payload.connectorId} inbound=${payload.inboundMessageId} draft=${result.draftId ?? "none"}`,
	};
};
