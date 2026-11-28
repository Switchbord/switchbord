import { NextResponse } from "next/server";
import type { MetaIdVerificationFailure } from "@/lib/meta-phone-ownership";

// HTTP mapping for channel identity saves. The codes mirror
// PHONE_NUMBER_CLAIMED_ERROR / PHONE_ROUTING_CHANNEL_CONFLICT_ERROR in
// @repo/database (pinned by channel-identity-http.test.ts) and are kept as
// literals so route tests that mock @repo/database still map them.
export const PHONE_ROUTING_CONFLICT_CODES = [
	"phone_number_claimed",
	"workspace_channel_routing_conflict",
] as const;
/** Mirrors PHONE_OWNERSHIP_UNVERIFIED_ERROR in @repo/database. */
export const PHONE_OWNERSHIP_UNVERIFIED_CODE =
	"phone_number_ownership_unverified";

/**
 * 409 when a channel write was refused because the phone number's webhook
 * routing belongs to another workspace (or another channel), else null.
 */
export const phoneRoutingConflictResponse = (
	error: unknown,
): NextResponse | null => {
	const message = error instanceof Error ? error.message : undefined;
	if (message === PHONE_OWNERSHIP_UNVERIFIED_CODE) {
		// The save needs a Meta ownership proof first (routes normally obtain
		// it through saveWithOwnershipProof; this is the fallback).
		return NextResponse.json({ error: message }, { status: 428 });
	}
	return message &&
		(PHONE_ROUTING_CONFLICT_CODES as readonly string[]).includes(message)
		? NextResponse.json({ error: message }, { status: 409 })
		: null;
};

export const metaIdVerificationBody = (failure: MetaIdVerificationFailure) => ({
	error: failure.error,
	...(failure.meta ? { meta: failure.meta } : {}),
});

/** The Graph ownership check failed: nothing was saved. */
export const metaIdVerificationResponse = (
	failure: MetaIdVerificationFailure,
): NextResponse =>
	NextResponse.json(metaIdVerificationBody(failure), {
		status: failure.status,
	});
