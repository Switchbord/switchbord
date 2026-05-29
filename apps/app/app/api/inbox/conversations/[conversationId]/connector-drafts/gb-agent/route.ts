import { createHash, randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { auth } from "@repo/auth/server";
import {
	getConversationById,
	getGbAgentAccessDecision,
	getSettingsOverview,
	queueOutboxJob,
} from "@repo/database";
import type { Conversation, Message } from "@repo/domain";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

export const runtime = "nodejs";

const GB_AGENT_CONNECTOR_ID = "gb-customer-agent" as const;
const CONNECTOR_DRAFT_RUN_JOB_TYPE = "connector.draft_run" as const;
const CONNECTOR_DRAFT_RUN_ACTION_ID = "draft.run" as const;
const CONNECTOR_DRAFT_RUN_PRIORITY = 50;
const CONNECTOR_DRAFT_RUN_MAX_ATTEMPTS = 3;
const GB_AGENT_DRAFT_MODE = "draft_reply" as const;
const MODE_ALLOWED_ACTIONS: Record<
	typeof GB_AGENT_DRAFT_MODE,
	["draft_reply"]
> = {
	draft_reply: ["draft_reply"],
};
const MAX_IDENTIFIER_LENGTH = 200;
const MAX_MESSAGE_BODY_LENGTH = 4096;
const MAX_OPERATOR_INSTRUCTIONS_LENGTH = 2000;

const triggerBodySchema = z
	.object({
		inboundMessageId: z.string().trim().min(1).max(MAX_IDENTIFIER_LENGTH),
		mode: z
			.literal(GB_AGENT_DRAFT_MODE)
			.optional()
			.default(GB_AGENT_DRAFT_MODE),
		operatorInstructions: z
			.string()
			.trim()
			.min(1)
			.max(MAX_OPERATOR_INSTRUCTIONS_LENGTH)
			.optional(),
	})
	.strict();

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

interface RouteContext {
	readonly params: Promise<{
		readonly conversationId: string;
	}>;
}

type ConnectorDraftRunPayload = {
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
		allowedActions: ["draft_reply"];
		operatorInstructions?: string;
	};
	mode: typeof GB_AGENT_DRAFT_MODE;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
	Boolean(value && typeof value === "object" && !Array.isArray(value));

const optionalTrimmedString = (value: unknown, maxLength = 200) => {
	if (typeof value !== "string") return undefined;
	const normalized = value.trim();
	if (!normalized) return undefined;
	return normalized.slice(0, maxLength);
};

const validateIdentifier = (value: string, label: string) => {
	const normalized = value.trim();
	if (!normalized || normalized.length > MAX_IDENTIFIER_LENGTH) {
		throw new Error(`invalid_${label}`);
	}
	return normalized;
};

const parseJsonBody = async (request: Request) => {
	try {
		return await request.json();
	} catch {
		throw new Error("invalid_json");
	}
};

const resolveInboxAccess = async (request: Request) => {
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

const parseTrustedEndpointUrl = (value: string) => {
	try {
		const url = new URL(value);
		if (url.protocol !== "https:" || !url.hostname) return null;
		if (url.username || url.password || url.search || url.hash) return null;
		if (url.pathname !== "/api/agent/draft-run") return null;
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

const assertPublicEndpointHost = async (endpointUrl: URL) => {
	const hostname = normalizeIpHost(endpointUrl.hostname);
	if (isIP(hostname)) {
		if (isPrivateIpAddress(hostname)) throw new Error("unsafe_endpoint");
		return;
	}
	const results = await lookup(hostname, { all: true, verbatim: true });
	if (
		results.length === 0 ||
		results.some((result) => isPrivateIpAddress(result.address))
	) {
		throw new Error("unsafe_endpoint");
	}
};

const getConfiguredGbAgentIntegration = async (workspaceId: string) => {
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

const isMaskedPhone = (value: string | undefined) =>
	value === undefined ||
	(/[*•xX]/.test(value) && value.replace(/\D/g, "").length <= 6);

const pickRedactedPhone = (contact: Conversation["contact"]) => {
	const rawContact = contact as unknown as Record<string, unknown>;
	for (const candidate of [
		rawContact.phoneE164Redacted,
		rawContact.phoneNumber,
		rawContact.phoneE164,
	]) {
		const value = optionalTrimmedString(candidate, 32);
		if (value && isMaskedPhone(value)) return value;
	}
	return undefined;
};

const isPhoneLikeDisplayValue = (value: string | undefined) => {
	if (!value) return false;
	const digits = value.replace(/\D/g, "");
	return digits.length >= 7 || (/[*•xX+]/.test(value) && digits.length >= 3);
};

const buildContactContext = (conversation: Conversation) => {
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
	return {
		id: contact.id,
		...(displayName ? { displayName } : {}),
		...(phoneE164Redacted ? { phoneE164Redacted } : {}),
		...(locale ? { locale } : {}),
	};
};

const normalizeMessageCreatedAt = (message: Message) => {
	if (typeof message.createdAt === "string" && message.createdAt.trim()) {
		return message.createdAt;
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
	return summary ? summary.slice(0, 1000) : undefined;
};

const buildMessageContext = (message: Message) => ({
	id: message.id,
	direction: message.direction,
	body: message.body.slice(0, MAX_MESSAGE_BODY_LENGTH),
	createdAt: normalizeMessageCreatedAt(message),
	...(optionalTrimmedString(message.templateName, 200)
		? { templateName: optionalTrimmedString(message.templateName, 200) }
		: {}),
	...(summarizeMedia(message) ? { mediaSummary: summarizeMedia(message) } : {}),
});

const buildPayload = (input: {
	readonly conversation: Conversation;
	readonly inboundMessage: Message;
	readonly endpointUrl: URL;
	readonly operatorInstructions?: string;
	readonly mode: typeof GB_AGENT_DRAFT_MODE;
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
		contact: buildContactContext(conversation),
		messages: [buildMessageContext(inboundMessage)],
		context: {
			...(campaignId ? { campaignId } : {}),
			...(campaignRecipientId ? { campaignRecipientId } : {}),
			allowedActions: MODE_ALLOWED_ACTIONS[mode],
			...(operatorInstructions ? { operatorInstructions } : {}),
		},
		mode,
	};
};

const isDuplicateQueueError = (error: unknown) => {
	if (!isRecord(error)) return false;
	const code = error.code;
	const message = error.message;
	return (
		code === "23505" ||
		(typeof message === "string" &&
			(message.includes("duplicate key") || message.includes("dedupe")))
	);
};

export const POST = async (request: Request, context: RouteContext) => {
	try {
		const { userId, workspaceId } = await resolveInboxAccess(request);
		const { conversationId } = await context.params;
		const normalizedConversationId = validateIdentifier(
			conversationId,
			"conversation_id",
		);
		const body = triggerBodySchema.safeParse(await parseJsonBody(request));

		if (!body.success) {
			return NextResponse.json({ error: "invalid_payload" }, { status: 400 });
		}

		const accessDecision = await getGbAgentAccessDecision({
			workspaceId,
			userId,
			mode: body.data.mode,
		});
		if (!accessDecision.allowed) {
			return NextResponse.json(
				{ error: "gb_agent_access_denied", reason: accessDecision.reason },
				{ status: 403 },
			);
		}

		const integration = await getConfiguredGbAgentIntegration(workspaceId);
		if (!integration) {
			return NextResponse.json(
				{ error: "gb_agent_connector_not_configured" },
				{ status: 409 },
			);
		}

		const endpointUrl = parseTrustedEndpointUrl(integration.endpointUrl);
		if (!endpointUrl) {
			return NextResponse.json(
				{ error: "gb_agent_connector_endpoint_unsafe" },
				{ status: 409 },
			);
		}
		try {
			await assertPublicEndpointHost(endpointUrl);
		} catch {
			return NextResponse.json(
				{ error: "gb_agent_connector_endpoint_unsafe" },
				{ status: 409 },
			);
		}

		const conversation = await getConversationById(
			normalizedConversationId,
			workspaceId,
		);
		if (!conversation) {
			return NextResponse.json(
				{ error: "conversation_not_found" },
				{ status: 404 },
			);
		}

		const inboundMessage = conversation.messages.find(
			(message) =>
				message.id === body.data.inboundMessageId &&
				message.direction === "inbound",
		);
		if (!inboundMessage) {
			return NextResponse.json(
				{ error: "inbound_message_not_found" },
				{ status: 404 },
			);
		}

		const dedupeKey = `connector-draft-run:${createHash("sha256")
			.update(
				JSON.stringify([
					workspaceId,
					normalizedConversationId,
					body.data.inboundMessageId,
					GB_AGENT_CONNECTOR_ID,
					body.data.mode,
				]),
			)
			.digest("hex")}`;
		const job = await queueOutboxJob({
			workspaceId,
			jobType: CONNECTOR_DRAFT_RUN_JOB_TYPE,
			priority: CONNECTOR_DRAFT_RUN_PRIORITY,
			maxAttempts: CONNECTOR_DRAFT_RUN_MAX_ATTEMPTS,
			dedupeKey,
			payload: buildPayload({
				conversation,
				inboundMessage,
				endpointUrl,
				mode: body.data.mode,
				operatorInstructions: body.data.operatorInstructions,
			}),
		});

		return NextResponse.json(
			{
				ok: true,
				jobId: job.id,
				connectorId: GB_AGENT_CONNECTOR_ID,
				conversationId: normalizedConversationId,
				inboundMessageId: body.data.inboundMessageId,
				mode: body.data.mode,
			},
			{ status: 201 },
		);
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		if (error instanceof Error && error.message === "invalid_json") {
			return NextResponse.json({ error: "invalid_json" }, { status: 400 });
		}
		if (error instanceof Error && error.message === "invalid_conversation_id") {
			return NextResponse.json(
				{ error: "invalid_conversation_id" },
				{ status: 400 },
			);
		}
		if (isDuplicateQueueError(error)) {
			return NextResponse.json(
				{ error: "connector_draft_run_already_queued" },
				{ status: 409 },
			);
		}
		console.error("[gb-agent-draft-run-enqueue] Error:", error);
		captureException(error);
		return NextResponse.json(
			{ error: "gb_agent_connector_enqueue_failed" },
			{ status: 500 },
		);
	}
};
