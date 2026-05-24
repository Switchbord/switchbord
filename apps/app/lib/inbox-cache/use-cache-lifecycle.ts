"use client";

// BORD-512 P2-B: cache lifecycle hook.
//
// `clearWorkspaceCache` has existed since P0 but no production code calls
// it on identity transitions. Operators who sign in as a different user
// on the same browser tab inherit the previous operator's threads under
// their `cacheOwnerId` — a data-sovereignty hole.
//
// This hook closes that hole by subscribing to Supabase auth state
// changes and the workspace prop the AppShell already resolves
// server-side. It explicitly clears the PREVIOUS scope (workspaceId +
// cacheOwnerId tuple) when:
//
//   - The user signs out (`SIGNED_OUT`).
//   - A different user signs in (`SIGNED_IN` w/ new userId).
//   - The active workspace changes within the same user session.
//
// It does NOT clear the new scope — that scope is "fresh" and will be
// primed lazily on the next selection. A simple session refresh
// (`SIGNED_IN`/`TOKEN_REFRESHED` w/ the same userId) is a no-op.
//
// To handle the race between a clear firing and an in-flight selection
// effect, the hook exposes a generation counter (`getLifecycleGeneration`)
// that selection callbacks can capture and compare against before they
// apply results. Today no selection effect imports the generation
// directly; the counter is wired up so a follow-up patch (or P2-A's
// liveQuery refactor) can adopt it without further plumbing.

import { useEffect, useRef } from "react";
import {
	clearWorkspaceCache,
	pruneForeignOwners,
	pruneWorkspaceCache,
} from "./prune";

interface AuthChangeListener {
	readonly data: {
		readonly subscription: {
			readonly unsubscribe: () => void;
		};
	};
}

interface AuthEventSession {
	readonly user?: {
		readonly id?: string | null;
	} | null;
}

type AuthEvent =
	| "INITIAL_SESSION"
	| "SIGNED_IN"
	| "SIGNED_OUT"
	| "TOKEN_REFRESHED"
	| "USER_UPDATED"
	| "PASSWORD_RECOVERY"
	| (string & {});

interface AuthClientLike {
	readonly auth: {
		onAuthStateChange: (
			callback: (event: AuthEvent, session: AuthEventSession | null) => void,
		) => AuthChangeListener;
	};
}

export interface UseInboxCacheLifecycleOptions {
	/** Current operator/user id. `null` while unauthenticated. */
	readonly userId: string | null | undefined;
	/** Currently selected workspace. `null` before the shell resolves one. */
	readonly workspaceId: string | null | undefined;
	/**
	 * Optional Supabase auth-client override. Production callers should leave
	 * this undefined — the hook resolves `createBrowserSupabaseClient()`
	 * lazily. Tests pass a stub that emits scripted auth events.
	 */
	readonly authClient?: AuthClientLike;
	/**
	 * Optional injection point for the underlying clear / prune helpers.
	 * Production callers leave these undefined; tests inject spies.
	 */
	readonly clearImpl?: typeof clearWorkspaceCache;
	readonly pruneImpl?: typeof pruneWorkspaceCache;
	readonly pruneForeignOwnersImpl?: typeof pruneForeignOwners;
	/**
	 * When false, the cold-mount prune pass is skipped. Default: true.
	 * Tests set this to false to keep the test surface tight unless the
	 * specific test exercises prune.
	 */
	readonly enablePruneOnMount?: boolean;
	/**
	 * BORD-512 P2-D: when true (default), schedule periodic re-prune
	 * passes every `periodicPruneIntervalMs` so long-running tabs
	 * don't sit on stale prune coverage. Tests set this to false to
	 * avoid `setInterval` leaks across cases.
	 */
	readonly enablePeriodicPrune?: boolean;
	/**
	 * BORD-512 P2-D: interval between periodic re-prune passes.
	 * Defaults to 1 hour in production. Tests can shrink this to
	 * milliseconds with a fake clock to assert the re-prune fires.
	 */
	readonly periodicPruneIntervalMs?: number;
	/**
	 * BORD-512 P2-D: scheduling seam. Production uses `setInterval`/
	 * `clearInterval` from `globalThis`. Tests can inject a fake
	 * scheduler (e.g. driven by `vi.useFakeTimers()`) to verify
	 * timing without real wall-clock waits.
	 */
	readonly scheduler?: LifecycleScheduler;
}

// BORD-512 P2-D: scheduler seam. The default uses the standard
// `setInterval`/`clearInterval` globals. Tests can inject a fake
// driver to exercise the periodic re-prune deterministically.
export interface LifecycleScheduler {
	readonly setInterval: (fn: () => void, ms: number) => unknown;
	readonly clearInterval: (handle: unknown) => void;
}

const defaultScheduler: LifecycleScheduler = {
	setInterval: (fn, ms) => globalThis.setInterval(fn, ms),
	clearInterval: (handle) =>
		globalThis.clearInterval(handle as ReturnType<typeof setInterval>),
};

export interface InboxCacheLifecycleApi {
	/**
	 * Monotonic counter bumped each time the hook fires a clear. Selection
	 * effects capture this before kicking off async work and bail if the
	 * value has advanced by the time the result lands. Today no caller uses
	 * it directly; exposing it now means the hook plumbing is already
	 * available when P2-A's liveQuery refactor wants it.
	 */
	getLifecycleGeneration: () => number;
}

const DEFAULT_PRUNE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const DEFAULT_PRUNE_MAX_CONVERSATIONS = 250;
const DEFAULT_PRUNE_MAX_MESSAGES_PER_CONVERSATION = 500;
// BORD-512 P2-D: re-prune cadence for long-running tabs. One hour is
// conservative — prune is bounded by Dexie's index scans and shouldn't
// cost more than tens of ms even on a workspace at the cap.
const DEFAULT_PERIODIC_PRUNE_INTERVAL_MS = 60 * 60 * 1000;

// BORD-512 P2-B (review fix HIGH): module-scope generation counter.
// Bumped each time the lifecycle hook fires a clear. Consumers in
// other modules (e.g. `useConversationCacheEffect`) read it via
// `getInboxCacheLifecycleGeneration` at the start of each async
// chain and bail before applying results if the value has advanced.
// A module-level counter is the simplest way to avoid prop-drilling
// the hook return value through several layers of inbox components.
let moduleGeneration = 0;

/**
 * BORD-512 P2-B: read the current lifecycle generation. Returns a
 * monotonically increasing integer; the only guarantee callers should
 * rely on is that the value changes whenever the lifecycle hook has
 * fired a clear. Use to fence async work: capture at start, compare
 * before applying results, bail if it advanced.
 */
export const getInboxCacheLifecycleGeneration = (): number => moduleGeneration;

/**
 * BORD-512 P2-B (review fix HIGH): test helper. Production code does
 * NOT call this — the lifecycle hook owns the lifecycle generation.
 * Tests reset between cases so a clear in one test doesn't poison
 * the generation comparator in the next.
 */
export const resetInboxCacheLifecycleGenerationForTests = (): void => {
	moduleGeneration = 0;
};

/**
 * BORD-512 P2-B: lifecycle clear + cold-mount prune. Mount once at the
 * operator app shell level (next to `UserIdentify`).
 */
export const useInboxCacheLifecycle = (
	options: UseInboxCacheLifecycleOptions,
): InboxCacheLifecycleApi => {
	const {
		userId,
		workspaceId,
		authClient,
		clearImpl = clearWorkspaceCache,
		pruneImpl = pruneWorkspaceCache,
		pruneForeignOwnersImpl = pruneForeignOwners,
		enablePruneOnMount = true,
		enablePeriodicPrune = true,
		periodicPruneIntervalMs = DEFAULT_PERIODIC_PRUNE_INTERVAL_MS,
		scheduler = defaultScheduler,
	} = options;

	// Tracks the (workspaceId, userId) tuple from the previous render so
	// transitions can identify which scope to clear. `null` means we have
	// not yet observed a fully populated tuple.
	const previousScopeRef = useRef<{
		workspaceId: string;
		userId: string;
	} | null>(null);

	// BORD-512 P2-B (review fix MEDIUM-1): we no longer need to mirror
	// props into the auth-listener closure. The fictional-scope write
	// path that read props.workspaceId has been removed; the listener
	// now only reads `previousScopeRef`, which is the canonical scope
	// snapshot. Effect 1 still owns prop-driven transitions.

	// BORD-512 P2-B: generation counter lives at module scope (rather
	// than per-hook in a ref) so any other module can read it without
	// having to receive the hook return value via prop drilling. Today
	// `useConversationCacheEffect` reads it via `getInboxCacheLifecycleGeneration`
	// at the start of each async chain and bails before applying
	// results if the value has advanced.
	const generationRef = useRef(0);
	const bumpGeneration = () => {
		generationRef.current += 1;
		moduleGeneration += 1;
	};

	// Effect 1: workspace switch within the same user (or first-ever
	// resolution of the tuple). Fires when userId stays the same but
	// workspaceId transitions from a truthy value to a different truthy
	// value. The first transition into a truthy tuple does NOT clear —
	// it just records the scope.
	useEffect(() => {
		const previous = previousScopeRef.current;
		if (!userId || !workspaceId) {
			// No usable tuple yet — wait for the shell to resolve both.
			return;
		}

		if (!previous) {
			previousScopeRef.current = { workspaceId, userId };
			return;
		}

		if (previous.userId !== userId) {
			// User changed — the auth listener owns this transition. Just
			// update the tracked scope so we don't double-fire here.
			previousScopeRef.current = { workspaceId, userId };
			return;
		}

		if (previous.workspaceId !== workspaceId) {
			// Same user, new workspace — clear the previous workspace
			// scope. Snapshot the values so the await sees a stable
			// scope even if the prop changes again mid-flight.
			const stalePrevious = previous;
			previousScopeRef.current = { workspaceId, userId };
			bumpGeneration();
			void clearImpl({
				workspaceId: stalePrevious.workspaceId,
				cacheOwnerId: stalePrevious.userId,
				reason: "workspace_switch",
			}).catch(() => {
				// Defensive: a failed clear must not crash the app shell.
				// The version_error recovery path will catch a corrupt
				// Dexie on next open if the clear actually surfaced a
				// real DB issue.
			});
		}
	}, [userId, workspaceId, clearImpl]);

	// Effect 2: Supabase auth-state subscription. Long-lived; established
	// once on mount.
	useEffect(() => {
		// Resolve the auth client lazily so this hook can be imported from
		// SSR-safe entry points without dragging Supabase along. Tests
		// inject a stub via the `authClient` option to bypass the dynamic
		// import entirely.
		let unsubscribe: (() => void) | null = null;
		let cancelled = false;

		const attach = (client: AuthClientLike) => {
			if (cancelled) return;
			const listener = client.auth.onAuthStateChange((event, session) => {
				const previous = previousScopeRef.current;
				const nextUserId = session?.user?.id ?? null;

				// BORD-512 P2-B (review fix MEDIUM-2): treat ANY auth event
				// that resolves to a null user as a sign-out equivalent.
				// Supabase emits `INITIAL_SESSION` on listener attach with
				// whatever the current session state is — including null
				// when another tab signed out via BroadcastChannel between
				// SSR and hydration. Without this branch, that scope would
				// remain on disk until the 30-day TTL prune ran.
				if (event === "SIGNED_OUT" || nextUserId === null) {
					// Clear whichever scope we had cached for the previous
					// identity. If no prior tuple was ever resolved (e.g.
					// the user signed out before the shell finished
					// hydrating), there's nothing to clear.
					if (previous) {
						const stalePrevious = previous;
						previousScopeRef.current = null;
						bumpGeneration();
						void clearImpl({
							workspaceId: stalePrevious.workspaceId,
							cacheOwnerId: stalePrevious.userId,
							reason: "signed_out",
						}).catch(() => {
							// Defensive: see effect 1.
						});
					}
					return;
				}

				if (event === "SIGNED_IN") {
					// A `SIGNED_IN` with the same userId is a session
					// refresh (Supabase emits this on every TOKEN_REFRESHED
					// + INITIAL_SESSION with a stored session). No clear.
					if (previous && previous.userId !== nextUserId) {
						// Distinct user → clear the previous scope. Don't
						// touch the new scope; it'll prime on next select.
						//
						// BORD-512 P2-B (review fix MEDIUM-1): do NOT
						// pre-write a synthetic { props.workspaceId,
						// nextUserId } tuple. props.workspaceId is still
						// the OLD user's workspace at this point — the RSC
						// has not re-rendered with the new user's resolved
						// workspace yet. Writing it would cause effect 1
						// to later interpret the next prop change as a
						// fictional workspace_switch from an empty scope.
						// Nulling the ref lets effect 1 record the
						// new tuple cleanly on the next render.
						const stalePrevious = previous;
						previousScopeRef.current = null;
						bumpGeneration();
						void clearImpl({
							workspaceId: stalePrevious.workspaceId,
							cacheOwnerId: stalePrevious.userId,
							reason: "user_switch",
						}).catch(() => {
							// Defensive: see effect 1.
						});
					}
				}
			});
			unsubscribe = () => listener.data.subscription.unsubscribe();
		};

		if (authClient) {
			attach(authClient);
		} else {
			void import("@repo/auth/client")
				.then((module) => {
					if (cancelled) return;
					attach(module.createBrowserSupabaseClient() as AuthClientLike);
				})
				.catch(() => {
					// Defensive: if the auth client can't be loaded (SSR,
					// missing env, network failure), the hook degrades to
					// "workspace-switch only" — still better than a crash.
				});
		}

		return () => {
			cancelled = true;
			unsubscribe?.();
		};
	}, [authClient, clearImpl]);

	// Effect 3: cold-mount best-effort prune. Runs once when we first
	// observe a fully populated tuple. Failures are swallowed — prune is
	// purely opportunistic.
	//
	// BORD-512 P2-D: this now runs TWO prune passes per cold mount:
	//  1. `pruneWorkspaceCache` — TTL/overflow eviction for the
	//     active operator's own scope (30-day TTL, 250 conversations,
	//     500 messages per conversation).
	//  2. `pruneForeignOwners` — delete on-disk data belonging to a
	//     different `cacheOwnerId` (e.g. a previous operator who used
	//     the same browser without signing out). Cross-owner residue
	//     is a data-sovereignty concern; the cold-mount sweep is the
	//     primary defense against it.
	const prunedScopeRef = useRef<string | null>(null);
	useEffect(() => {
		if (!enablePruneOnMount) return;
		if (!userId || !workspaceId) return;
		const tupleKey = `${workspaceId}:${userId}`;
		if (prunedScopeRef.current === tupleKey) return;
		prunedScopeRef.current = tupleKey;
		// Snapshot the IDs so the async callbacks see a stable value
		// even if userId/workspaceId change between scheduling and
		// resolution.
		const ownerId = userId;
		const wsId = workspaceId;
		void pruneImpl({
			workspaceId: wsId,
			cacheOwnerId: ownerId,
			maxAgeMs: DEFAULT_PRUNE_MAX_AGE_MS,
			maxConversations: DEFAULT_PRUNE_MAX_CONVERSATIONS,
			maxMessagesPerConversation: DEFAULT_PRUNE_MAX_MESSAGES_PER_CONVERSATION,
		}).catch(() => {
			// Defensive: prune is best-effort. Don't block app start.
		});
		void pruneForeignOwnersImpl({
			keepCacheOwnerId: ownerId,
		}).catch(() => {
			// Defensive: foreign-owner prune is best-effort. Telemetry
			// is emitted inside the helper when rows are actually
			// deleted, so a no-op invocation is silent.
		});
	}, [
		userId,
		workspaceId,
		enablePruneOnMount,
		pruneImpl,
		pruneForeignOwnersImpl,
	]);

	// Effect 4: BORD-512 P2-D periodic re-prune for long-running tabs.
	// `prunedScopeRef` is a one-shot guard tied to mount, so without
	// this effect a tab kept open for weeks would only prune once.
	// Schedules a re-run of both prune passes every
	// `periodicPruneIntervalMs`. The interval handle is recreated when
	// the active (userId, workspaceId) tuple changes so we don't keep
	// pruning a stale scope.
	useEffect(() => {
		if (!enablePeriodicPrune) return;
		if (!userId || !workspaceId) return;
		const ownerId = userId;
		const wsId = workspaceId;
		const tick = () => {
			void pruneImpl({
				workspaceId: wsId,
				cacheOwnerId: ownerId,
				maxAgeMs: DEFAULT_PRUNE_MAX_AGE_MS,
				maxConversations: DEFAULT_PRUNE_MAX_CONVERSATIONS,
				maxMessagesPerConversation: DEFAULT_PRUNE_MAX_MESSAGES_PER_CONVERSATION,
			}).catch(() => {
				// Defensive: best-effort.
			});
			void pruneForeignOwnersImpl({
				keepCacheOwnerId: ownerId,
			}).catch(() => {
				// Defensive: best-effort.
			});
		};
		const handle = scheduler.setInterval(tick, periodicPruneIntervalMs);
		return () => {
			scheduler.clearInterval(handle);
		};
	}, [
		userId,
		workspaceId,
		enablePeriodicPrune,
		periodicPruneIntervalMs,
		pruneImpl,
		pruneForeignOwnersImpl,
		scheduler,
	]);

	return {
		getLifecycleGeneration: () => generationRef.current,
	};
};
