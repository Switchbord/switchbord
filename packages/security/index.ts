import arcjet, {
	type ArcjetBotCategory,
	type ArcjetWellKnownBot,
	detectBot,
	fixedWindow,
	request,
	shield,
	slidingWindow,
	tokenBucket,
} from "@arcjet/next";
import { log } from "@repo/observability/log";
import { keys } from "./keys";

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
 * Usage in route handlers:
 *   import { secureWebhook } from "@repo/security";
 *   await secureWebhook(request);
 */
export const secureWebhook = async (sourceRequest: Request) => {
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
				max: 100,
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

		if (decision.reason.isRateLimit()) {
			throw new Error("Webhook rate limit exceeded");
		}
		throw new Error("Webhook access denied");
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
