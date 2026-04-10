/**
 * BORD-17: Status reconciliation helpers for WhatsApp delivery status webhooks.
 *
 * Status priority ordering (monotonically increasing):
 *   draft(0) < queued(1) < accepted(2) < sent(3) < delivered(4) < read(5)
 *
 * "failed" is a terminal state (priority -1) and is handled separately:
 *  - Any non-failed status can transition to failed.
 *  - Once a message is "read", it cannot go back to failed.
 */

export type MessageStatus =
	| "draft"
	| "queued"
	| "accepted"
	| "sent"
	| "delivered"
	| "read"
	| "failed";

/** Numeric priority for the normal (non-failed) status progression. */
const STATUS_PRIORITY: Record<MessageStatus, number> = {
	draft: 0,
	queued: 1,
	accepted: 2,
	sent: 3,
	delivered: 4,
	read: 5,
	failed: -1,
};

/**
 * Return the numeric priority for a given message status.
 * Returns -1 for "failed" and 0 for unrecognised values (treated as draft).
 */
export const getStatusPriority = (status: MessageStatus): number =>
	STATUS_PRIORITY[status] ?? 0;

/**
 * Determine whether a status transition should be applied.
 *
 * Rules:
 *  1. Never downgrade along the happy path (e.g. read → delivered is rejected).
 *  2. "failed" can override any status *except* "read" (once read, it stays read).
 *  3. Any happy-path status can override "failed" if it has higher priority,
 *     because a late-arriving "delivered" webhook still represents real progress.
 */
export const shouldProgressStatus = (
	currentStatus: MessageStatus,
	nextStatus: MessageStatus,
): boolean => {
	// Same status → no-op
	if (currentStatus === nextStatus) {
		return false;
	}

	const currentPriority = getStatusPriority(currentStatus);
	const nextPriority = getStatusPriority(nextStatus);

	// Transition TO "failed"
	if (nextStatus === "failed") {
		// Once a message is read, we don't regress to failed
		return currentStatus !== "read";
	}

	// Transition FROM "failed" to a happy-path status
	if (currentStatus === "failed") {
		// Allow progress if the incoming status is a real advancement
		// (e.g. delivered arriving after a transient failure)
		return nextPriority > 0;
	}

	// Normal happy-path: only allow forward progression
	return nextPriority > currentPriority;
};
