/**
 * Request-scoped Supabase accounting and memoisation (BORD-1088 T2, BORD-1097 I1).
 *
 * A server entry point (an inbox route handler, the /inbox page loader) enters
 * a request scope. While the scope is active:
 *
 * - every fetch made through the admin Supabase client is counted (`calls`);
 * - the longest chain of time-sequential calls is tracked (`waves`): a call's
 *   depth is 1 + the deepest call that had already completed when it started,
 *   so calls started together (Promise.all) share one depth and an
 *   `await a; await b` chain adds one depth per step;
 * - the wall time during which at least one call was in flight is summed
 *   (`busyMs`);
 * - `memoizeInRequest()` returns the same promise for the same key, so a
 *   lookup repeated inside one request (templates, settings, access) runs once.
 *
 * Without an active scope everything is a passthrough: the same global fetch,
 * no memo, no counters. The worker and every other caller are unaffected.
 *
 * No PII is recorded: only counts and durations.
 */
import { AsyncLocalStorage } from "node:async_hooks";

export interface RequestScope {
	readonly label: string;
	readonly startedAt: number;
	readonly memo: Map<string, Promise<unknown>>;
	/** Named durations in ms (e.g. `auth`), reported next to the totals. */
	readonly timings: Map<string, number>;
	supabaseCalls: number;
	supabaseWaves: number;
	supabaseBusyMs: number;
	inFlight: number;
	busySince: number;
	completedDepth: number;
}

export interface RequestScopeSnapshot {
	readonly label: string;
	readonly totalMs: number;
	readonly supabaseCalls: number;
	readonly supabaseWaves: number;
	readonly supabaseBusyMs: number;
	readonly timings: Readonly<Record<string, number>>;
}

const requestScopeStorage = new AsyncLocalStorage<RequestScope>();

const nowMs = (): number => globalThis.performance?.now?.() ?? Date.now();

export const createRequestScope = (
	label: string,
	memo: Map<string, Promise<unknown>> = new Map(),
): RequestScope => ({
	label,
	startedAt: nowMs(),
	memo,
	timings: new Map(),
	supabaseCalls: 0,
	supabaseWaves: 0,
	supabaseBusyMs: 0,
	inFlight: 0,
	busySince: 0,
	completedDepth: 0,
});

export const getRequestScope = (): RequestScope | undefined =>
	requestScopeStorage.getStore();

/** Runs `fn` inside `scope`. */
export const runInRequestScope = <T>(scope: RequestScope, fn: () => T): T =>
	requestScopeStorage.run(scope, fn);

/**
 * Runs `fn` with NO active request scope, even when called from inside one.
 * Use it to create long-lived objects (singleton clients, timers). Any
 * setInterval/setTimeout they register would otherwise capture the creating
 * request's scope (its memo of one tenant's auth/access/settings) for the
 * instance's lifetime.
 */
export const runOutsideRequestScope = <T>(fn: () => T): T =>
	requestScopeStorage.exit(fn);

/**
 * Runs `fn` inside the active scope when there is one (nested entry points
 * join the outer request), otherwise inside `createScope()`.
 */
export const runInExistingOrNewRequestScope = <T>(
	createScope: () => RequestScope,
	fn: (scope: RequestScope) => T,
): T => {
	const active = getRequestScope();
	if (active) {
		return fn(active);
	}
	const scope = createScope();
	return runInRequestScope(scope, () => fn(scope));
};

/**
 * Counts `work` as one Supabase call of the active (or given) scope. Used by
 * the admin client fetch wrapper; also usable for other Supabase transports.
 */
export const trackSupabaseCall = async <T>(
	work: () => Promise<T>,
	scope: RequestScope | undefined = getRequestScope(),
): Promise<T> => {
	if (!scope) {
		return work();
	}
	const depth = scope.completedDepth + 1;
	scope.supabaseCalls += 1;
	if (depth > scope.supabaseWaves) {
		scope.supabaseWaves = depth;
	}
	if (scope.inFlight === 0) {
		scope.busySince = nowMs();
	}
	scope.inFlight += 1;
	try {
		return await work();
	} finally {
		scope.inFlight -= 1;
		if (depth > scope.completedDepth) {
			scope.completedDepth = depth;
		}
		if (scope.inFlight === 0) {
			scope.supabaseBusyMs += nowMs() - scope.busySince;
		}
	}
};

/**
 * Fetch used by the admin Supabase client. Without an active scope it is the
 * global fetch, resolved at call time exactly like supabase-js' default.
 */
export const instrumentedSupabaseFetch: typeof fetch = (input, init) => {
	const scope = getRequestScope();
	if (!scope) {
		return fetch(input, init);
	}
	return trackSupabaseCall(() => fetch(input, init), scope);
};

/**
 * Returns the memoised promise for `key` in the active scope, or starts
 * `load()` and memoises it. A rejected load is forgotten so a later caller in
 * the same request can retry, exactly as if there were no memo. Without a
 * scope this is `load()`.
 */
export const memoizeInRequest = <T>(
	key: string,
	load: () => Promise<T>,
	memo: Map<string, Promise<unknown>> | undefined = getRequestScope()?.memo,
): Promise<T> => {
	if (!memo) {
		return load();
	}
	const existing = memo.get(key);
	if (existing) {
		return existing as Promise<T>;
	}
	let promise: Promise<T>;
	try {
		promise = load();
	} catch (error) {
		promise = Promise.reject(error);
	}
	memo.set(key, promise);
	// Also marks the promise as handled, so a preloaded lookup that nobody
	// awaits yet cannot raise an unhandled rejection.
	promise.then(undefined, () => {
		if (memo.get(key) === promise) {
			memo.delete(key);
		}
	});
	return promise;
};

/** Records a named duration (ms) on the active scope; keeps the first value. */
export const recordRequestTiming = (
	name: string,
	durationMs: number,
	scope: RequestScope | undefined = getRequestScope(),
): void => {
	if (!scope || scope.timings.has(name)) {
		return;
	}
	scope.timings.set(name, durationMs);
};

/** Awaits `work` and records its duration under `name` on the active scope. */
export const timeInRequest = async <T>(
	name: string,
	work: () => Promise<T>,
): Promise<T> => {
	const startedAt = nowMs();
	try {
		return await work();
	} finally {
		recordRequestTiming(name, nowMs() - startedAt);
	}
};

export const snapshotRequestScope = (
	scope: RequestScope,
): RequestScopeSnapshot => {
	const at = nowMs();
	const busyMs =
		scope.supabaseBusyMs + (scope.inFlight > 0 ? at - scope.busySince : 0);
	return {
		label: scope.label,
		totalMs: at - scope.startedAt,
		supabaseCalls: scope.supabaseCalls,
		supabaseWaves: scope.supabaseWaves,
		supabaseBusyMs: busyMs,
		timings: Object.fromEntries(scope.timings),
	};
};
