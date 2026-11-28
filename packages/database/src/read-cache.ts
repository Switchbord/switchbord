/**
 * Short-TTL in-process read cache for low-churn workspace data (BORD-1097 I1).
 *
 * Off by default: the TTL comes from an env var read on every call, so a
 * missing, zero or invalid value disables the cache and every read goes to the
 * database exactly as before. The TTL is clamped to MAX_READ_CACHE_TTL_MS so a
 * typo cannot pin stale data. Entries are keyed by workspace id, so tenants
 * never share an entry. The in-flight promise is cached too (concurrent misses
 * coalesce); a rejected load is evicted immediately.
 *
 * There is no cross-instance invalidation: on Vercel every function instance
 * keeps its own copy, so a write is visible everywhere within one TTL.
 *
 * A cache can instead take a fixed `ttlMs` set in code (always on, not
 * clamped) for data that is not workspace-scoped and changes very rarely, such
 * as a Supabase Auth user's email keyed by user id.
 */

export const MAX_READ_CACHE_TTL_MS = 30_000;

export const resolveReadCacheTtlMs = (
	raw: string | undefined,
	maxTtlMs: number = MAX_READ_CACHE_TTL_MS,
): number => {
	const value = raw?.trim();
	if (!value) {
		return 0;
	}
	const parsed = Number.parseInt(value, 10);
	if (!Number.isFinite(parsed) || parsed <= 0) {
		return 0;
	}
	return Math.min(parsed, maxTtlMs);
};

export interface TtlReadCache<T> {
	get(key: string, load: () => Promise<T>): Promise<T>;
	invalidate(key: string): void;
	clear(): void;
	readonly size: number;
}

const registeredCaches = new Set<{ clear(): void }>();

/** Test hook: clears every TTL read cache in this process. */
export const clearAllTtlReadCaches = (): void => {
	for (const cache of registeredCaches) {
		cache.clear();
	}
};

type TtlReadCacheTtl =
	| {
			/** Env var holding the TTL in ms; unset/0 disables the cache. */
			readonly ttlEnvVar: string;
			readonly ttlMs?: never;
	  }
	| {
			/** Fixed TTL in ms, set in code: always on, not clamped. */
			readonly ttlMs: number;
			readonly ttlEnvVar?: never;
	  };

export const createTtlReadCache = <T>(
	options: TtlReadCacheTtl & {
		readonly maxEntries?: number;
		readonly now?: () => number;
		/**
		 * A resolved value this returns false for is evicted like a rejection:
		 * callers of that load still get it, the next read loads again.
		 */
		readonly shouldCache?: (value: T) => boolean;
	},
): TtlReadCache<T> => {
	const entries = new Map<
		string,
		{ readonly expiresAt: number; readonly promise: Promise<T> }
	>();
	const maxEntries = options.maxEntries ?? 500;
	const now = options.now ?? (() => Date.now());

	const cache: TtlReadCache<T> = {
		get(key, load) {
			const ttlMs =
				options.ttlEnvVar !== undefined
					? resolveReadCacheTtlMs(process.env[options.ttlEnvVar])
					: options.ttlMs;
			if (ttlMs <= 0) {
				if (entries.size > 0) {
					entries.clear();
				}
				return load();
			}
			const at = now();
			const hit = entries.get(key);
			if (hit && hit.expiresAt > at) {
				return hit.promise;
			}
			let promise: Promise<T>;
			try {
				promise = load();
			} catch (error) {
				promise = Promise.reject(error);
			}
			entries.delete(key);
			entries.set(key, { expiresAt: at + ttlMs, promise });
			while (entries.size > maxEntries) {
				const oldest = entries.keys().next().value;
				if (oldest === undefined) break;
				entries.delete(oldest);
			}
			const evict = () => {
				if (entries.get(key)?.promise === promise) {
					entries.delete(key);
				}
			};
			promise.then((value) => {
				if (options.shouldCache && !options.shouldCache(value)) evict();
			}, evict);
			return promise;
		},
		invalidate(key) {
			entries.delete(key);
		},
		clear() {
			entries.clear();
		},
		get size() {
			return entries.size;
		},
	};
	registeredCaches.add(cache);
	return cache;
};
