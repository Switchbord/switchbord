import { NextResponse } from "next/server";
import {
	readCredentialCheck,
	resolveCredentialCheckContext,
} from "@/lib/meta-credential-check";
import { requireChannelConfigAccess } from "@/lib/settings-auth";
import { settingsAuthErrorResponse } from "@/lib/settings-auth-errors";

// Live, zero-write check of one channel's Meta credentials: does Meta accept
// the token, which app issued it, can it read the WABA, and Meta's quality
// and throughput for the WABA's numbers. Nothing is stored. The access token
// and App Secret never appear in a response or log.

type RouteContext = {
	readonly params: Promise<{ readonly channelId: string }>;
};

const noStore = { "Cache-Control": "private, no-store" };

export const GET = async (_request: Request, context: RouteContext) => {
	try {
		const { workspaceId } = await requireChannelConfigAccess();
		const { channelId } = await context.params;
		const resolved = await resolveCredentialCheckContext(
			workspaceId,
			channelId,
		);
		if (!resolved.ok) {
			return NextResponse.json(
				{ error: resolved.error },
				{ status: resolved.status, headers: noStore },
			);
		}
		const state = await readCredentialCheck(resolved.context);
		return NextResponse.json(state, { headers: noStore });
	} catch (error) {
		const authResponse = settingsAuthErrorResponse(error);
		if (authResponse) return authResponse;
		return NextResponse.json(
			{ error: "credential_check_failed" },
			{ status: 500, headers: noStore },
		);
	}
};
