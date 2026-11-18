/**
 * A queue or ingress setting is invalid: queue URL or template, region, role
 * ARN, bucket or secret id. Messages name the setting and the expected shape,
 * never the configured value.
 */
export class QueueConfigError extends Error {
	override name = "QueueConfigError";
}
