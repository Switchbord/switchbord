/**
 * BORD-616: Single source of truth for outbox job priorities.
 *
 * The DB picker (`claim_next_outbox_job`) orders pending jobs by
 * `priority ASC, scheduled_at ASC` — lowest priority first, FIFO within a
 * tier. Jobs at the same priority interleave fairly via scheduled_at, so use
 * equal priority to express "process in arrival order" and different
 * priorities only when one class genuinely should preempt another.
 *
 * Background: prior to BORD-616, operator-typed message dispatch was
 * priority 80 while incoming webhook events were priority 10. After the
 * 2026-05-05 worker outage, ~190 backlogged webhooks blocked all 31 stuck
 * `message.dispatch` jobs from running — operators saw their messages stay
 * `queued` for ~15 minutes during recovery. Equalising these priorities
 * makes recovery deterministic and removes the user-visible failure mode.
 */
export const OUTBOX_PRIORITY = {
	/**
	 * Inbound webhook ingestion. Operators need to see the customer's message
	 * appear in the inbox in near-real-time, so we keep this in the
	 * fast-path tier.
	 */
	WEBHOOK_INGEST: 10,

	/**
	 * Re-delivery of a webhook that previously failed. Same urgency as
	 * the first attempt — keep it at the same tier.
	 */
	WEBHOOK_REPLAY: 10,

	/**
	 * Operator-typed freeform message. Same tier as webhook ingest so the
	 * outbound flow can't be starved by a webhook backlog (and vice versa) —
	 * scheduled_at FIFO interleaves the two cleanly.
	 */
	OPERATOR_DISPATCH: 10,

	/**
	 * Near-real-time attribution side effects. These should run after inbound
	 * webhook/message dispatch work has settled, but before bulk campaign sends.
	 */
	META_CAPI_DISPATCH: 25,

	/**
	 * Template / campaign send. Bulk traffic that should not preempt
	 * individual operator replies. Stays well behind real-time tiers.
	 */
	TEMPLATE_DISPATCH: 40,
} as const;

export type OutboxPriority =
	(typeof OUTBOX_PRIORITY)[keyof typeof OUTBOX_PRIORITY];
