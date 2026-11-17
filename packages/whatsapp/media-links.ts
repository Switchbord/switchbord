// ---------------------------------------------------------------------------
// BORD-1109: provider media links minted at dispatch (send time).
// ---------------------------------------------------------------------------
//
// Stored media references (private S3 objects, auth-gated /api/media route
// URLs) are not fetchable by Meta. Send paths pass every outbound media
// `link` of the request body through a resolver right before the body is
// serialised. The resolver returns a short-lived presigned GET (or the link
// unchanged when there is nothing to sign) and its result is never persisted:
// callers keep persisting the payload with the stored link.
//
// This package has no storage dependency, so the resolver is injected
// (packages/database builds it from @repo/storage's resolveProviderMediaUrl).
// ---------------------------------------------------------------------------

import type { MetaSendErrorClass } from "./send-errors";

/** Maps a stored media link to the link a provider should fetch. */
export type ProviderMediaLinkResolver = (link: string) => Promise<string>;

/** Meta media objects whose `link` Meta downloads. */
const MEDIA_OBJECT_KEYS: ReadonlySet<string> = new Set([
	"image",
	"video",
	"document",
	"audio",
	"sticker",
]);

/** Stable error code / message of a failed link mint. */
export const MEDIA_LINK_PRESIGN_FAILED = "media_link_presign_failed";

/**
 * A provider media link could not be minted. Nothing was sent to Meta, so a
 * retry cannot double-send: class `transient` (BORD-1093 send-error classes),
 * bounded by the worker's retry policy. Callers must fail the send; they must
 * never fall back to the stored (private) link.
 *
 * Deliberately no `retryAfterMs`: the worker honours it only for Meta rate
 * limits (together with `metaRateLimitCode`), so the normal exponential
 * backoff applies (30 s, doubling, capped at 30 min).
 */
export class MediaLinkResolutionError extends Error {
	readonly metaErrorClass: MetaSendErrorClass = "transient";
	readonly retryable = true;
	readonly label = MEDIA_LINK_PRESIGN_FAILED;

	constructor(cause: unknown) {
		super(MEDIA_LINK_PRESIGN_FAILED, { cause });
		this.name = "MediaLinkResolutionError";
	}
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const resolveOne = async (
	link: string,
	resolve: ProviderMediaLinkResolver,
): Promise<string> => {
	try {
		return await resolve(link);
	} catch (error) {
		throw new MediaLinkResolutionError(error);
	}
};

const walk = async (
	value: unknown,
	resolve: ProviderMediaLinkResolver,
	inMediaObject: boolean,
): Promise<unknown> => {
	if (Array.isArray(value)) {
		let next: unknown[] | null = null;
		for (const [index, item] of value.entries()) {
			const mapped = await walk(item, resolve, false);
			if (mapped !== item) {
				next ??= [...value];
				next[index] = mapped;
			}
		}
		return next ?? value;
	}
	if (!isRecord(value)) return value;
	let next: Record<string, unknown> | null = null;
	for (const [key, child] of Object.entries(value)) {
		const mapped =
			inMediaObject && key === "link" && typeof child === "string"
				? await resolveOne(child, resolve)
				: await walk(
						child,
						resolve,
						MEDIA_OBJECT_KEYS.has(key) && isRecord(child),
					);
		if (mapped !== child) {
			next ??= { ...value };
			next[key] = mapped;
		}
	}
	return next ?? value;
};

/**
 * Returns `value` (a Meta send payload, template components, …) with every
 * `{image|video|document|audio|sticker}.link` replaced by `resolve(link)`:
 * media messages, template header parameters, carousel cards and interactive
 * headers. Copy on write: the input is never mutated, and the very same
 * object is returned when no link changed (the request body is then
 * byte-identical to the unresolved one). Throws MediaLinkResolutionError if
 * the resolver fails.
 */
export const resolveProviderMediaLinks = async <T>(
	value: T,
	resolve: ProviderMediaLinkResolver,
): Promise<T> => (await walk(value, resolve, false)) as T;
