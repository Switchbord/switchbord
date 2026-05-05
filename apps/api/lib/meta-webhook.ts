import {
	createHash,
	createHmac,
	randomUUID,
	timingSafeEqual,
} from "node:crypto";
import {
	OUTBOX_PRIORITY,
	queueOutboxJob,
	recordWebhookEvent,
	resolveWorkspaceByPhoneNumberId,
	resolveWorkspaceByVerifyToken,
	resolveWorkspaceByWabaId,
	resolveWorkspaceSecret,
} from "@repo/database";
import { keys } from "@repo/database/keys";
import {
	summarizeWebhookEnvelope,
	webhookEnvelopeSchema,
} from "@repo/whatsapp";
import { NextResponse } from "next/server";
import { toJson } from "@/lib/json";

const isSelfHosted = () => keys().SELF_HOSTED === "true";

const toBuffer = (value: string) => Buffer.from(value, "utf8");

type MetaWebhookChange = {
	readonly field?: unknown;
	readonly value?: {
		readonly metadata?: { readonly phone_number_id?: string };
	};
};

type MetaWebhookEntry = {
	readonly id?: unknown;
	readonly changes?: readonly MetaWebhookChange[];
};

const extractWebhookEntries = (
	payload: unknown,
): readonly MetaWebhookEntry[] => {
	const entries = (payload as { readonly entry?: unknown })?.entry;
	return Array.isArray(entries) ? (entries as MetaWebhookEntry[]) : [];
};

const uniqueStrings = (values: readonly (string | undefined)[]) =>
	Array.from(
		new Set(values.filter((value): value is string => Boolean(value))),
	);

// BORD-575: Extract a single phone_number_id only when the payload is
// unambiguous. Meta can batch multiple entries/changes; using entry[0]/change[0]
// for the whole delivery can verify/store an event under the wrong channel.
const extractUnambiguousPhoneNumberId = (
	payload: unknown,
): string | undefined => {
	try {
		const ids = uniqueStrings(
			extractWebhookEntries(payload).flatMap((entry) =>
				(entry.changes ?? []).map(
					(change) => change.value?.metadata?.phone_number_id,
				),
			),
		);
		return ids.length === 1 ? ids[0] : undefined;
	} catch {
		return undefined;
	}
};

const TEMPLATE_LIFECYCLE_FIELDS = new Set([
	"message_template_status_update",
	"message_template_quality_update",
	"message_template_components_update",
	"template_category_update",
	"template_correct_category_detection",
]);

const extractTemplateLifecycleWabaId = (
	payload: unknown,
): string | undefined => {
	try {
		for (const entry of extractWebhookEntries(payload)) {
			const changes = Array.isArray(entry.changes) ? entry.changes : [];
			const hasTemplateLifecycleChange = changes.some((change) => {
				if (!change || typeof change !== "object" || Array.isArray(change)) {
					return false;
				}
				return TEMPLATE_LIFECYCLE_FIELDS.has(
					String((change as { field?: unknown }).field ?? ""),
				);
			});
			const wabaId = typeof entry.id === "string" ? entry.id : undefined;
			if (hasTemplateLifecycleChange && wabaId) {
				return wabaId;
			}
		}
	} catch {
		return undefined;
	}
	return undefined;
};

const normalizeHeaders = (headers: Headers): Record<string, string> =>
	Object.fromEntries(headers.entries());

const createBodyHash = (rawBody: string) =>
	createHash("sha256").update(rawBody).digest("hex");

export const isMetaSignatureValid = (
	rawBody: string,
	signatureHeader: string | null,
	secret: string | undefined,
) => {
	if (!signatureHeader || !secret) {
		return false;
	}

	const digest = createHmac("sha256", secret).update(rawBody).digest("hex");
	const expected = `sha256=${digest}`;

	try {
		return timingSafeEqual(toBuffer(signatureHeader), toBuffer(expected));
	} catch {
		return false;
	}
};

/**
 * Meta webhook verification (GET handler).
 *
 * Multi-tenant aware: Meta sends hub.verify_token and we must find which
 * workspace owns it. Two resolution paths:
 *
 * 1. If `?w=WORKSPACE_ID` is in the callback URL, resolve that workspace's
 *    verify token directly (O(1) — preferred).
 * 2. Otherwise, scan all workspace vault entries for a matching verify token
 *    via resolveWorkspaceByVerifyToken (O(n) but handles legacy URLs).
 */
export const verifyMetaWebhookChallenge = async (request: Request) => {
	const url = new URL(request.url);
	const mode = url.searchParams.get("hub.mode");
	const token = url.searchParams.get("hub.verify_token");
	const challenge = url.searchParams.get("hub.challenge");

	if (mode !== "subscribe" || !token || !challenge) {
		return NextResponse.json(
			{ ok: false, error: "missing_parameters" },
			{ status: 400 },
		);
	}

	// Path 1: workspace ID in query param (preferred)
	const workspaceIdHint = url.searchParams.get("w");
	let configuredToken: string | undefined;

	if (workspaceIdHint) {
		configuredToken = await resolveWorkspaceSecret(
			"meta-verify-token",
			workspaceIdHint,
		);
	}

	// Path 2: scan vault by token value (fallback)
	if (!configuredToken) {
		const matchedWorkspaceId = await resolveWorkspaceByVerifyToken(token);
		if (matchedWorkspaceId) {
			configuredToken = await resolveWorkspaceSecret(
				"meta-verify-token",
				matchedWorkspaceId,
			);
		}
	}

	// Path 3: self-hosted env var fallback
	// Only allowed when SELF_HOSTED=true — prevents silent cross-tenant leakage in SaaS.
	if (!configuredToken && isSelfHosted()) {
		configuredToken = process.env.META_WEBHOOK_VERIFY_TOKEN;
	}

	if (token === configuredToken) {
		return new Response(challenge, { status: 200 });
	}

	return NextResponse.json(
		{
			ok: false,
			error: "verification_failed",
		},
		{ status: 400 },
	);
};

export const ingestMetaWebhook = async (
	request: Request,
	source = "meta",
	workspaceId?: string,
	options?: { rawBody?: string },
) => {
	const requestId = randomUUID();
	const traceId = randomUUID(); // BORD-207: correlation ID for the entire pipeline
	// BORD-587: callers that also need to run Arcjet's sensitiveInfo rule read
	// the body up front and pass it via `options.rawBody`. Falling back to
	// `request.text()` keeps this function backwards-compatible with existing
	// callers/tests that pass in a fresh Request.
	const rawBody = options?.rawBody ?? (await request.text());
	const signatureHeader =
		request.headers.get("x-hub-signature-256") ??
		request.headers.get("x-meta-signature");
	const url = new URL(request.url);
	// BORD-298: Pre-resolve workspace for signature validation.
	// If ?w= is absent, attempt to extract phone_number_id from the payload and
	// look up the owning workspace so we can fetch the correct signing secret.
	// This prevents legitimate inbound messages from being rejected as invalid_signature
	// when the webhook URL was registered without the ?w= query parameter.
	let resolvedWorkspaceId =
		workspaceId ?? url.searchParams.get("w") ?? undefined;
	let resolvedWabaId: string | undefined;
	try {
		const quickParse = JSON.parse(rawBody) as unknown;
		const earlyPhoneNumberId = extractUnambiguousPhoneNumberId(quickParse);
		resolvedWabaId = extractTemplateLifecycleWabaId(quickParse);
		if (earlyPhoneNumberId) {
			resolvedWorkspaceId =
				(await resolveWorkspaceByPhoneNumberId(earlyPhoneNumberId)) ??
				resolvedWorkspaceId;
		} else if (resolvedWabaId) {
			resolvedWorkspaceId =
				(await resolveWorkspaceByWabaId(resolvedWabaId)) ?? resolvedWorkspaceId;
		}
	} catch {
		// Non-JSON body — signature will fail below; that's correct behaviour.
	}
	let signatureSecret: string | undefined;
	if (resolvedWorkspaceId) {
		try {
			signatureSecret = await resolveWorkspaceSecret(
				"webhook-signing-secret",
				resolvedWorkspaceId,
			);
		} catch {
			// Secret lookup failed — treat as unsigned (signature will not validate).
			signatureSecret = undefined;
		}
	} else if (isSelfHosted()) {
		signatureSecret = process.env.WEBHOOK_SIGNATURE_SECRET;
	}
	const signatureValid = isMetaSignatureValid(
		rawBody,
		signatureHeader,
		signatureSecret,
	);
	const normalizedHeaders = normalizeHeaders(request.headers);
	const deliveryId =
		request.headers.get("x-meta-delivery-id") ??
		request.headers.get("x-hub-delivery-id") ??
		undefined;
	const bodyHash = createBodyHash(rawBody);

	let parsedBody: unknown = null;
	try {
		parsedBody = JSON.parse(rawBody) as unknown;
	} catch {
		const event = await recordWebhookEvent({
			source,
			topic: "invalid_json",
			deliveryId,
			dedupeKey: `${source}:${deliveryId ?? bodyHash}`,
			signatureHeader: signatureHeader ?? undefined,
			signatureValid,
			requestHeaders: normalizedHeaders,
			rawBody,
			payload: {
				parseError: true,
				bodyHash,
			},
			traceId, // BORD-207
		});

		console.log(
			JSON.stringify({
				trace_id: traceId,
				event: "webhook.ingress",
				topic: "invalid_json",
				signatureValid,
			}),
		); // BORD-207

		return NextResponse.json(
			{
				accepted: false,
				reason: "invalid_json",
				requestId,
				webhookEventId: event.id,
				signatureValid,
			},
			// Meta requires HTTP 200 for all webhook POST requests - non-200 triggers
			// exponential retries. The event is recorded so operators can inspect it.
			{ status: 200 },
		);
	}

	const payload = webhookEnvelopeSchema.safeParse(parsedBody);
	if (!payload.success) {
		const event = await recordWebhookEvent({
			source,
			topic: "invalid_payload",
			deliveryId,
			dedupeKey: `${source}:${deliveryId ?? bodyHash}`,
			signatureHeader: signatureHeader ?? undefined,
			signatureValid,
			requestHeaders: normalizedHeaders,
			rawBody,
			payload: {
				validationIssues: payload.error.flatten(),
				bodyHash,
			},
			traceId, // BORD-207
		});

		console.log(
			JSON.stringify({
				trace_id: traceId,
				event: "webhook.ingress",
				topic: "invalid_payload",
				signatureValid,
			}),
		); // BORD-207

		return NextResponse.json(
			{
				accepted: false,
				reason: "invalid_payload",
				requestId,
				webhookEventId: event.id,
				signatureValid,
			},
			// Meta requires HTTP 200 for all webhook POST requests.
			{ status: 200 },
		);
	}

	const summary = summarizeWebhookEnvelope(payload.data);
	// BORD-157: Extract phone_number_id for workspace routing
	const phoneNumberId = extractUnambiguousPhoneNumberId(payload.data);
	const wabaId = resolvedWabaId ?? extractTemplateLifecycleWabaId(payload.data);
	const webhookEvent = await recordWebhookEvent({
		source,
		topic: summary.topic,
		deliveryId,
		dedupeKey: `${source}:${deliveryId ?? bodyHash}`,
		signatureHeader: signatureHeader ?? undefined,
		signatureValid,
		requestHeaders: normalizedHeaders,
		rawBody,
		payload: toJson(payload.data),
		phoneNumberId,
		wabaId,
		traceId, // BORD-207
	});

	console.log(
		JSON.stringify({
			trace_id: traceId,
			event: "webhook.ingress",
			topic: summary.topic,
			signatureValid,
			messageCount: summary.messageCount,
		}),
	); // BORD-207

	if (!signatureValid) {
		return NextResponse.json(
			{
				accepted: false,
				reason: "invalid_signature",
				requestId,
				webhookEventId: webhookEvent.id,
				signatureValid,
				summary,
			},
			// Meta requires HTTP 200 for all webhook POST requests.
			// The event is recorded so operators can audit invalid-signature deliveries.
			{ status: 200 },
		);
	}

	const outboxJob = await queueOutboxJob({
		jobType: "process_webhook_event",
		dedupeKey: `webhook:${webhookEvent.id}`,
		priority: OUTBOX_PRIORITY.WEBHOOK_INGEST,
		// Use the workspace_id that was resolved and stored on the webhook_event row.
		// This handles the case where ?w= was absent and workspace was resolved via
		// the channels/single-workspace fallback inside recordWebhookEventRowInSupabase.
		workspaceId: webhookEvent.workspace_id,
		traceId, // BORD-207: propagate trace_id to outbox
		payload: toJson({
			webhookEventId: webhookEvent.id,
			topic: summary.topic,
			messageCount: summary.messageCount,
			statusCount: summary.statusCount,
		}),
	});

	return NextResponse.json({
		accepted: true,
		requestId,
		traceId, // BORD-207: return trace_id to caller
		signatureValid,
		webhookEventId: webhookEvent.id,
		outboxJobId: outboxJob.id,
		summary,
	});
};
