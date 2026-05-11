import type { SendMode, SubscriberStatus } from "@repo/domain";

// ---------------------------------------------------------------------------
// Send-eligibility checks (BORD-46)
//
// Pure functions that decide whether an outbound message may be queued.
// Used by the database adapter *before* inserting the message row.
// ---------------------------------------------------------------------------

/** BORD-193: contact consent_state stored in contacts.consent_state. */
export type ConsentState = "unknown" | "opted_in" | "opted_out";

export interface EligibilityInput {
	/** The contact's current opt-in status. */
	readonly subscriberStatus: SubscriberStatus;
	/** The conversation's service-window state. */
	readonly serviceWindowState: "open" | "template_only";
	/** ISO timestamp when the 24-hour window closes (may be in the past). */
	readonly serviceWindowClosesAt: string | null;
	/** The intended send mode for this message. */
	readonly sendMode: SendMode;
	/** Reference time for service-window comparison (defaults to now). */
	readonly now?: Date;
	/**
	 * BORD-193: latest consent_state from contacts.consent_state.
	 * When set to 'opted_out', the send is rejected regardless of the
	 * legacy subscriberStatus value.
	 */
	readonly consentState?: ConsentState;
}

export type EligibilityResult =
	| { readonly eligible: true }
	| { readonly eligible: false; readonly reason: string };

/** Contacts with these statuses must never receive messages. */
const BLOCKED_STATUSES: ReadonlySet<SubscriberStatus> = new Set([
	"unsubscribed",
	"blocked",
]);

/**
 * Check whether the contact has opted out (unsubscribed / blocked).
 */
export const checkOptOut = (
	subscriberStatus: SubscriberStatus,
): EligibilityResult => {
	if (BLOCKED_STATUSES.has(subscriberStatus)) {
		return {
			eligible: false,
			reason: `contact_opted_out: subscriber status is '${subscriberStatus}'`,
		};
	}
	return { eligible: true };
};

/**
 * Check whether the 24-hour WhatsApp service window is still open.
 * Only relevant for freeform sends — templates may be sent at any time.
 */
const parseServiceWindowClosesAt = (value: string): Date | null => {
	const closesAt = new Date(value);
	return Number.isFinite(closesAt.getTime()) ? closesAt : null;
};

export const isServiceWindowOpen = (
	serviceWindowState: EligibilityInput["serviceWindowState"],
	serviceWindowClosesAt: string | null,
	now: Date = new Date(),
): boolean => {
	if (serviceWindowClosesAt) {
		const closesAt = parseServiceWindowClosesAt(serviceWindowClosesAt);
		if (closesAt) {
			return now < closesAt;
		}
	}

	return serviceWindowState === "open";
};

export const checkServiceWindow = (
	serviceWindowState: EligibilityInput["serviceWindowState"],
	serviceWindowClosesAt: string | null,
	now: Date = new Date(),
): EligibilityResult => {
	if (isServiceWindowOpen(serviceWindowState, serviceWindowClosesAt, now)) {
		return { eligible: true };
	}

	if (serviceWindowClosesAt) {
		const closesAt = parseServiceWindowClosesAt(serviceWindowClosesAt);
		if (closesAt && now >= closesAt) {
			return {
				eligible: false,
				reason: `service_window_expired: window closed at ${serviceWindowClosesAt}`,
			};
		}
	}

	return {
		eligible: false,
		reason: "service_window_closed: conversation is in template-only mode",
	};
};

/**
 * Combined eligibility gate for outbound sends.
 *
 * - **Template** sends only check opt-out (templates bypass the service window).
 * - **Freeform** (and other non-template) sends check opt-out _and_ service window.
 */
export const validateSendEligibility = (
	input: EligibilityInput,
): EligibilityResult => {
	// 0) BORD-193: explicit consent ledger state takes precedence
	if (input.consentState === "opted_out") {
		return {
			eligible: false,
			reason: "opted_out: contact has opted out via consent ledger",
		};
	}

	// 1) Opt-out is always enforced
	const optOut = checkOptOut(input.subscriberStatus);
	if (!optOut.eligible) return optOut;

	// 2) Templates bypass the service window
	if (input.sendMode === "template") {
		return { eligible: true };
	}

	// 3) Non-template sends must be inside the 24-hour window
	const sw = checkServiceWindow(
		input.serviceWindowState,
		input.serviceWindowClosesAt,
		input.now ?? new Date(),
	);
	return sw;
};
