import { describe, expect, it, vi } from "vitest";
import { APPSYNC_MAX_EVENT_BYTES, workspaceChannelPath } from "../v2/contract";
import {
	APPSYNC_MAX_PUBLISH_REQUEST_BYTES,
	AppSyncPublishError,
	createAppSyncPublisher,
} from "./appsync-publisher";
import type { FetchLike } from "./signed-fetch";
import { CURRENT_CHANNEL, HTTP_DOMAIN, WS_A } from "./test-fakes";

const IDENTITY = {
	accessKeyId: "test-id-0001",
	secretAccessKey: "test-value-0001",
	sessionToken: "test-session-0001",
};
const CHANNEL = workspaceChannelPath(WS_A, CURRENT_CHANNEL);
const MARKER = "PAYLOAD-MARKER-not-for-logs";

type SentRequest = {
	readonly url: string;
	readonly init: Parameters<FetchLike>[1];
	readonly body: { channel: string; events: string[] };
};
type Respond = (
	body: SentRequest["body"],
	index: number,
) => { status: number; text: string };

const accepted = (count: number) => ({
	status: 200,
	text: JSON.stringify({
		successful: Array.from({ length: count }, (_, index) => ({
			identifier: `id-${index}`,
			index,
		})),
		failed: [],
	}),
});

const makePublisher = (
	respond: Respond = (body) => accepted(body.events.length),
) => {
	const requests: SentRequest[] = [];
	let inFlight = 0;
	let maxInFlight = 0;
	const fetch = vi.fn<FetchLike>(async (url, init) => {
		inFlight += 1;
		maxInFlight = Math.max(maxInFlight, inFlight);
		const body = JSON.parse(init.body ?? "{}");
		requests.push({ url, init, body });
		await new Promise((resolve) => setTimeout(resolve, 1));
		inFlight -= 1;
		const { status, text } = respond(body, requests.length - 1);
		return { status, text: async () => text };
	});
	const publisher = createAppSyncPublisher({
		httpDomain: HTTP_DOMAIN,
		region: "eu-south-1",
		credentials: IDENTITY,
		timeoutMs: 1000,
		fetch,
		now: () => Date.UTC(2026, 10, 18, 12),
	});
	return { publisher, requests, fetch, maxInFlight: () => maxInFlight };
};

const events = (count: number, prefix = "e") =>
	Array.from({ length: count }, (_, n) =>
		JSON.stringify({ id: `${prefix}${n}` }),
	);

const publishError = async (promise: Promise<unknown>) => {
	const error = await promise.then(
		() => null,
		(caught: unknown) => caught,
	);
	expect(error).toBeInstanceOf(AppSyncPublishError);
	return error as AppSyncPublishError;
};

describe("AppSync Events HTTP publisher", () => {
	it("12 events ⇒ 3 sequential signed POSTs of ≤ 5 to https://<domain>/event, in order", async () => {
		const { publisher, requests, maxInFlight } = makePublisher();
		const batch = events(12);
		await expect(publisher.publish(CHANNEL, batch)).resolves.toEqual({
			requests: 3,
			events: 12,
		});
		expect(requests.map((r) => r.body.events.length)).toEqual([5, 5, 2]);
		expect(requests.flatMap((r) => r.body.events)).toEqual(batch);
		expect(maxInFlight()).toBe(1);
		for (const request of requests) {
			expect(request.url).toBe(`https://${HTTP_DOMAIN}/event`);
			expect(request.init.method).toBe("POST");
			expect(request.body.channel).toBe(CHANNEL);
			expect(request.init.headers["content-type"]).toBe("application/json");
			expect(request.init.headers.authorization).toMatch(
				/^AWS4-HMAC-SHA256 Credential=test-id-0001\/20261118\/eu-south-1\/appsync\/aws4_request, /,
			);
		}
	});

	it("a failed index throws AppSyncPublishError and stops before the next request", async () => {
		const { publisher, requests } = makePublisher((body, index) =>
			index === 1
				? {
						status: 200,
						text: JSON.stringify({
							successful: [0, 1, 2, 4].map((i) => ({
								identifier: "x",
								index: i,
							})),
							failed: [
								{ identifier: "y", index: 3, code: "x", message: MARKER },
							],
						}),
					}
				: accepted(body.events.length),
		);
		const error = await publishError(publisher.publish(CHANNEL, events(12)));
		expect(error.reason).toBe("failed_events");
		expect(error.failedIndexes).toEqual([8]);
		expect(error.publishedEvents).toBe(5);
		expect(requests).toHaveLength(2);
		expect(error.message).not.toContain(MARKER);
	});

	it("non-2xx throws without echoing the response or the payload", async () => {
		const { publisher } = makePublisher(() => ({
			status: 403,
			text: JSON.stringify({ errors: [{ message: MARKER }] }),
		}));
		const error = await publishError(
			publisher.publish(CHANNEL, [JSON.stringify({ note: MARKER })]),
		);
		expect(error.reason).toBe("http_status");
		expect(error.status).toBe(403);
		expect(error.message).toBe("AppSync publish failed: HTTP 403");
		expect(JSON.stringify(error)).not.toContain(MARKER);
	});

	it("a malformed or incomplete success body is a failure (no silent cursor advance)", async () => {
		for (const text of [
			"not json",
			"{}",
			JSON.stringify({ successful: [], failed: [] }),
		]) {
			const { publisher } = makePublisher(() => ({ status: 200, text }));
			const error = await publishError(publisher.publish(CHANNEL, events(2)));
			expect(error.reason).toBe("bad_response");
		}
	});

	it("rejects an oversized event before any request", async () => {
		const { publisher, fetch } = makePublisher();
		const big = JSON.stringify({ pad: "x".repeat(APPSYNC_MAX_EVENT_BYTES) });
		const error = await publishError(
			publisher.publish(CHANNEL, [...events(10), big]),
		);
		expect(error.reason).toBe("event_too_large");
		expect(error.message).not.toContain("xxxx");
		expect(fetch).not.toHaveBeenCalled();
	});

	it("rejects non-JSON events, empty batches and non-workspace channels before any request", async () => {
		const { publisher, fetch } = makePublisher();
		expect(
			(await publishError(publisher.publish(CHANNEL, ["{not json"]))).reason,
		).toBe("invalid_event");
		expect((await publishError(publisher.publish(CHANNEL, []))).reason).toBe(
			"invalid_event",
		);
		for (const channel of [
			"/ws/*",
			`/ws/${WS_A}/*`,
			`/ws/${WS_A}/${CURRENT_CHANNEL}/`,
			`/other/${WS_A}/${CURRENT_CHANNEL}`,
		]) {
			expect(
				(await publishError(publisher.publish(channel, events(1)))).reason,
			).toBe("invalid_channel");
		}
		expect(fetch).not.toHaveBeenCalled();
	});

	it("splits by request size as well as count (whole payload stays under the 1.2 MB quota)", async () => {
		const { publisher, requests } = makePublisher();
		const large = Array.from({ length: 5 }, (_, n) =>
			JSON.stringify({ n, pad: "y".repeat(230 * 1024) }),
		);
		await publisher.publish(CHANNEL, large);
		expect(requests.length).toBeGreaterThan(1);
		for (const request of requests) {
			expect(
				Buffer.byteLength(JSON.stringify(request.body), "utf8"),
			).toBeLessThanOrEqual(APPSYNC_MAX_PUBLISH_REQUEST_BYTES);
		}
		expect(requests.flatMap((r) => r.body.events)).toEqual(large);
	});

	it("a timeout surfaces as reason 'timeout'", async () => {
		const hanging: FetchLike = (_url, init) =>
			new Promise((_resolve, reject) => {
				init.signal.addEventListener("abort", () =>
					reject(new Error("aborted")),
				);
			});
		const publisher = createAppSyncPublisher({
			httpDomain: HTTP_DOMAIN,
			region: "eu-south-1",
			credentials: IDENTITY,
			timeoutMs: 10,
			fetch: hanging,
		});
		const error = await publishError(publisher.publish(CHANNEL, events(1)));
		expect(error.reason).toBe("timeout");
	});

	it("refuses a domain that is not <id>.appsync-api.<region>.amazonaws.com", () => {
		expect(() =>
			createAppSyncPublisher({
				httpDomain: "events.example.com",
				region: "eu-south-1",
				credentials: IDENTITY,
			}),
		).toThrow(/REALTIME_APPSYNC_HTTP_DOMAIN/);
	});
});
