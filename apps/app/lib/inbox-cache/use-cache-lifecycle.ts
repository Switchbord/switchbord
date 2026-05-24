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
import { clearWorkspaceCache, pruneWorkspaceCache } from "./prune";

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
	/**
	 * When false, the cold-mount prune pass is skipped. Default: true.
	 * Tests set this to false to keep the test surface tight unless the
	 * specific test exercises prune.
	 */
	readonly enablePruneOnMount?: boolean;
}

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
		enablePruneOnMount = true,
	} = options;

	// Tracks the (workspaceId, userId) tuple from the previous render so
	// transitions can identify which scope to clear. `null` means we have
	// not yet observed a fully populated tuple.
	const previousScopeRef = useRef<{
		workspaceId: string;
		userId: string;
	} | null>(null);

	// Latest props mirrored into a ref so the long-lived auth subscription
	// closure always sees the freshest tuple without re-subscribing on
	// every prop change.
	const latestPropsRef = useRef<{
		userId: string | null | undefined;
		workspaceId: string | null | undefined;
	}>({ userId, workspaceId });
	latestPropsRef.current = { userId, workspaceId };

	const generationRef = useRef(0);
	const bumpGeneration = () => {
		generationRef.current += 1;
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
				const props = latestPropsRef.current;
				const previous = previousScopeRef.current;
				const nextUserId = session?.user?.id ?? null;

				if (event === "SIGNED_OUT") {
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
					if (!nextUserId) return;
					if (previous && previous.userId !== nextUserId) {
						// Distinct user → clear the previous scope. Don't
						// touch the new scope; it'll prime on next select.
						const stalePrevious = previous;
						previousScopeRef.current = props.workspaceId
							? {
									workspaceId: props.workspaceId,
									userId: nextUserId,
								}
							: null;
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
	const prunedScopeRef = useRef<string | null>(null);
	useEffect(() => {
		if (!enablePruneOnMount) return;
		if (!userId || !workspaceId) return;
		const tupleKey = `${workspaceId}:${userId}`;
		if (prunedScopeRef.current === tupleKey) return;
		prunedScopeRef.current = tupleKey;
		void pruneImpl({
			workspaceId,
			cacheOwnerId: userId,
			maxAgeMs: DEFAULT_PRUNE_MAX_AGE_MS,
			maxConversations: DEFAULT_PRUNE_MAX_CONVERSATIONS,
			maxMessagesPerConversation: DEFAULT_PRUNE_MAX_MESSAGES_PER_CONVERSATION,
		}).catch(() => {
			// Defensive: prune is best-effort. Don't block app start.
		});
	}, [userId, workspaceId, enablePruneOnMount, pruneImpl]);

	return {
		getLifecycleGeneration: () => generationRef.current,
	};
};
