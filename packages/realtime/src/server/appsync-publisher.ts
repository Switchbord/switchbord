/**
 * AppSync Events HTTP publisher (BORD-1111; fact sheet §3, §10).
 *
 * POST https://<http-domain>/event with `{channel, events}`: each event is a
 * JSON string, at most APPSYNC_MAX_EVENTS_PER_PUBLISH per request and the
 * request well under the 1.2 MB quota; requests go out one at a time, in
 * order. Any non-2xx status, any `failed` entry or a response that does not
 * account for every event throws AppSyncPublishError, so the relay never
 * advances its cursor past an event AppSync did not accept. Errors and logs
 * never echo payloads or response bodies.
 */
import {
	APPSYNC_MAX_EVENT_BYTES,
	APPSYNC_MAX_EVENTS_PER_PUBLISH,
	parseWorkspaceChannelPath,
} from "../v2/contract";
import {
	type AwsCredentialProvider,
	type AwsCredentials,
	getRealtimeCredentialProvider,
} from "./credentials";
import {
	isAppSyncHttpDomain,
	REALTIME_DEFAULT_PUBLISH_TIMEOUT_MS,
	RealtimeConfigError,
	type RealtimeServerEnv,
} from "./env";
import { utf8ByteLength } from "./frames";
import {
	AwsRequestTimeoutError,
	type FetchLike,
	signedAwsFetch,
} from "./signed-fetch";

/** Our cap per request body: below the 1.2 MB quota in either unit. */
export const APPSYNC_MAX_PUBLISH_REQUEST_BYTES = 1_000_000;

export type AppSyncPublishErrorReason =
	| "invalid_channel"
	| "invalid_event"
	| "event_too_large"
	| "request_failed"
	| "timeout"
	| "http_status"
	| "failed_events"
	| "bad_response";

export class AppSyncPublishError extends Error {
	override readonly name = "AppSyncPublishError";
	readonly reason: AppSyncPublishErrorReason;
	readonly status: number | undefined;
	/** Positions in the `events` argument that AppSync reported as failed. */
	readonly failedIndexes: readonly number[];
	/** Events accepted by earlier requests of the same call. */
	readonly publishedEvents: number;
	constructor(
		message: string,
		details: {
			readonly reason: AppSyncPublishErrorReason;
			readonly status?: number;
			readonly failedIndexes?: readonly number[];
			readonly publishedEvents?: number;
			readonly cause?: unknown;
		},
	) {
		super(
			message,
			details.cause === undefined ? undefined : { cause: details.cause },
		);
		this.reason = details.reason;
		this.status = details.status;
		this.failedIndexes = details.failedIndexes ?? [];
		this.publishedEvents = details.publishedEvents ?? 0;
	}
}

export type AppSyncPublishResult = {
	readonly requests: number;
	readonly events: number;
};

export type AppSyncPublisher = {
	publish(
		channel: string,
		events: readonly string[],
	): Promise<AppSyncPublishResult>;
};

export type AppSyncPublisherOptions = {
	readonly httpDomain: string;
	readonly region: string;
	readonly credentials: AwsCredentials | AwsCredentialProvider;
	readonly timeoutMs?: number;
	readonly fetch?: FetchLike;
	readonly now?: () => number;
	readonly maxRequestBytes?: number;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const isJson = (value: string): boolean => {
	try {
		JSON.parse(value);
		return true;
	} catch {
		return false;
	}
};

const describeError = (error: unknown): string =>
	error instanceof Error ? `${error.name}: ${error.message}` : "unknown error";

/** Greedy split: ≤ 5 events and ≤ maxRequestBytes of body per request. */
const chunkEvents = (
	channel: string,
	events: readonly string[],
	maxRequestBytes: number,
): string[][] => {
	const overhead = utf8ByteLength(JSON.stringify({ channel, events: [] }));
	const chunks: string[][] = [];
	let chunk: string[] = [];
	let bytes = overhead;
	for (const event of events) {
		const encoded = utf8ByteLength(JSON.stringify(event));
		const separator = chunk.length > 0 ? 1 : 0;
		if (
			chunk.length > 0 &&
			(chunk.length >= APPSYNC_MAX_EVENTS_PER_PUBLISH ||
				bytes + separator + encoded > maxRequestBytes)
		) {
			chunks.push(chunk);
			chunk = [];
			bytes = overhead;
		}
		bytes += (chunk.length > 0 ? 1 : 0) + encoded;
		chunk.push(event);
	}
	if (chunk.length > 0) chunks.push(chunk);
	return chunks;
};

type PublishOutcome = {
	readonly successful: number;
	readonly failedIndexes: readonly number[];
};

const parseOutcome = (body: string): PublishOutcome | null => {
	let value: unknown;
	try {
		value = JSON.parse(body);
	} catch {
		return null;
	}
	if (
		!isPlainObject(value) ||
		!Array.isArray(value.successful) ||
		!Array.isArray(value.failed)
	) {
		return null;
	}
	return {
		successful: value.successful.length,
		failedIndexes: value.failed.map((entry) =>
			isPlainObject(entry) && Number.isInteger(entry.index)
				? (entry.index as number)
				: -1,
		),
	};
};

export const createAppSyncPublisher = (
	options: AppSyncPublisherOptions,
): AppSyncPublisher => {
	if (!isAppSyncHttpDomain(options.httpDomain)) {
		throw new RealtimeConfigError(
			"REALTIME_APPSYNC_HTTP_DOMAIN must be the AppSync Events HTTP host <id>.appsync-api.<region>.amazonaws.com.",
		);
	}
	const url = `https://${options.httpDomain}/event`;
	const timeoutMs = options.timeoutMs ?? REALTIME_DEFAULT_PUBLISH_TIMEOUT_MS;
	const maxRequestBytes =
		options.maxRequestBytes ?? APPSYNC_MAX_PUBLISH_REQUEST_BYTES;

	const publish = async (
		channel: string,
		events: readonly string[],
	): Promise<AppSyncPublishResult> => {
		if (!parseWorkspaceChannelPath(channel)) {
			throw new AppSyncPublishError(
				"AppSync publish refused: not a /ws/<workspace>/<key> channel",
				{ reason: "invalid_channel" },
			);
		}
		if (!Array.isArray(events) || events.length === 0) {
			throw new AppSyncPublishError("AppSync publish refused: no events", {
				reason: "invalid_event",
			});
		}
		for (const [index, event] of events.entries()) {
			if (typeof event !== "string" || !isJson(event)) {
				throw new AppSyncPublishError(
					`AppSync publish refused: event ${index} is not a JSON string`,
					{ reason: "invalid_event" },
				);
			}
			const size = utf8ByteLength(event);
			if (size > APPSYNC_MAX_EVENT_BYTES) {
				throw new AppSyncPublishError(
					`AppSync publish refused: event ${index} is ${size} bytes (limit ${APPSYNC_MAX_EVENT_BYTES})`,
					{ reason: "event_too_large" },
				);
			}
		}
		const chunks = chunkEvents(channel, events, maxRequestBytes);
		let published = 0;
		for (const chunk of chunks) {
			let response: Awaited<ReturnType<typeof signedAwsFetch>>;
			try {
				response = await signedAwsFetch({
					url,
					method: "POST",
					headers: {
						accept: "application/json",
						"content-type": "application/json",
					},
					body: JSON.stringify({ channel, events: chunk }),
					service: "appsync",
					region: options.region,
					credentials: options.credentials,
					timeoutMs,
					fetch: options.fetch,
					now: options.now,
				});
			} catch (error) {
				const timedOut = error instanceof AwsRequestTimeoutError;
				throw new AppSyncPublishError(
					timedOut
						? `AppSync publish timed out after ${timeoutMs} ms`
						: `AppSync publish request failed: ${describeError(error)}`,
					{
						reason: timedOut ? "timeout" : "request_failed",
						publishedEvents: published,
						cause: error,
					},
				);
			}
			if (!response.ok) {
				throw new AppSyncPublishError(
					`AppSync publish failed: HTTP ${response.status}`,
					{
						reason: "http_status",
						status: response.status,
						publishedEvents: published,
					},
				);
			}
			const outcome = parseOutcome(response.body);
			if (outcome && outcome.failedIndexes.length > 0) {
				throw new AppSyncPublishError(
					`AppSync publish failed: ${outcome.failedIndexes.length} of ${chunk.length} events rejected`,
					{
						reason: "failed_events",
						status: response.status,
						failedIndexes: outcome.failedIndexes.map((index) =>
							index < 0 ? index : published + index,
						),
						publishedEvents: published,
					},
				);
			}
			if (!outcome || outcome.successful !== chunk.length) {
				throw new AppSyncPublishError(
					"AppSync publish failed: response does not account for every event",
					{
						reason: "bad_response",
						status: response.status,
						publishedEvents: published,
					},
				);
			}
			published += chunk.length;
		}
		return { requests: chunks.length, events: published };
	};

	return { publish };
};

/**
 * The process publisher for an env: Vercel OIDC or default-chain credentials
 * (built lazily, nothing imported until the first publish).
 */
export const createAppSyncPublisherFromEnv = (
	env: RealtimeServerEnv,
): AppSyncPublisher => {
	if (!env.httpDomain) {
		throw new RealtimeConfigError(
			"REALTIME_APPSYNC_HTTP_DOMAIN is required when REALTIME_BACKEND is appsync or both.",
		);
	}
	return createAppSyncPublisher({
		httpDomain: env.httpDomain,
		region: env.region,
		credentials: getRealtimeCredentialProvider(env),
		timeoutMs: env.publishTimeoutMs,
	});
};
