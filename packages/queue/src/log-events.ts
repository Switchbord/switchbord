/**
 * Structured log events shared by code and the CloudWatch metric filters
 * (ADR Q Appendix B). One JSON object per line with an `event` field; the
 * Terraform filters match these literals, so they are a contract.
 */
export const QUEUE_LOG_EVENTS = {
	ingressAccepted: "ingress.accepted",
	ingressRejected: "ingress.rejected",
	ingressError: "ingress.error",
	ingressChallenge: "ingress.challenge",
	ingestRecorded: "ingest.recorded",
	ingestDuplicate: "ingest.duplicate",
	ingestSignatureMismatch: "ingest.signature_mismatch",
	ingestFailed: "ingest.failed",
	doorbellReceived: "outbox.doorbell.received",
	doorbellFailed: "outbox.doorbell.failed",
	sweepProbe: "outbox.sweep.probe",
} as const;
export type QueueLogEvent =
	(typeof QUEUE_LOG_EVENTS)[keyof typeof QUEUE_LOG_EVENTS];

/** `reason` on `ingress.rejected`. */
export const INGRESS_REJECT_REASONS = [
	"bad_signature",
	"missing_signature",
	"malformed_signature",
	"body_too_large",
	"bad_route",
	"bad_challenge",
] as const;
export type IngressRejectReason = (typeof INGRESS_REJECT_REASONS)[number];
