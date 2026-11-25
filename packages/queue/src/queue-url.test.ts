import { describe, expect, it } from "vitest";
import {
	DOORBELL_LANES,
	INGRESS_REJECT_REASONS,
	parseSqsQueueUrl,
	QUEUE_LOG_EVENTS,
	QueueConfigError,
	resolveDoorbellQueueUrl,
} from "./index";

// Example account id from the AWS docs, not a real account.
const TEMPLATE =
	"https://sqs.eu-south-1.amazonaws.com/123456789012/sb12-doorbell-{lane}";

describe("resolveDoorbellQueueUrl", () => {
	it("substitutes every lane", () => {
		for (const lane of DOORBELL_LANES) {
			expect(resolveDoorbellQueueUrl(TEMPLATE, lane)).toBe(
				`https://sqs.eu-south-1.amazonaws.com/123456789012/sb12-doorbell-${lane}`,
			);
		}
	});

	it("tolerates surrounding whitespace from env files", () => {
		expect(resolveDoorbellQueueUrl(` ${TEMPLATE}\n`, "ai")).toBe(
			"https://sqs.eu-south-1.amazonaws.com/123456789012/sb12-doorbell-ai",
		);
	});

	it.each([
		["empty", ""],
		[
			"no {lane}",
			"https://sqs.eu-south-1.amazonaws.com/123456789012/sb12-doorbell",
		],
		[
			"{lane} in the account",
			"https://sqs.eu-south-1.amazonaws.com/{lane}/sb12-doorbell",
		],
		[
			"http",
			"http://sqs.eu-south-1.amazonaws.com/123456789012/sb12-doorbell-{lane}",
		],
		[
			"foreign host suffix",
			"https://sqs.eu-south-1.amazonaws.com.evil.example/123456789012/sb12-doorbell-{lane}",
		],
		[
			"legacy host",
			"https://eu-south-1.queue.amazonaws.com/123456789012/sb12-doorbell-{lane}",
		],
		[
			"11-digit account",
			"https://sqs.eu-south-1.amazonaws.com/12345678901/sb12-doorbell-{lane}",
		],
		["trailing slash", `${TEMPLATE}/`],
		["query string", `${TEMPLATE}?x=1`],
		[
			"uppercase region",
			"https://sqs.EU-SOUTH-1.amazonaws.com/123456789012/sb12-doorbell-{lane}",
		],
		[
			"bad characters",
			"https://sqs.eu-south-1.amazonaws.com/123456789012/sb12 doorbell-{lane}",
		],
		[
			"unknown placeholder",
			"https://sqs.eu-south-1.amazonaws.com/123456789012/sb12-{lane}-{env}",
		],
		[
			"FIFO queue name (sends carry no MessageGroupId)",
			"https://sqs.eu-south-1.amazonaws.com/123456789012/sb12-doorbell-{lane}.fifo",
		],
		[
			"name over 80 characters",
			`https://sqs.eu-south-1.amazonaws.com/123456789012/${"q".repeat(72)}-{lane}`,
		],
	])("rejects a template with %s", (_label, template) => {
		expect(() => resolveDoorbellQueueUrl(template, "realtime")).toThrow(
			QueueConfigError,
		);
	});

	it("rejects non-string templates and unknown lanes", () => {
		expect(() => resolveDoorbellQueueUrl(undefined as never, "bulk")).toThrow(
			QueueConfigError,
		);
		expect(() => resolveDoorbellQueueUrl(TEMPLATE, "urgent" as never)).toThrow(
			QueueConfigError,
		);
	});

	it("config errors carry the expected shape, not the configured value", () => {
		const template =
			"https://sqs.eu-south-1.amazonaws.com/123456789012/private-marker-name";
		try {
			resolveDoorbellQueueUrl(template, "realtime");
			expect.unreachable();
		} catch (error) {
			expect(error).toBeInstanceOf(QueueConfigError);
			expect((error as Error).name).toBe("QueueConfigError");
			expect((error as Error).message).toContain(
				"OUTBOX_DOORBELL_QUEUE_URL_TEMPLATE",
			);
			expect((error as Error).message).not.toContain("private-marker-name");
		}
	});
});

describe("parseSqsQueueUrl", () => {
	it("splits region, account and name", () => {
		expect(
			parseSqsQueueUrl(
				"https://sqs.eu-south-1.amazonaws.com/123456789012/sb12-doorbell-realtime",
			),
		).toEqual({
			region: "eu-south-1",
			accountId: "123456789012",
			name: "sb12-doorbell-realtime",
		});
		expect(
			parseSqsQueueUrl(
				"https://sqs.us-gov-west-1.amazonaws.com/123456789012/jobs_1.fifo",
			),
		).toEqual({
			region: "us-gov-west-1",
			accountId: "123456789012",
			name: "jobs_1.fifo",
		});
	});

	it.each([
		"",
		"sqs.eu-south-1.amazonaws.com/123456789012/q",
		"https://sqs.eu-south-1.amazonaws.com/123456789012/",
		"https://sqs.eu-south-1.amazonaws.com/123456789012/a/b",
		"https://sqs.eu-south-1.amazonaws.com/123456789012/sb12-doorbell-{lane}",
		"https://sqs.eu-south-1.amazonaws.com:443/123456789012/q",
		`https://sqs.eu-south-1.amazonaws.com/123456789012/${"q".repeat(81)}`,
	])("rejects %j", (url) => {
		expect(() => parseSqsQueueUrl(url)).toThrow(QueueConfigError);
	});
});

describe("log events shared with the metric filters (ADR Appendix B)", () => {
	it("pins the literal event names and rejection reasons", () => {
		expect(QUEUE_LOG_EVENTS).toEqual({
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
		});
		expect(INGRESS_REJECT_REASONS).toEqual([
			"bad_signature",
			"missing_signature",
			"malformed_signature",
			"body_too_large",
			"bad_route",
			"bad_challenge",
		]);
	});
});
