import type { EdgeKeySet } from "@repo/queue/edge-keys";

/**
 * Per-container cache of the edge key set (ADR Q §3.4, §9.6).
 *
 * - `get()` serves the cached set while it is younger than the TTL, else loads
 *   it. A failed load is not retried for EDGE_KEYS_FAILURE_BACKOFF_MS (callers
 *   answer 503 at once instead of hammering Secrets Manager); there is no stale
 *   fallback, so a Secrets Manager failure can never widen what is accepted.
 * - `refreshIfStale()` is the only path a request without a matching key can
 *   trigger: one reload when the cached set is at least 60 s old and no forced
 *   reload was attempted in the last 60 s. A flood of bad signatures therefore
 *   costs at most one GetSecretValue per minute per container, even while
 *   those reloads fail.
 */

export const EDGE_KEYS_REFRESH_MIN_AGE_MS = 60_000;
export const EDGE_KEYS_REFRESH_MIN_INTERVAL_MS = 60_000;
export const EDGE_KEYS_FAILURE_BACKOFF_MS = 5000;

export type EdgeKeyLoader = (signal?: AbortSignal) => Promise<EdgeKeySet>;

export type EdgeKeyCache = {
	get(signal?: AbortSignal): Promise<EdgeKeySet>;
	/** A freshly loaded set, or `null` when a reload is not allowed now. */
	refreshIfStale(signal?: AbortSignal): Promise<EdgeKeySet | null>;
};

export const createEdgeKeyCache = ({
	load,
	ttlMs,
	now,
}: {
	readonly load: EdgeKeyLoader;
	readonly ttlMs: number;
	readonly now: () => number;
}): EdgeKeyCache => {
	let cached: { readonly set: EdgeKeySet; readonly loadedAt: number } | null =
		null;
	let inflight: Promise<EdgeKeySet> | null = null;
	let lastFailure: { readonly at: number; readonly error: unknown } | null =
		null;
	let lastForcedAt = Number.NEGATIVE_INFINITY;

	const clearInflight = () => {
		inflight = null;
	};

	/** Single flight: concurrent callers share one GetSecretValue. */
	const reload = (signal?: AbortSignal): Promise<EdgeKeySet> => {
		if (inflight) return inflight;
		const attempt = Promise.resolve()
			.then(() => load(signal))
			.then(
				(set) => {
					cached = { set, loadedAt: now() };
					lastFailure = null;
					return set;
				},
				(error: unknown) => {
					lastFailure = { at: now(), error };
					throw error;
				},
			);
		inflight = attempt;
		attempt.then(clearInflight, clearInflight);
		return attempt;
	};

	return {
		async get(signal) {
			const at = now();
			if (cached && at - cached.loadedAt < ttlMs) return cached.set;
			if (lastFailure && at - lastFailure.at < EDGE_KEYS_FAILURE_BACKOFF_MS) {
				throw lastFailure.error;
			}
			return reload(signal);
		},

		async refreshIfStale(signal) {
			const at = now();
			if (
				!cached ||
				at - cached.loadedAt < EDGE_KEYS_REFRESH_MIN_AGE_MS ||
				at - lastForcedAt < EDGE_KEYS_REFRESH_MIN_INTERVAL_MS
			) {
				return null;
			}
			lastForcedAt = at;
			return reload(signal);
		},
	};
};
