// ─────────────────────────────────────────────────────────────────────────────
// Shared GB-Agent connector payload builders (BORD-853).
//
// SINGLE source of truth for the bounded connector CONTEXT that gets
// sent to GBCA. Both the manual app path (apps/app/lib/gb-agent-connector-request
// buildPayload) and the proactive worker path (apps/worker/src/proactive-draft-
// runtime buildProactivePayload) import from here so the two can never diverge —
// that divergence was exactly the gap BORD-853 closes and the lesson BORD-854
// taught (move shared logic into @repo/domain, do not copy-paste it).
//
// Everything here is PURE: it depends only on the domain Conversation / Message
// types and Node-free string/URL primitives. No apps/app-only imports
// (auth, database, operator-access) and no apps/worker-only imports (Supabase
// admin client). The app/worker layers do the data hydration; this module does
// the redaction (when requested) + bounding + shaping.
//
// Redaction / bounding contract (mirrors connectorDraftRunRequestV1Schema):
//  - default queued/proactive paths redact message bodies via redactMessageText
//    (email/phone/token tokens)
//  - Draft-with-me passes message bodies through unredacted so it matches the
//    Copy-chat JSON → GBCA playground workflow operators use for debugging
//  - phone is always available as phoneE164Redacted; Draft-with-me may also pass
//    raw phoneE164 when the domain contact exposes it
//  - body <= MAX_MESSAGE_BODY_LENGTH (4096)
//  - bounded thread <= MAX_CONTEXT_MESSAGES (30)
//  - active-inquiry thread <= MAX_ACTIVE_INQUIRY_MESSAGES (200)
//  - active-inquiry source cards <= MAX_ACTIVE_INQUIRY_SOURCE_CARDS (20)
//  - contact.email omitted under opt-out
// ─────────────────────────────────────────────────────────────────────────────

import type { Conversation, CustomerTravelContext, Message } from "./types";

export const MAX_MESSAGE_BODY_LENGTH = 4096;
export const MAX_CONTEXT_MESSAGES = 30;
export const MAX_ACTIVE_INQUIRY_MESSAGES = 200;
export const MAX_ACTIVE_INQUIRY_TRANSCRIPT_LENGTH = 60_000;
export const MAX_ACTIVE_INQUIRY_SOURCE_CARDS = 20;

export type ConnectorPayloadRedactionMode = "redacted" | "passthrough";

export type ConnectorContextBuildOptions = {
	readonly redactionMode?: ConnectorPayloadRedactionMode;
};

const resolveRedactionMode = (
	options: ConnectorContextBuildOptions | undefined,
): ConnectorPayloadRedactionMode => options?.redactionMode ?? "redacted";

// The Flow-inquiry anchor may only TRIM context clearly older than the live
// engagement. It must never starve the agent: WhatsApp customers fragment a
// single inquiry across many short messages (destination, dates, party size,
// board type on separate lines), so collapsing to just the prompt before a
// Flow response made drafts read as if they had seen only one message. We
// therefore guarantee at least this many recent visible messages reach the
// connector regardless of any Flow boundary.
export const MIN_VISIBLE_CONTEXT_MESSAGES = 12;

// ── Connector context output type ───────────────────────────────────────────
// The shared shape produced by buildConnectorContext: contact + bounded
// messages + the rich context object. Callers wrap it with their own
// connectorRunId / actionId / endpoint / mode envelope.

export type ConnectorContactContext = {
	id: string;
	displayName?: string;
	phoneE164?: string;
	phoneE164Redacted?: string;
	email?: string;
	emailSource?: string;
	emailOptOut?: boolean;
	locale?: string;
};

export type ConnectorMessageContext = {
	id: string;
	direction: "inbound" | "outbound" | "internal";
	body: string;
	createdAt: string;
	templateName?: string;
	mediaSummary?: string;
};

export type ConnectorCampaignSummary = {
	source?: "ad" | "campaign" | "ctwa" | "unknown";
	campaignName?: string;
	adName?: string;
	headline?: string;
	body?: string;
	sourceUrl?: string;
};

export type ConnectorActiveInquiry = {
	version: "switchbord_active_inquiry_v1";
	conversationTimezone?: string;
	latestInboundMessageId?: string;
	startedAtMessageId?: string;
	transcriptText?: string;
	messages?: Array<
		ConnectorMessageContext & {
			senderLabel?: string;
			displayTime?: string;
			flowResponseText?: string;
		}
	>;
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

// ── Flow-response extraction (pure; depends only on Message) ─────────────────
// Moved out of apps/app/lib/inbox-flow-response so the worker can reuse the
// EXACT same redacted Flow-response interpretation the manual path uses. The
// app module now re-exports these to keep its public surface stable.

export type FlowResponseEntry = {
	readonly key: string;
	readonly label: string;
	readonly value: string;
};

const FIELD_LABELS: Record<string, string> = {
	party: "Gruppo",
	people: "Gruppo",
	guests: "Ospiti",
	adults: "Adulti",
	children: "Bambini",
	children_ages: "Età bambini",
	child_ages: "Età bambini",
	dates: "Date",
	date: "Date",
	period: "Periodo",
	destinations: "Destinazioni",
	destination: "Destinazione",
	preferences: "Preferenze",
	preference: "Preferenze",
	budget: "Budget",
	budget_total: "Budget",
	meal_plan: "Trattamento",
	notes: "Note",
	callback: "Richiamare",
	phone: "Telefono",
	email: "Email",
	flow_token: "Flow token",
};

const FLOW_QUESTION_LABELS: Record<string, string> = {
	adult_count: "Quanti adulti?",
	adults: "Quanti adulti?",
	arrival_date: "Data di arrivo",
	budget: "Budget indicativo",
	budget_total: "Budget indicativo",
	callback: "Vuole essere richiamato?",
	date: "Quando vorrebbe partire?",
	dates: "Quando vorrebbe partire?",
	child_ages: "Età dei bambini",
	children: "Bambini",
	children_ages: "Età dei bambini",
	departure_date: "Data di partenza",
	destination: "Dove vorrebbe andare?",
	destinations: "Dove vorrebbe andare?",
	dietary_needs: "Esigenze alimentari",
	email: "Email",
	meal_plan: "Che trattamento preferisce?",
	notes: "Note del cliente",
	party: "In quanti siete? Età bambini/ragazzi?",
	people: "In quanti siete? Età bambini/ragazzi?",
	period: "Quando vorrebbe partire?",
	phone: "Telefono",
	preferences: "Preferenze importanti",
	room_type: "Tipo di camera",
};

const HIDDEN_KEYS = new Set([
	"flow_token",
	"flowToken",
	"screen",
	"screen_id",
	"screenId",
]);

const normalizeKey = (key: string) => key.replace(/[_-]+/g, "").toLowerCase();

const humanizeKey = (key: string) => {
	const mapped = FIELD_LABELS[key];
	if (mapped) return mapped;
	return key
		.replace(/[_-]+/g, " ")
		.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
		.trim()
		.replace(/^./, (char) => char.toUpperCase());
};

const questionForKey = (key: string) => {
	const mapped =
		FLOW_QUESTION_LABELS[key] ?? FLOW_QUESTION_LABELS[normalizeKey(key)];
	if (mapped) return mapped;
	return humanizeKey(key);
};

const stringifyFlowValue = (value: unknown): string | null => {
	if (value === null || value === undefined) return null;
	if (typeof value === "string") {
		const trimmed = value.trim();
		return trimmed.length > 0 ? trimmed : null;
	}
	if (typeof value === "number" || typeof value === "boolean") {
		return String(value);
	}
	if (Array.isArray(value)) {
		const parts = value
			.map((entry) => stringifyFlowValue(entry))
			.filter((entry): entry is string => Boolean(entry));
		return parts.length > 0 ? parts.join(", ") : null;
	}
	if (typeof value === "object") {
		const entries = Object.entries(value as Record<string, unknown>)
			.map(([key, entry]) => {
				const text = stringifyFlowValue(entry);
				return text ? `${questionForKey(key)}: ${text}` : null;
			})
			.filter((entry): entry is string => Boolean(entry));
		return entries.length > 0 ? entries.join(" · ") : null;
	}
	return null;
};

export const getFlowResponseForMessage = (
	message: Message,
): Record<string, unknown> | null => {
	if (message.meta?.replyKind !== "interactive_flow") return null;
	return message.meta.flowResponseRedacted ?? null;
};

export const getFlowResponseEntries = (
	message: Message,
): FlowResponseEntry[] => {
	const response = getFlowResponseForMessage(message);
	if (!response) return [];
	return Object.entries(response).flatMap(([key, value]) => {
		if (HIDDEN_KEYS.has(key)) return [];
		const text = stringifyFlowValue(value);
		return text ? [{ key, label: questionForKey(key), value: text }] : [];
	});
};

export const shouldRenderFlowResponseBubble = (message: Message) =>
	getFlowResponseEntries(message).length > 0;

// ── Generic helpers ─────────────────────────────────────────────────────────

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

export const optionalContactEmail = (value: unknown) => {
	const candidate = optionalTrimmedString(value, 320);
	return candidate && EMAIL_CONTEXT_RE.test(candidate) ? candidate : undefined;
};

const TRAVEL_MAX_STRING = 120;
const TRAVEL_MAX_SERVICES = 12;
const TRAVEL_MAX_QUOTES = 5;
const TRAVEL_MAX_AGES = 16;
const TRAVEL_MAX_DESTINATIONS = 12;
const TRAVEL_MAX_SEASONALITY = 8;
const TRAVEL_MAX_HIGHLIGHTS = 5;
const TRAVEL_MAX_BUDGET_SIGNALS = 8;

const clampNumber = (
	value: unknown,
	options: {
		readonly min: number;
		readonly max: number;
		readonly integer?: boolean;
	},
) => {
	const number = typeof value === "number" ? value : Number(value);
	if (!Number.isFinite(number)) return undefined;
	if (number < options.min || number > options.max) return undefined;
	return options.integer ? Math.trunc(number) : number;
};

const clampNumberArray = (
	value: unknown,
	options: {
		readonly max: number;
		readonly min: number;
		readonly maxVal: number;
		readonly integer?: boolean;
	},
) => {
	if (!Array.isArray(value)) return undefined;
	const out: number[] = [];
	for (const item of value) {
		const number = clampNumber(item, {
			min: options.min,
			max: options.maxVal,
			integer: options.integer,
		});
		if (number !== undefined) out.push(number);
		if (out.length >= options.max) break;
	}
	return out.length > 0 ? out : undefined;
};

const compactRecord = <T extends Record<string, unknown>>(
	obj: T,
): T | undefined => {
	const entries = Object.entries(obj).filter(
		([, value]) => value !== undefined,
	);
	return entries.length > 0 ? (Object.fromEntries(entries) as T) : undefined;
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

const TAX_CODE_PATTERN =
	/\b[A-Z]{6}[0-9]{2}[A-Z][0-9]{2}[A-Z][0-9]{3}[A-Z]\b/gi;
const ADDRESS_PATTERN =
	/\b(?:via|viale|vicolo|piazza|corso|strada|indirizzo|address)\b[^.;\n]{0,80}\d[^.;\n]*/gi;
const PERSON_NAME_PAIR_PATTERN =
	/\b\p{Lu}[\p{Ll}'’`-]{2,}\s+\p{Lu}[\p{Ll}'’`-]{2,}\b/gu;

const redactTravelScalar = (value: unknown, maxLength: number) => {
	const text = optionalTrimmedString(value, maxLength);
	if (!text) return undefined;
	return (
		redactMessageText(text)
			.replace(TAX_CODE_PATTERN, "[redacted-tax-code]")
			.replace(ADDRESS_PATTERN, "[redacted-address]")
			.trim()
			.slice(0, maxLength) || undefined
	);
};

const redactTravelFreeText = (value: unknown, maxLength: number) => {
	const text = redactTravelScalar(value, maxLength);
	if (!text) return undefined;
	return (
		text.replace(PERSON_NAME_PAIR_PATTERN, "[redacted-name]").trim() ||
		undefined
	);
};

const clampTravelScalarArray = (
	value: unknown,
	options: { readonly max: number; readonly maxLen?: number },
) => {
	if (!Array.isArray(value)) return undefined;
	const out: string[] = [];
	for (const item of value) {
		const cleaned = redactTravelScalar(
			item,
			options.maxLen ?? TRAVEL_MAX_STRING,
		);
		if (cleaned && !out.includes(cleaned)) out.push(cleaned);
		if (out.length >= options.max) break;
	}
	return out.length > 0 ? out : undefined;
};

const clampTravelFreeTextArray = (
	value: unknown,
	options: { readonly max: number; readonly maxLen?: number },
) => {
	if (!Array.isArray(value)) return undefined;
	const out: string[] = [];
	for (const item of value) {
		const cleaned = redactTravelFreeText(
			item,
			options.maxLen ?? TRAVEL_MAX_STRING,
		);
		if (cleaned && !out.includes(cleaned)) out.push(cleaned);
		if (out.length >= options.max) break;
	}
	return out.length > 0 ? out : undefined;
};

type ConnectorCustomerTravelContext = {
	readonly version: "gb_travel_context_v1";
	readonly promptSummary?: string;
	readonly operatorHighlights?: string[];
	readonly party?: {
		readonly typicalPaxCount?: number;
		readonly adultsCount?: number;
		readonly childrenCount?: number;
		readonly childrenAges?: number[];
	};
	readonly preferences?: {
		readonly flowDestinations?: string[];
		readonly flowNotes?: string;
		readonly confirmedDestinations?: string[];
		readonly quotedDestinations?: string[];
		readonly historicalDestinations?: string[];
		readonly preferredMonths?: number[];
		readonly seasonality?: string[];
	};
	readonly history?: {
		readonly lastConfirmedTrip?: {
			readonly destination?: string;
			readonly departureDate?: string;
			readonly returnDate?: string;
			readonly paxCount?: number;
			readonly pricePerPax?: number;
			readonly services?: string[];
			readonly statusName?: string;
		};
		readonly recentQuotes?: {
			readonly destination?: string;
			readonly departureDate?: string;
			readonly returnDate?: string;
			readonly paxCount?: number;
			readonly pricePerPax?: number;
			readonly services?: string[];
			readonly statusName?: string;
		}[];
	};
	readonly commercial?: {
		readonly avgConfirmedPerPax?: number;
		readonly lastPerPax?: number;
		readonly budgetSignals?: string[];
	};
};

const sanitizeTravelTrip = (trip: unknown) => {
	if (!isRecord(trip)) return undefined;
	return compactRecord({
		destination: redactTravelScalar(trip.destination, TRAVEL_MAX_STRING),
		departureDate: optionalIsoDateString(trip.departureDate),
		returnDate: optionalIsoDateString(trip.returnDate),
		paxCount: clampNumber(trip.paxCount, { min: 0, max: 64, integer: true }),
		pricePerPax: clampNumber(trip.pricePerPax, { min: 0, max: 1_000_000 }),
		services: clampTravelScalarArray(trip.services, {
			max: TRAVEL_MAX_SERVICES,
		}),
		statusName: redactTravelScalar(trip.statusName, 80),
	});
};

export const buildCustomerTravelContext = (
	travel: CustomerTravelContext | undefined | null,
): ConnectorCustomerTravelContext | undefined => {
	if (!isRecord(travel)) return undefined;

	const party = isRecord(travel.party)
		? compactRecord({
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
		? compactRecord({
				flowDestinations: clampTravelScalarArray(
					travel.preferences.flowDestinations,
					{ max: TRAVEL_MAX_DESTINATIONS },
				),
				flowNotes: redactTravelFreeText(travel.preferences.flowNotes, 1000),
				confirmedDestinations: clampTravelScalarArray(
					travel.preferences.confirmedDestinations,
					{ max: TRAVEL_MAX_DESTINATIONS },
				),
				quotedDestinations: clampTravelScalarArray(
					travel.preferences.quotedDestinations,
					{ max: TRAVEL_MAX_DESTINATIONS },
				),
				historicalDestinations: clampTravelScalarArray(
					travel.preferences.historicalDestinations,
					{ max: TRAVEL_MAX_DESTINATIONS },
				),
				preferredMonths: clampNumberArray(travel.preferences.preferredMonths, {
					max: 12,
					min: 1,
					maxVal: 12,
					integer: true,
				}),
				seasonality: clampTravelScalarArray(travel.preferences.seasonality, {
					max: TRAVEL_MAX_SEASONALITY,
					maxLen: 40,
				}),
			})
		: undefined;

	const recentQuotes = Array.isArray(travel.history?.recentQuotes)
		? travel.history.recentQuotes
				.slice(0, TRAVEL_MAX_QUOTES)
				.map(sanitizeTravelTrip)
				.filter((trip): trip is NonNullable<typeof trip> => Boolean(trip))
		: undefined;
	const history = isRecord(travel.history)
		? compactRecord({
				lastConfirmedTrip: sanitizeTravelTrip(travel.history.lastConfirmedTrip),
				recentQuotes:
					recentQuotes && recentQuotes.length > 0 ? recentQuotes : undefined,
			})
		: undefined;

	const commercial = isRecord(travel.commercial)
		? compactRecord({
				avgConfirmedPerPax: clampNumber(travel.commercial.avgConfirmedPerPax, {
					min: 0,
					max: 1_000_000,
				}),
				lastPerPax: clampNumber(travel.commercial.lastPerPax, {
					min: 0,
					max: 1_000_000,
				}),
				budgetSignals: clampTravelScalarArray(travel.commercial.budgetSignals, {
					max: TRAVEL_MAX_BUDGET_SIGNALS,
					maxLen: 80,
				}),
			})
		: undefined;

	const sanitized = compactRecord({
		party,
		preferences,
		history,
		commercial,
		operatorHighlights: clampTravelFreeTextArray(travel.operatorHighlights, {
			max: TRAVEL_MAX_HIGHLIGHTS,
			maxLen: 240,
		}),
		promptSummary: redactTravelFreeText(travel.promptSummary, 1500),
	});
	if (!sanitized) return undefined;
	return { version: "gb_travel_context_v1", ...sanitized };
};

const extractEmailTokens = (value: string) =>
	Array.from(value.matchAll(EMAIL_TOKEN_RE), (match) =>
		match[0].replace(/[.,;:!?]+$/g, ""),
	).flatMap((candidate) => {
		const email = optionalContactEmail(candidate);
		return email ? [email] : [];
	});

// ── Contact / phone / email ─────────────────────────────────────────────────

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

const contactPhoneCandidates = (contact: Conversation["contact"]) => {
	const rawContact = contact as unknown as Record<string, unknown>;
	return [
		rawContact.phoneE164,
		rawContact.phone_e164,
		rawContact.phoneNumber,
		rawContact.phone,
		rawContact.phoneE164Redacted,
	];
};

const pickRedactedPhone = (contact: Conversation["contact"]) => {
	for (const candidate of contactPhoneCandidates(contact)) {
		const value = redactPhoneE164(optionalTrimmedString(candidate, 64));
		if (value) return value;
	}
	return undefined;
};

const pickRawPhoneE164 = (contact: Conversation["contact"]) => {
	for (const candidate of contactPhoneCandidates(contact)) {
		const value = optionalTrimmedString(candidate, 64);
		if (!value || /[*•xX]/.test(value)) continue;
		const digits = value.replace(/\D/g, "");
		if (digits.length < 7 || digits.length > 15) continue;
		return `+${digits}`;
	}
	return undefined;
};

// Email opt-out predicate (shared): omit contact.email when the subscriber is
// unsubscribed/blocked, consent is opted_out, or an explicit opt-out flag is
// set. Both column-name conventions (camelCase + snake_case) are honored so
// the worker's raw Supabase rows and the app's domain contact both work.
export const hasContactEmailOptOut = (contact: Conversation["contact"]) => {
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

export const buildContactContext = (
	conversation: Conversation,
	inboundMessage: Message,
	options?: ConnectorContextBuildOptions,
): ConnectorContactContext => {
	const redactionMode = resolveRedactionMode(options);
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
	const phoneE164 =
		redactionMode === "passthrough" ? pickRawPhoneE164(contact) : undefined;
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
		...(phoneE164 ? { phoneE164 } : {}),
		...(phoneE164Redacted ? { phoneE164Redacted } : {}),
		...(email && emailSource ? { email, emailSource } : {}),
		...(emailOptOut ? { emailOptOut: true } : {}),
		...(locale ? { locale } : {}),
	};
};

// ── Message bodies + redaction ──────────────────────────────────────────────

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

const SENSITIVE_EMAIL_PATTERN = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const SENSITIVE_PHONE_PATTERN =
	/(^|[^a-z0-9-])(\+?\d[\d\s().-]{7,}\d)(?![a-z0-9-])/gi;
const SENSITIVE_TOKEN_PATTERN =
	/\b(?:access[_-]?token|api[_-]?key|client[_-]?secret|flow[_-]?token|secret|password|passwd)\s*[=:]\s*[^\s&]+/gi;

const hasSensitiveText = (value: string) => {
	const patterns = [
		SENSITIVE_EMAIL_PATTERN,
		SENSITIVE_PHONE_PATTERN,
		SENSITIVE_TOKEN_PATTERN,
		TAX_CODE_PATTERN,
		ADDRESS_PATTERN,
	];
	return patterns.some((pattern) => {
		pattern.lastIndex = 0;
		const matched = pattern.test(value);
		pattern.lastIndex = 0;
		return matched;
	});
};

// Canonical gbviaggi.it checkout-link slugs (host gbviaggi.it, path /book/<slug>)
// carry phone-shaped date/occupancy digit runs (e.g. .../book/porto-rhoca-19-26-7-26-2ad-1chd-10-4531)
// that would otherwise be corrupted by SENSITIVE_PHONE_PATTERN. Corrupting such a
// URL trips GBCA's checkout-link safety guard and forces human_review. We mask
// canonical /book URLs before running the sensitive-pattern replacements, then
// restore them byte-for-byte afterwards.
const CANONICAL_BOOK_URL_PATTERN =
	/(?:https?:\/\/)?(?:www\.)?gbviaggi\.it\/book\/[a-z0-9][a-z0-9-]*/gi;
// NUL delimiter for the mask placeholder — chosen because it cannot appear in
// message text and cannot match any sensitive pattern.
const BOOK_URL_PLACEHOLDER_DELIMITER = "\u0000";

export const redactMessageText = (value: string) => {
	const preservedBookUrls: string[] = [];
	CANONICAL_BOOK_URL_PATTERN.lastIndex = 0;
	const masked = value.replace(CANONICAL_BOOK_URL_PATTERN, (match) => {
		const index = preservedBookUrls.length;
		preservedBookUrls.push(match);
		return `${BOOK_URL_PLACEHOLDER_DELIMITER}BOOKURL${index}${BOOK_URL_PLACEHOLDER_DELIMITER}`;
	});

	const redacted = masked
		.replace(SENSITIVE_TOKEN_PATTERN, "[redacted-token]")
		.replace(SENSITIVE_EMAIL_PATTERN, "[redacted-email]")
		.replace(TAX_CODE_PATTERN, "[redacted-tax-code]")
		.replace(ADDRESS_PATTERN, "[redacted-address]")
		.replace(
			SENSITIVE_PHONE_PATTERN,
			(_match, prefix: string) => `${prefix}[redacted-phone]`,
		);

	if (preservedBookUrls.length === 0) return redacted;
	return preservedBookUrls.reduce(
		(text, url, index) =>
			text.replaceAll(
				`${BOOK_URL_PLACEHOLDER_DELIMITER}BOOKURL${index}${BOOK_URL_PLACEHOLDER_DELIMITER}`,
				url,
			),
		redacted,
	);
};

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

const maybeRedactText = (
	value: string,
	redactionMode: ConnectorPayloadRedactionMode,
) => (redactionMode === "passthrough" ? value : redactMessageText(value));

const buildConnectorMessageBody = (
	message: Message,
	redactionMode: ConnectorPayloadRedactionMode,
) => {
	const baseBody = maybeRedactText(message.body, redactionMode).trim();
	const flowText = buildFlowResponseText(message);
	const combined = flowText
		? `${baseBody && baseBody !== "Sent" ? `${baseBody}\n\n` : ""}${flowText}`
		: baseBody;
	return maybeRedactText(combined, redactionMode).slice(
		0,
		MAX_MESSAGE_BODY_LENGTH,
	);
};

const safeSummaryText = (
	value: unknown,
	maxLength: number,
	redactionMode: ConnectorPayloadRedactionMode = "redacted",
) =>
	maybeRedactText(optionalTrimmedString(value, maxLength) ?? "", redactionMode)
		.trim()
		.slice(0, maxLength) || undefined;

const safePublicUrl = (value: unknown) => {
	const candidate = optionalTrimmedString(value, 1000);
	if (!candidate || hasSensitiveText(candidate)) {
		return undefined;
	}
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

export const buildCampaignSummary = (
	conversation: Conversation,
	inboundMessage: Message,
	options?: ConnectorContextBuildOptions,
): ConnectorCampaignSummary | undefined => {
	const redactionMode = resolveRedactionMode(options);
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
		...(safeSummaryText(
			source?.metaCampaignName ?? campaign?.name,
			200,
			redactionMode,
		)
			? {
					campaignName: safeSummaryText(
						source?.metaCampaignName ?? campaign?.name,
						200,
						redactionMode,
					),
				}
			: {}),
		...(safeSummaryText(source?.metaAdName, 200, redactionMode)
			? { adName: safeSummaryText(source?.metaAdName, 200, redactionMode) }
			: {}),
		...(safeSummaryText(source?.headline, 300, redactionMode)
			? { headline: safeSummaryText(source?.headline, 300, redactionMode) }
			: {}),
		...(safeSummaryText(sourceBodyText(source), 1000, redactionMode)
			? { body: safeSummaryText(sourceBodyText(source), 1000, redactionMode) }
			: {}),
		...(safePublicUrl(source?.sourceUrl)
			? { sourceUrl: safePublicUrl(source?.sourceUrl) }
			: {}),
	};
	return Object.keys(summary).length > 0 ? summary : undefined;
};

const buildMessageContext = (
	message: Message,
	redactionMode: ConnectorPayloadRedactionMode,
): ConnectorMessageContext => {
	const mediaSummary = summarizeMedia(message);
	return {
		id: message.id,
		direction: message.direction,
		body: buildConnectorMessageBody(message, redactionMode),
		createdAt: normalizeMessageCreatedAt(message),
		...(optionalTrimmedString(message.templateName, 200)
			? { templateName: optionalTrimmedString(message.templateName, 200) }
			: {}),
		...(mediaSummary
			? {
					mediaSummary: maybeRedactText(mediaSummary, redactionMode).slice(
						0,
						1000,
					),
				}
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
	redactionMode: ConnectorPayloadRedactionMode = "redacted",
) => {
	if (!source) return undefined;
	const card = {
		...(source.sourceType
			? { type: activeInquirySourceType(source.sourceType, fallback) }
			: { type: fallback }),
		...(safeSummaryText(source.headline, 300, redactionMode)
			? { headline: safeSummaryText(source.headline, 300, redactionMode) }
			: {}),
		...(safeSummaryText(sourceBodyText(source), 4000, redactionMode)
			? {
					body: safeSummaryText(sourceBodyText(source), 4000, redactionMode),
				}
			: {}),
		...(safePublicUrl(source.sourceUrl)
			? { sourceUrl: safePublicUrl(source.sourceUrl) }
			: {}),
		...(safeSummaryText(source.sourceId, 200, redactionMode)
			? { sourceId: safeSummaryText(source.sourceId, 200, redactionMode) }
			: {}),
		...(safeSummaryText(source.sourceType, 120, redactionMode)
			? {
					sourceTypeRaw: safeSummaryText(source.sourceType, 120, redactionMode),
				}
			: {}),
		...(safeSummaryText(source.metaCampaignName, 200, redactionMode)
			? {
					campaignName: safeSummaryText(
						source.metaCampaignName,
						200,
						redactionMode,
					),
				}
			: {}),
		...(safeSummaryText(source.metaAdName, 200, redactionMode)
			? { adName: safeSummaryText(source.metaAdName, 200, redactionMode) }
			: {}),
		...(safeSummaryText(source.metaAdsetName, 200, redactionMode)
			? { adsetName: safeSummaryText(source.metaAdsetName, 200, redactionMode) }
			: {}),
		...(safeSummaryText(source.creativeName, 200, redactionMode)
			? {
					creativeName: safeSummaryText(
						source.creativeName,
						200,
						redactionMode,
					),
				}
			: {}),
		...(safeSummaryText(source.utmCampaign, 200, redactionMode)
			? { utmCampaign: safeSummaryText(source.utmCampaign, 200, redactionMode) }
			: {}),
		...(safeSummaryText(source.utmContent, 200, redactionMode)
			? { utmContent: safeSummaryText(source.utmContent, 200, redactionMode) }
			: {}),
		...(safeSummaryText(source.enrichmentError, 200, redactionMode)
			? {
					enrichmentError: safeSummaryText(
						source.enrichmentError,
						200,
						redactionMode,
					),
				}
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
	campaignSummary: ConnectorCampaignSummary | undefined,
	redactionMode: ConnectorPayloadRedactionMode = "redacted",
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
		activeInquirySourceCard(attributionSource, "unknown", redactionMode),
		activeInquirySourceCard(referral, "unknown", redactionMode),
		activeInquirySourceCard(campaignSource, "campaign", redactionMode),
	].filter((card): card is NonNullable<typeof card> => Boolean(card));
	return cards.slice(0, MAX_ACTIVE_INQUIRY_SOURCE_CARDS);
};

const buildActiveInquiryMessageContext = (
	message: Message,
	redactionMode: ConnectorPayloadRedactionMode,
) => {
	const base = buildMessageContext(message, redactionMode);
	const senderLabel = optionalTrimmedString(message.authorLabel, 120);
	const flowResponseText = buildFlowResponseText(message);
	return {
		...base,
		...(senderLabel && !isPhoneLikeDisplayValue(senderLabel)
			? { senderLabel }
			: {}),
		...(flowResponseText
			? {
					flowResponseText: maybeRedactText(
						flowResponseText,
						redactionMode,
					).slice(0, 2000),
				}
			: {}),
	};
};

const buildFullVisibleThreadContext = (
	conversation: Conversation,
	inboundMessage: Message,
	redactionMode: ConnectorPayloadRedactionMode,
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
		.map((message) => buildActiveInquiryMessageContext(message, redactionMode));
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

export const buildActiveInquiryContext = (
	conversation: Conversation,
	inboundMessage: Message,
	campaignSummary: ConnectorCampaignSummary | undefined,
	options?: ConnectorContextBuildOptions,
): ConnectorActiveInquiry => {
	const redactionMode = resolveRedactionMode(options);
	const messages = buildFullVisibleThreadContext(
		conversation,
		inboundMessage,
		redactionMode,
	);
	const sourceCards = activeInquirySourceCards(
		conversation,
		inboundMessage,
		campaignSummary,
		redactionMode,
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

export const buildBoundedThreadContext = (
	conversation: Conversation,
	inboundMessage: Message,
	options?: ConnectorContextBuildOptions,
): ConnectorMessageContext[] => {
	const redactionMode = resolveRedactionMode(options);
	const inboundIndex = conversation.messages.findIndex(
		(message) => message.id === inboundMessage.id,
	);
	if (inboundIndex < 0) {
		return [buildMessageContext(inboundMessage, redactionMode)];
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
	return withInbound
		.slice(-MAX_CONTEXT_MESSAGES)
		.map((message) => buildMessageContext(message, redactionMode));
};

// ── Top-level shared context builder ─────────────────────────────────────────
// Produces the contact + bounded messages + the rich context fields shared by
// BOTH the manual (app) and proactive (worker) connector payloads. Callers add
// their own envelope (connectorRunId, actionId, endpoint, mode) and any
// app-only context fields (operatorInstructions, customerTravelContext).

export type SharedConnectorContext = {
	readonly contact: ConnectorContactContext;
	readonly messages: ConnectorMessageContext[];
	readonly locale?: string;
	readonly campaignSummary?: ConnectorCampaignSummary;
	readonly activeInquiry: ConnectorActiveInquiry;
};

export const buildSharedConnectorContext = (
	input: {
		readonly conversation: Conversation;
		readonly inboundMessage: Message;
	},
	options?: ConnectorContextBuildOptions,
): SharedConnectorContext => {
	const { conversation, inboundMessage } = input;
	const locale = optionalTrimmedString(conversation.contact.locale, 20);
	const campaignSummary = buildCampaignSummary(
		conversation,
		inboundMessage,
		options,
	);
	const activeInquiry = buildActiveInquiryContext(
		conversation,
		inboundMessage,
		campaignSummary,
		options,
	);
	return {
		contact: buildContactContext(conversation, inboundMessage, options),
		messages: buildBoundedThreadContext(conversation, inboundMessage, options),
		...(locale ? { locale } : {}),
		...(campaignSummary ? { campaignSummary } : {}),
		activeInquiry,
	};
};

export type { CustomerTravelContext };
