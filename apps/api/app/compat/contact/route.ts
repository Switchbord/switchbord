import { handleContactCompatibility } from "@/lib/compat-contact";
import {
	rejectUnauthorizedLegacyCompatRequest,
	validateLegacyCompatSecret,
} from "@/lib/legacy-compat-auth";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-resolver";

// Simple in-memory rate limiter: max 100 requests per minute per IP
const rateLimitMap = new Map<string, { count: number; resetAt: number }>();
const RATE_LIMIT_MAX = 100;
const RATE_LIMIT_WINDOW_MS = 60_000;

const checkRateLimit = (ip: string): boolean => {
	const now = Date.now();
	const entry = rateLimitMap.get(ip);

	if (!entry || now >= entry.resetAt) {
		rateLimitMap.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
		return true;
	}

	if (entry.count >= RATE_LIMIT_MAX) {
		return false;
	}

	entry.count += 1;
	return true;
};

const getClientIp = (request: Request): string => {
	const forwarded = request.headers.get("x-forwarded-for");
	if (forwarded) {
		return forwarded.split(",")[0]?.trim() ?? "unknown";
	}
	return request.headers.get("x-real-ip") ?? "unknown";
};

export const POST = async (request: Request) => {
	if (!validateLegacyCompatSecret(request)) {
		return rejectUnauthorizedLegacyCompatRequest();
	}

	const ip = getClientIp(request);
	if (!checkRateLimit(ip)) {
		return Response.json({ error: "rate_limit_exceeded" }, { status: 429 });
	}
	return handleContactCompatibility(
		request,
		// biome-ignore lint/style/noNonNullAssertion: justified non-null assertion
		(await resolveDefaultWorkspaceId())!,
		"compat",
	);
};
