import { NextResponse } from "next/server";
import {
	readChannelRegistrationState,
	registrationActionSchema,
	runChannelRegistrationAction,
} from "@/lib/meta-phone-registration";
import { captureRegistrationFailure } from "@/lib/registration-observability";
import { requireChannelConfigAccess } from "@/lib/settings-auth";
import { settingsAuthErrorResponse } from "@/lib/settings-auth-errors";

// BORD-1133: supported Cloud API registration for a connected number.
// GET  = Meta status + preflight + local attempt budget (zero writes).
// POST = one operator action: register | reset_pin_and_register |
//        request_code | verify_code (see lib/meta-phone-registration.ts).
// The PIN and the access token never appear in a response, log or Sentry call.

type RouteContext = {
	readonly params: Promise<{ readonly channelId: string }>;
};

export const GET = async (_request: Request, context: RouteContext) => {
	try {
		const { workspaceId } = await requireChannelConfigAccess();
		const { channelId } = await context.params;
		const result = await readChannelRegistrationState({
			workspaceId,
			channelId,
		});
		return NextResponse.json(result.body, {
			status: result.httpStatus,
			headers: {
				"Cache-Control": "private, no-store",
				...(result.targetTag ? { ETag: result.targetTag } : {}),
			},
		});
	} catch (error) {
		const authResponse = settingsAuthErrorResponse(error);
		if (authResponse) return authResponse;
		captureRegistrationFailure("settings_status", "settings");
		return NextResponse.json(
			{ error: "registration_status_failed" },
			{ status: 500 },
		);
	}
};

export const POST = async (request: Request, context: RouteContext) => {
	try {
		const { workspaceId, userId } = await requireChannelConfigAccess();
		const { channelId } = await context.params;
		const parsed = registrationActionSchema.safeParse(
			await request.json().catch(() => undefined),
		);
		if (!parsed.success) {
			// Never echo the body back: it may carry an operator PIN.
			return NextResponse.json({ error: "invalid_request" }, { status: 400 });
		}
		const expectedTarget = request.headers.get("If-Match");
		if (!expectedTarget) {
			return NextResponse.json({ error: "invalid_request" }, { status: 428 });
		}
		const result = await runChannelRegistrationAction({
			workspaceId,
			userId,
			channelId,
			request: parsed.data,
			expectedTarget,
			source: "settings",
		});
		return NextResponse.json(result.body, { status: result.httpStatus });
	} catch (error) {
		const authResponse = settingsAuthErrorResponse(error);
		if (authResponse) return authResponse;
		captureRegistrationFailure("settings_action", "settings");
		return NextResponse.json(
			{ error: "registration_action_failed" },
			{ status: 500 },
		);
	}
};
