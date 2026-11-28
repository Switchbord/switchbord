// What the WhatsApp settings "Connected" badge measures. Browser-safe, pure.
//
// The old badge said "Connected" as soon as a phone number id and a WABA id
// were saved, even when Meta rejected the token or delivered no webhooks. It
// now requires every live check below to pass:
//   token        – Meta accepts the saved access token
//   waba         – that token can read the WhatsApp Business Account
//   registration – the number is registered on the Cloud API (or coexistence)
//   subscription – the WABA is subscribed to the token's app
//   callback     – the callback URL Meta uses points to Switchbord

import type { ChannelRegistrationBadge } from "./channel-registration-view";

export type ConnectionCheckId =
	| "token"
	| "waba"
	| "registration"
	| "subscription"
	| "callback";

/** pending = not read yet; unknown = read, but Meta did not tell us. */
export type ConnectionCheckResult = "ok" | "failed" | "unknown" | "pending";

export type ConnectionStatus =
	| "not_configured"
	| "checking"
	| "connected"
	| "attention"
	| "unverified";

export const CONNECTION_CHECK_IDS = [
	"token",
	"waba",
	"registration",
	"subscription",
	"callback",
] as const satisfies readonly ConnectionCheckId[];

export interface ConnectionInputs {
	/** Real (numeric) phone number id and WABA id are saved. */
	readonly idsConfigured: boolean;
	/**
	 * Live token check. `undefined` = not finished yet, `null` = the check
	 * request itself failed.
	 */
	readonly credentials?: {
		readonly tokenValid: boolean | null;
		readonly wabaVisible: boolean | null;
	} | null;
	/**
	 * Registration badge of the default number. `undefined` = not read yet,
	 * "not_applicable" = the number is not a Cloud API number.
	 */
	readonly registration?: ChannelRegistrationBadge | "not_applicable";
	/** Webhook delivery read. `undefined` = not read yet, `null` = failed. */
	readonly webhook?: {
		readonly subscribed: boolean | null;
		readonly callbackMatches: boolean | null;
	} | null;
}

export type ConnectionChecks = Readonly<
	Record<ConnectionCheckId, ConnectionCheckResult>
>;

const fromBoolean = (
	value: boolean | null | undefined,
): ConnectionCheckResult =>
	value === true ? "ok" : value === false ? "failed" : "unknown";

const fromRead = <T>(
	read: T | null | undefined,
	pick: (value: T) => boolean | null,
): ConnectionCheckResult => {
	if (read === undefined) return "pending";
	if (read === null) return "unknown";
	return fromBoolean(pick(read));
};

const fromRegistration = (
	badge: ConnectionInputs["registration"],
): ConnectionCheckResult => {
	switch (badge) {
		case undefined:
			return "pending";
		case "connected":
		case "coexistence":
		case "not_applicable":
			return "ok";
		case "pending":
		case "needs_verification":
			return "failed";
		default:
			return "unknown";
	}
};

export const deriveConnectionChecks = (
	input: ConnectionInputs,
): ConnectionChecks => ({
	token: fromRead(input.credentials, (value) => value.tokenValid),
	waba: fromRead(input.credentials, (value) => value.wabaVisible),
	registration: fromRegistration(input.registration),
	subscription: fromRead(input.webhook, (value) => value.subscribed),
	callback: fromRead(input.webhook, (value) => value.callbackMatches),
});

/**
 * "connected" only when every check is ok. A definite failure wins over
 * checks that are still loading, so a known problem is shown at once.
 */
export const deriveConnectionStatus = (
	input: ConnectionInputs,
): { readonly status: ConnectionStatus; readonly checks: ConnectionChecks } => {
	const checks = deriveConnectionChecks(input);
	if (!input.idsConfigured) return { status: "not_configured", checks };
	const results = CONNECTION_CHECK_IDS.map((id) => checks[id]);
	if (results.includes("failed")) return { status: "attention", checks };
	if (results.includes("pending")) return { status: "checking", checks };
	if (results.includes("unknown")) return { status: "unverified", checks };
	return { status: "connected", checks };
};
