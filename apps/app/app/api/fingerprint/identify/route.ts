import {
	FingerprintJsServerApiClient,
	Region,
} from "@fingerprintjs/fingerprintjs-pro-server-api";
import { auth } from "@repo/auth/server";
import { NextResponse } from "next/server";
import { z } from "zod";

const bodySchema = z.object({
	requestId: z.string().min(1),
	visitorId: z.string().min(1),
});

/**
 * POST /api/fingerprint/identify
 *
 * Called by the client immediately after FingerprintJS fires on an
 * authenticated page load. We validate the requestId server-side against the
 * FP Server API to:
 *   1. Confirm the visitorId is genuine (not spoofed by the client).
 *   2. Enrich PostHog with server-derived signals: IP address, geo location,
 *      incognito mode, and confidence score.
 *
 * The enrichment is fire-and-forget from the UI perspective — failures are
 * logged but do not surface to the user.
 *
 * Security notes:
 *   - FINGERPRINT_SECRET_API_KEY is server-only (never exposed to client).
 *   - We verify the requestId is ≤ 2 minutes old to prevent replay attacks.
 *   - The userId is taken from the authenticated session, NOT from the request
 *     body, so clients cannot impersonate other users.
 */
export const POST = async (request: Request) => {
	const secretKey = process.env.FINGERPRINT_SECRET_API_KEY;
	if (!secretKey) {
		// FP server API not configured — silently no-op so missing key doesn't
		// break the client.
		return NextResponse.json({ ok: true, skipped: true });
	}

	// Require authentication — we only enrich for known users.
	const authState = await auth();
	if (!authState.userId) {
		return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
	}

	const parsed = bodySchema.safeParse(await request.json().catch(() => ({})));
	if (!parsed.success) {
		return NextResponse.json(
			{ error: "invalid_payload", issues: parsed.error.flatten() },
			{ status: 400 },
		);
	}

	const { requestId, visitorId } = parsed.data;

	try {
		const client = new FingerprintJsServerApiClient({
			apiKey: secretKey,
			// Switchbord uses the EU region — matches the client-side region="eu"
			// passed to FingerprintProvider.
			region: Region.EU,
		});

		const event = await client.getEvent(requestId);
		const identification = event.products?.identification?.data;

		if (!identification) {
			return NextResponse.json({ ok: true, skipped: true });
		}

		// Validate the visitorId from the client matches the server-side result
		// to prevent requestId-swapping attacks.
		if (identification.visitorId !== visitorId) {
			return NextResponse.json(
				{ error: "visitor_mismatch" },
				{ status: 400 },
			);
		}

		// Validate the request is fresh (≤ 2 minutes) to block replay attacks.
		const requestAge =
			Date.now() - new Date(identification.timestamp).getTime();
		if (requestAge > 2 * 60 * 1000) {
			return NextResponse.json(
				{ error: "request_too_old" },
				{ status: 400 },
			);
		}

		// Build the enrichment payload — everything PostHog needs to understand
		// the device and operator location.
		const enrichment = {
			fp_visitor_id: identification.visitorId,
			fp_request_id: requestId,
			fp_ip: identification.ip,
			fp_incognito: identification.incognito,
			fp_confidence: identification.confidence?.score ?? null,
			// Geo fields — present when FP resolves the IP to a location.
			fp_country: identification.ipLocation?.country?.name ?? null,
			fp_country_code: identification.ipLocation?.country?.code ?? null,
			fp_city: identification.ipLocation?.city?.name ?? null,
			fp_latitude: identification.ipLocation?.latitude ?? null,
			fp_longitude: identification.ipLocation?.longitude ?? null,
			fp_timezone: identification.ipLocation?.timezone ?? null,
			// Browser details
			fp_browser_name: identification.browserDetails?.browserName ?? null,
			fp_os: identification.browserDetails?.os ?? null,
			fp_device: identification.browserDetails?.device ?? null,
		};

		// Return enrichment to the client so it can update PostHog person props
		// via identify() — server-side PostHog calls require a separate server SDK
		// instance and the client already has posthog-js loaded.
		return NextResponse.json({ ok: true, enrichment });
	} catch (error) {
		// Log but don't fail — enrichment is non-critical.
		console.error("[fingerprint/identify] Server API error:", error);
		return NextResponse.json({ ok: true, skipped: true, error: String(error) });
	}
};
