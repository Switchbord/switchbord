import arcjet, {
	type ArcjetBotCategory,
	type ArcjetWellKnownBot,
	detectBot,
	fixedWindow,
	request,
	sensitiveInfo,
	shield,
	slidingWindow,
	tokenBucket,
	validateEmail,
} from "@arcjet/next";
import { createLogger } from "@repo/observability/log";
import { keys } from "./keys";

const log = createLogger("security");

const arcjetKey = keys().ARCJET_KEY;

/**
 * Base secure() -- Shield WAF + bot detection.
 * Gracefully degrades when ARCJET_KEY is not set.
 */
export const secure = async (
	allow: (ArcjetWellKnownBot | ArcjetBotCategory)[],
	sourceRequest?: Request,
) => {
	if (!arcjetKey) {
		return;
	}

	const base = arcjet({
		// Get your site key from https://app.arcjet.com
		key: arcjetKey,
		// Identify the user by their IP address
		characteristics: ["ip.src"],
		rules: [
			// Protect against common attacks with Arcjet Shield
			shield({
				// Will block requests. Use "DRY_RUN" to log only
				mode: "LIVE",
			}),
			// Other rules are added in different routes
		],
	});

	const req = sourceRequest ?? (await request());
	const aj = base.withRule(detectBot({ mode: "LIVE", allow }));
	const decision = await aj.protect(req);

	if (decision.isDenied()) {
		log.warn("arcjet.denied", {
			rule: decision.reason,
			decisionId: decision.id,
			ip:
				sourceRequest?.headers?.get("x-forwarded-for") ??
				sourceRequest?.headers?.get("cf-connecting-ip"),
			path: sourceRequest?.url,
		});

		if (decision.reason.isBot()) {
			throw new Error("No bots allowed");
		}

		if (decision.reason.isRateLimit()) {
			throw new Error("Rate limit exceeded");
		}

		throw new Error("Access denied");
	}
};

/**
 * Rate-limited protection for webhook ingestion endpoints.
 * Uses a fixed window of 100 requests per 60 seconds per IP.
 * Webhooks from Meta/WhatsApp arrive in bursts, so the limit is generous.
 *
 * BORD-587: Also runs Arcjet's sensitiveInfo detection in DRY_RUN mode so we
 * get telemetry on PII entities present in inbound webhook bodies without
 * blocking legitimate traffic (e.g. WhatsApp payloads naturally contain
 * customer phone numbers via `wa_id`).
 *
 * Because the sensitiveInfo rule needs to inspect the request body and Next.js
 * request bodies can only be consumed once, callers that also need to read the
 * body (e.g. for signature verification) MUST read it up front and pass it via
 * `options.body`. Otherwise downstream `request.text()` calls throw
 * "Body already read".
 *
 * Usage in route handlers:
 *   import { secureWebhook } from "@repo/security";
 *   const rawBody = await request.text();
 *   await secureWebhook(request, { body: rawBody });
 *
 * BORD-1093 (MSG-15): `options.profile` picks the per-IP fixed window.
 * "default" (100 / 60 s) is unchanged. "tenant_signed" is a higher but
 * bounded window for Meta deliveries carrying a well-formed HMAC that is not
 * the platform's app secret (tenant-configured Meta apps).
 */
export type WebhookRateLimitProfile = "default" | "tenant_signed";

const WEBHOOK_FIXED_WINDOW_MAX: Record<WebhookRateLimitProfile, number> = {
	default: 100,
	tenant_signed: 6_000,
};

export const secureWebhook = async (
	sourceRequest: Request,
	options?: { body?: string; profile?: WebhookRateLimitProfile },
) => {
	if (!arcjetKey) {
		return;
	}

	const aj = arcjet({
		key: arcjetKey,
		characteristics: ["ip.src"],
		rules: [
			shield({ mode: "LIVE" }),
			// Generous fixed-window limit for webhook ingestion.
			// Meta batches updates and retries on failure, so we allow bursts
			// but cap per-IP volume to prevent abuse.
			fixedWindow({
				mode: "LIVE",
				window: "60s",
				max: WEBHOOK_FIXED_WINDOW_MAX[options?.profile ?? "default"],
			}),
			// BORD-587: DRY_RUN sensitive info detection. We want telemetry in
			// the Arcjet dashboard on what PII flows through inbound webhooks,
			// but DRY_RUN guarantees we never accidentally block legitimate
			// WhatsApp payloads (which always carry customer phone numbers).
			// `deny` lists the entities we want flagged; in DRY_RUN any matches
			// are reported via `decision.results` with `state: "DRY_RUN"` and
			// are never enforced.
			sensitiveInfo({
				mode: "DRY_RUN",
				deny: ["PHONE_NUMBER", "EMAIL", "CREDIT_CARD_NUMBER", "IP_ADDRESS"],
			}),
		],
	});

	// The sensitiveInfo rule needs access to the body. When a caller supplies
	// `options.body`, pass it via `sensitiveInfoValue` so Arcjet does not try
	// to consume the Request stream itself — which would fail later when the
	// route handler calls `request.text()`.
	const decision =
		options?.body !== undefined
			? await aj.protect(sourceRequest, { sensitiveInfoValue: options.body })
			: await aj.protect(sourceRequest);

	if (decision.isDenied()) {
		log.warn("arcjet.denied", {
			rule: decision.reason,
			decisionId: decision.id,
			profile: options?.profile ?? "default",
			ip:
				sourceRequest?.headers?.get("x-forwarded-for") ??
				sourceRequest?.headers?.get("cf-connecting-ip"),
			path: sourceRequest?.url,
		});

		if (decision.reason.isRateLimit()) {
			throw new Error("Webhook rate limit exceeded");
		}
		throw new Error("Webhook access denied");
	}

	// BORD-587: surface sensitiveInfo DRY_RUN findings as structured telemetry.
	// In DRY_RUN mode the rule never causes `isDenied()` to be true, so we
	// inspect per-rule results and log any matches. Only entity *types* are
	// logged — never the values themselves — so logs stay PII-free.
	for (const result of decision.results) {
		if (!result.reason.isSensitiveInfo()) continue;
		const denied = result.reason.denied ?? [];
		const allowed = result.reason.allowed ?? [];
		if (denied.length === 0 && allowed.length === 0) continue;
		log.info("arcjet.sensitiveInfo.dryRun", {
			decisionId: decision.id,
			state: result.state,
			deniedTypes: denied.map((entity) => entity.identifiedType),
			allowedTypes: allowed.map((entity) => entity.identifiedType),
			path: sourceRequest?.url,
		});
	}
};

/**
 * Protection for public API endpoints (/api/v1/*).
 * Combines Shield WAF + bot protection + sliding window rate limiting.
 *
 * Usage in route handlers:
 *   import { securePublicApi } from "@repo/security";
 *   await securePublicApi(request);
 */
export const securePublicApi = async (sourceRequest: Request) => {
	if (!arcjetKey) {
		return;
	}

	const aj = arcjet({
		key: arcjetKey,
		characteristics: ["ip.src"],
		rules: [
			shield({ mode: "LIVE" }),
			detectBot({
				mode: "LIVE",
				allow: [
					// Allow well-known monitoring and CI bots
					"CATEGORY:MONITOR",
				],
			}),
			// Sliding window: 60 requests per 60 seconds per IP.
			// More restrictive than webhooks since these are user-facing API calls.
			slidingWindow({
				mode: "LIVE",
				interval: "60s",
				max: 60,
			}),
		],
	});

	const decision = await aj.protect(sourceRequest);

	if (decision.isDenied()) {
		log.warn("arcjet.denied", {
			rule: decision.reason,
			decisionId: decision.id,
			ip:
				sourceRequest?.headers?.get("x-forwarded-for") ??
				sourceRequest?.headers?.get("cf-connecting-ip"),
			path: sourceRequest?.url,
		});

		if (decision.reason.isBot()) {
			throw new Error("Bot access denied");
		}
		if (decision.reason.isRateLimit()) {
			throw new Error("API rate limit exceeded");
		}
		throw new Error("API access denied");
	}
};

/**
 * BORD-162: Workspace-scoped rate limiting for API key authenticated routes.
 * Keys are bucketed per workspace_id to prevent one workspace from exhausting shared limits.
 * Gracefully degrades when ARCJET_KEY is not set.
 */
export const secureApiWithWorkspaceLimit = async (
	sourceRequest: Request,
	workspaceId: string,
	options: { requestsPerMinute?: number } = {},
) => {
	if (!arcjetKey) {
		return;
	}

	const rpm = options.requestsPerMinute ?? 60;

	const aj = arcjet({
		key: arcjetKey,
		characteristics: ["userId"], // keyed on workspaceId passed as userId
		rules: [
			tokenBucket({
				mode: "LIVE",
				refillRate: rpm,
				interval: 60,
				capacity: rpm * 2, // burst headroom
			}),
		],
	});

	const decision = await aj.protect(sourceRequest, {
		userId: workspaceId,
		requested: 1,
	});

	if (decision.isDenied()) {
		log.warn("arcjet.denied", {
			rule: decision.reason,
			decisionId: decision.id,
			ip:
				sourceRequest?.headers?.get("x-forwarded-for") ??
				sourceRequest?.headers?.get("cf-connecting-ip"),
			path: sourceRequest?.url,
		});

		throw new Error("Workspace API rate limit exceeded");
	}
};

/**
 * BORD-588: Validate an email address in DRY_RUN mode.
 *
 * Detects disposable / invalid / no-MX-record addresses and logs matches
 * via @repo/observability, but NEVER blocks. Gathers baseline telemetry
 * before any enforcement decision is made about promoting to LIVE.
 *
 * Gracefully degrades when ARCJET_KEY is not set.
 *
 * Notes:
 *   - `FREE` is deliberately NOT in the deny list. Gmail/Yahoo/Outlook are
 *     our primary audience (SMB workspace invites), and blocking them would
 *     be a self-inflicted wound.
 *   - The email value itself is not logged. Only the categorisation
 *     (`emailTypes`) is emitted — the raw address is already persisted by
 *     `createWorkspaceInvite`, so duplicating it here would just spread PII
 *     across log sinks.
 *
 * Usage in route handlers:
 *   import { validateEmailDryRun } from "@repo/security";
 *   try {
 *     await validateEmailDryRun(request, email);
 *   } catch {
 *     // DRY_RUN is telemetry only — never let failures affect the caller.
 *   }
 */
export const validateEmailDryRun = async (
	sourceRequest: Request,
	email: string,
) => {
	if (!arcjetKey) {
		return;
	}

	const aj = arcjet({
		key: arcjetKey,
		characteristics: ["ip.src"],
		rules: [
			validateEmail({
				mode: "DRY_RUN",
				// Explicitly do NOT include "FREE" — that would flag Gmail /
				// Yahoo / Outlook, which covers the majority of legitimate
				// SMB users invited to a workspace.
				deny: ["DISPOSABLE", "INVALID", "NO_MX_RECORDS"],
			}),
		],
	});

	const decision = await aj.protect(sourceRequest, { email });

	// In DRY_RUN the rule never causes `isDenied()` to be true, so we walk
	// per-rule results (mirrors the BORD-587 sensitiveInfo pattern above).
	for (const result of decision.results) {
		if (!result.reason.isEmail()) continue;
		const emailTypes = result.reason.emailTypes ?? [];
		if (emailTypes.length === 0) continue;
		log.info("arcjet.validateEmail.dryRun", {
			decisionId: decision.id,
			state: result.state,
			emailTypes,
			path: sourceRequest?.url,
			// NB: the email value itself is intentionally not logged.
		});
	}
};
