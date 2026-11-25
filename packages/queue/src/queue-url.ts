import { QueueConfigError } from "./errors";
import { DOORBELL_LANES, type DoorbellLane } from "./lanes";

/** AWS region shape, e.g. `eu-south-1`, `us-gov-west-1`. */
export const AWS_REGION_PATTERN = /^[a-z]{2}(?:-[a-z]+)+-\d{1,2}$/;

/** Standard names ≤ 80 characters; FIFO names end in `.fifo` within the 80. */
const QUEUE_NAME = /^(?:[A-Za-z0-9_-]{1,75}\.fifo|[A-Za-z0-9_-]{1,80})$/;
const QUEUE_URL =
	/^https:\/\/sqs\.([a-z0-9-]+)\.amazonaws\.com\/(\d{12})\/([^/?#\s]+)$/;

/** Placeholder in OUTBOX_DOORBELL_QUEUE_URL_TEMPLATE. */
export const DOORBELL_LANE_PLACEHOLDER = "{lane}";

export type SqsQueueUrlParts = {
	readonly region: string;
	readonly accountId: string;
	readonly name: string;
};

const QUEUE_URL_SHAPE =
	"https://sqs.<region>.amazonaws.com/<12-digit account>/<queue name>";

/** Splits an SQS queue URL. Clients take their region from here. */
export const parseSqsQueueUrl = (url: string): SqsQueueUrlParts => {
	const match = typeof url === "string" ? QUEUE_URL.exec(url) : null;
	const region = match?.[1] ?? "";
	const accountId = match?.[2] ?? "";
	const name = match?.[3] ?? "";
	if (!match || !AWS_REGION_PATTERN.test(region) || !QUEUE_NAME.test(name)) {
		throw new QueueConfigError(
			`Invalid SQS queue URL: expected ${QUEUE_URL_SHAPE}.`,
		);
	}
	return { region, accountId, name };
};

const templateError = () =>
	new QueueConfigError(
		`OUTBOX_DOORBELL_QUEUE_URL_TEMPLATE must look like https://sqs.<region>.amazonaws.com/<12-digit account>/<queue name containing ${DOORBELL_LANE_PLACEHOLDER}>, valid for every lane (${DOORBELL_LANES.join(", ")}), and name standard queues (no .fifo).`,
	);

/**
 * The lane's queue URL from OUTBOX_DOORBELL_QUEUE_URL_TEMPLATE
 * (`…/sb12-doorbell-{lane}`). The template must give a valid queue URL for
 * every lane, so a bad template fails on the first use whatever the lane.
 * Doorbell queues are standard queues: a `.fifo` name is rejected, because
 * sends carry no MessageGroupId and SQS would refuse every one of them.
 */
export const resolveDoorbellQueueUrl = (
	template: string,
	lane: DoorbellLane,
): string => {
	if (!(DOORBELL_LANES as readonly string[]).includes(lane)) {
		throw new QueueConfigError(
			`Unknown doorbell lane: expected one of ${DOORBELL_LANES.join(", ")}.`,
		);
	}
	const trimmed = typeof template === "string" ? template.trim() : "";
	const name = QUEUE_URL.exec(trimmed)?.[3] ?? "";
	if (!name.includes(DOORBELL_LANE_PLACEHOLDER) || name.endsWith(".fifo")) {
		throw templateError();
	}
	for (const candidate of DOORBELL_LANES) {
		try {
			parseSqsQueueUrl(
				trimmed.replaceAll(DOORBELL_LANE_PLACEHOLDER, candidate),
			);
		} catch {
			throw templateError();
		}
	}
	return trimmed.replaceAll(DOORBELL_LANE_PLACEHOLDER, lane);
};
