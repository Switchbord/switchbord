// BORD-512 P2-B: tests for useInboxCacheLifecycle.
//
// Coverage matrix:
//   - SIGNED_OUT fires clear for the previously-observed scope.
//   - SIGNED_IN w/ a different userId fires clear for the previous scope.
//   - SIGNED_IN w/ the same userId (session refresh) does NOT clear.
//   - Workspace switch within the same user clears the previous workspace.
//   - Cold mount fires a prune (best-effort) without throwing.
//   - Failed clears are swallowed.
//   - Lifecycle generation counter increments on each clear.

import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
	clearWorkspaceCache,
	pruneForeignOwners,
	pruneWorkspaceCache,
} from "./prune";
import {
	getInboxCacheLifecycleGeneration,
	resetInboxCacheLifecycleGenerationForTests,
	useInboxCacheLifecycle,
} from "./use-cache-lifecycle";

type ClearImpl = typeof clearWorkspaceCache;
type PruneImpl = typeof pruneWorkspaceCache;
type PruneForeignOwnersImpl = typeof pruneForeignOwners;

interface ScriptedListener {
	emit: (
		event: string,
		session: { user?: { id?: string | null } } | null,
	) => void;
	unsubscribe: () => void;
}

const createScriptedAuthClient = () => {
	const listeners: Array<
		(event: string, session: { user?: { id?: string | null } } | null) => void
	> = [];
	const unsubscribed: Array<boolean> = [];

	const client = {
		auth: {
			onAuthStateChange: (
				callback: (
					event: string,
					session: { user?: { id?: string | null } } | null,
				) => void,
			) => {
				listeners.push(callback);
				const index = unsubscribed.length;
				unsubscribed.push(false);
				return {
					data: {
						subscription: {
							unsubscribe: () => {
								unsubscribed[index] = true;
							},
						},
					},
				};
			},
		},
	};

	const harness: ScriptedListener = {
		emit: (event, session) => {
			for (const listener of listeners) listener(event, session);
		},
		unsubscribe: () => {
			for (let i = 0; i < unsubscribed.length; i += 1) unsubscribed[i] = true;
		},
	};
	return { client, harness, listeners, unsubscribed };
};

describe("useInboxCacheLifecycle", () => {
	let clearImpl: ReturnType<typeof vi.fn> & ClearImpl;
	let pruneImpl: ReturnType<typeof vi.fn> & PruneImpl;
	let pruneForeignOwnersImpl: ReturnType<typeof vi.fn> & PruneForeignOwnersImpl;

	beforeEach(() => {
		clearImpl = vi.fn().mockResolvedValue(undefined) as typeof clearImpl;
		pruneImpl = vi.fn().mockResolvedValue({
			deletedMessages: 0,
			deletedConversations: 0,
			deletedSyncStates: 0,
		}) as typeof pruneImpl;
		pruneForeignOwnersImpl = vi.fn().mockResolvedValue({
			supportedByStore: true,
			deletedRows: 0,
			deletedMessages: 0,
			deletedConversations: 0,
			deletedSyncStates: 0,
			deletedOperators: 0,
			deletedMetadata: 0,
		}) as typeof pruneForeignOwnersImpl;
		// BORD-512 P2-B (review fix HIGH): the lifecycle generation
		// is a module-level counter; reset it between tests so a
		// clear in one case doesn't carry the count into the next.
		resetInboxCacheLifecycleGenerationForTests();
	});

	it("does not clear on initial mount with a fully populated tuple", async () => {
		const { client } = createScriptedAuthClient();
		renderHook(() =>
			useInboxCacheLifecycle({
				userId: "user-1",
				workspaceId: "ws-1",
				authClient: client,
				clearImpl,
				pruneImpl,
				enablePruneOnMount: false,
			}),
		);
		// Let the effects settle.
		await act(async () => {
			await Promise.resolve();
		});
		expect(clearImpl).not.toHaveBeenCalled();
	});

	it("clears the previously-observed scope on SIGNED_OUT", async () => {
		const { client, harness } = createScriptedAuthClient();
		renderHook(() =>
			useInboxCacheLifecycle({
				userId: "user-1",
				workspaceId: "ws-1",
				authClient: client,
				clearImpl,
				pruneImpl,
				enablePruneOnMount: false,
			}),
		);
		await act(async () => {
			await Promise.resolve();
		});

		await act(async () => {
			harness.emit("SIGNED_OUT", null);
			await Promise.resolve();
		});

		expect(clearImpl).toHaveBeenCalledTimes(1);
		expect(clearImpl).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			cacheOwnerId: "user-1",
			reason: "signed_out",
		});
	});

	it("clears the previous scope on SIGNED_IN with a different userId", async () => {
		const { client, harness } = createScriptedAuthClient();
		renderHook(() =>
			useInboxCacheLifecycle({
				userId: "user-1",
				workspaceId: "ws-1",
				authClient: client,
				clearImpl,
				pruneImpl,
				enablePruneOnMount: false,
			}),
		);
		await act(async () => {
			await Promise.resolve();
		});

		await act(async () => {
			harness.emit("SIGNED_IN", { user: { id: "user-2" } });
			await Promise.resolve();
		});

		expect(clearImpl).toHaveBeenCalledTimes(1);
		expect(clearImpl).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			cacheOwnerId: "user-1",
			reason: "user_switch",
		});
	});

	it("does NOT clear on SIGNED_IN with the same userId (session refresh)", async () => {
		const { client, harness } = createScriptedAuthClient();
		renderHook(() =>
			useInboxCacheLifecycle({
				userId: "user-1",
				workspaceId: "ws-1",
				authClient: client,
				clearImpl,
				pruneImpl,
				enablePruneOnMount: false,
			}),
		);
		await act(async () => {
			await Promise.resolve();
		});

		await act(async () => {
			harness.emit("SIGNED_IN", { user: { id: "user-1" } });
			harness.emit("TOKEN_REFRESHED", { user: { id: "user-1" } });
			harness.emit("INITIAL_SESSION", { user: { id: "user-1" } });
			await Promise.resolve();
		});

		expect(clearImpl).not.toHaveBeenCalled();
	});

	it("clears the previous workspace when workspaceId changes for the same user", async () => {
		const { client } = createScriptedAuthClient();
		const { rerender } = renderHook(
			(props: { workspaceId: string }) =>
				useInboxCacheLifecycle({
					userId: "user-1",
					workspaceId: props.workspaceId,
					authClient: client,
					clearImpl,
					pruneImpl,
					enablePruneOnMount: false,
				}),
			{ initialProps: { workspaceId: "ws-1" } },
		);
		await act(async () => {
			await Promise.resolve();
		});
		expect(clearImpl).not.toHaveBeenCalled();

		rerender({ workspaceId: "ws-2" });
		await act(async () => {
			await Promise.resolve();
		});

		expect(clearImpl).toHaveBeenCalledTimes(1);
		expect(clearImpl).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			cacheOwnerId: "user-1",
			reason: "workspace_switch",
		});
	});

	it("fires a prune pass on cold mount when enablePruneOnMount is true", async () => {
		const { client } = createScriptedAuthClient();
		renderHook(() =>
			useInboxCacheLifecycle({
				userId: "user-1",
				workspaceId: "ws-1",
				authClient: client,
				clearImpl,
				pruneImpl,
				enablePruneOnMount: true,
			}),
		);
		await waitFor(() => expect(pruneImpl).toHaveBeenCalledTimes(1));
		expect(pruneImpl).toHaveBeenCalledWith(
			expect.objectContaining({
				workspaceId: "ws-1",
				cacheOwnerId: "user-1",
				maxAgeMs: 30 * 24 * 60 * 60 * 1000,
				maxConversations: 250,
				maxMessagesPerConversation: 500,
			}),
		);
	});

	it("does not crash when prune rejects (best-effort)", async () => {
		const { client } = createScriptedAuthClient();
		pruneImpl.mockRejectedValueOnce(new Error("boom: dexie unavailable"));
		expect(() =>
			renderHook(() =>
				useInboxCacheLifecycle({
					userId: "user-1",
					workspaceId: "ws-1",
					authClient: client,
					clearImpl,
					pruneImpl,
					enablePruneOnMount: true,
				}),
			),
		).not.toThrow();
		await waitFor(() => expect(pruneImpl).toHaveBeenCalledTimes(1));
	});

	it("does not crash when clear rejects (best-effort)", async () => {
		const { client, harness } = createScriptedAuthClient();
		clearImpl.mockRejectedValueOnce(new Error("boom: dexie unavailable"));
		renderHook(() =>
			useInboxCacheLifecycle({
				userId: "user-1",
				workspaceId: "ws-1",
				authClient: client,
				clearImpl,
				pruneImpl,
				enablePruneOnMount: false,
			}),
		);
		await act(async () => {
			await Promise.resolve();
		});
		await act(async () => {
			harness.emit("SIGNED_OUT", null);
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(clearImpl).toHaveBeenCalledTimes(1);
	});

	it("does not clear on SIGNED_OUT when no previous tuple has been observed", async () => {
		const { client, harness } = createScriptedAuthClient();
		renderHook(() =>
			useInboxCacheLifecycle({
				userId: null,
				workspaceId: null,
				authClient: client,
				clearImpl,
				pruneImpl,
				enablePruneOnMount: false,
			}),
		);
		await act(async () => {
			await Promise.resolve();
		});
		await act(async () => {
			harness.emit("SIGNED_OUT", null);
			await Promise.resolve();
		});
		expect(clearImpl).not.toHaveBeenCalled();
	});

	it("bumps the lifecycle generation counter on each clear", async () => {
		const { client, harness } = createScriptedAuthClient();
		const { result, rerender } = renderHook(
			(props: { workspaceId: string }) =>
				useInboxCacheLifecycle({
					userId: "user-1",
					workspaceId: props.workspaceId,
					authClient: client,
					clearImpl,
					pruneImpl,
					enablePruneOnMount: false,
				}),
			{ initialProps: { workspaceId: "ws-1" } },
		);
		await act(async () => {
			await Promise.resolve();
		});
		expect(result.current.getLifecycleGeneration()).toBe(0);

		rerender({ workspaceId: "ws-2" });
		await act(async () => {
			await Promise.resolve();
		});
		expect(result.current.getLifecycleGeneration()).toBe(1);

		await act(async () => {
			harness.emit("SIGNED_OUT", null);
			await Promise.resolve();
		});
		expect(result.current.getLifecycleGeneration()).toBe(2);
	});

	it("unsubscribes the auth listener on unmount", async () => {
		const { client, unsubscribed } = createScriptedAuthClient();
		const { unmount } = renderHook(() =>
			useInboxCacheLifecycle({
				userId: "user-1",
				workspaceId: "ws-1",
				authClient: client,
				clearImpl,
				pruneImpl,
				enablePruneOnMount: false,
			}),
		);
		await act(async () => {
			await Promise.resolve();
		});
		unmount();
		expect(unsubscribed[0]).toBe(true);
	});

	// BORD-512 P2-B (review fix MEDIUM-2): cross-tab sign-out propagates
	// via Supabase as INITIAL_SESSION with session=null. Treat that as
	// a SIGNED_OUT equivalent so the previous scope is cleared rather
	// than waiting for the 30-day TTL prune.
	it("clears on INITIAL_SESSION with null user (cross-tab sign-out)", async () => {
		const { client, harness } = createScriptedAuthClient();
		renderHook(() =>
			useInboxCacheLifecycle({
				userId: "user-1",
				workspaceId: "ws-1",
				authClient: client,
				clearImpl,
				pruneImpl,
				enablePruneOnMount: false,
			}),
		);
		await act(async () => {
			await Promise.resolve();
		});
		await act(async () => {
			harness.emit("INITIAL_SESSION", null);
			await Promise.resolve();
		});
		expect(clearImpl).toHaveBeenCalledTimes(1);
		expect(clearImpl).toHaveBeenCalledWith(
			expect.objectContaining({
				workspaceId: "ws-1",
				cacheOwnerId: "user-1",
				reason: "signed_out",
			}),
		);
	});

	// BORD-512 P2-B (review fix MEDIUM-1): on user-switch we must NOT
	// pre-write a synthetic { props.workspaceId, nextUserId } tuple
	// because props.workspaceId still belongs to the OLD user at this
	// moment. Nulling previousScopeRef lets effect 1 record the new
	// tuple cleanly on the next render — no fictional workspace_switch
	// against an empty scope.
	it("does not emit a fictional workspace_switch after user_switch", async () => {
		const { client, harness } = createScriptedAuthClient();
		const { rerender } = renderHook(
			(props: { userId: string; workspaceId: string }) =>
				useInboxCacheLifecycle({
					userId: props.userId,
					workspaceId: props.workspaceId,
					authClient: client,
					clearImpl,
					pruneImpl,
					enablePruneOnMount: false,
				}),
			{ initialProps: { userId: "user-1", workspaceId: "ws-1" } },
		);
		await act(async () => {
			await Promise.resolve();
		});
		// User-switch event fires while workspace prop still belongs to user-1.
		await act(async () => {
			harness.emit("SIGNED_IN", { user: { id: "user-2" } });
			await Promise.resolve();
		});
		expect(clearImpl).toHaveBeenCalledTimes(1);
		expect(clearImpl).toHaveBeenLastCalledWith(
			expect.objectContaining({
				workspaceId: "ws-1",
				cacheOwnerId: "user-1",
				reason: "user_switch",
			}),
		);
		// Now the RSC re-renders with user-2's actual workspace.
		rerender({ userId: "user-2", workspaceId: "ws-2" });
		await act(async () => {
			await Promise.resolve();
		});
		// CRITICAL: no second clear with reason workspace_switch must
		// have fired. The previousScopeRef was nulled, so effect 1
		// just records { ws-2, user-2 } as the new baseline.
		expect(clearImpl).toHaveBeenCalledTimes(1);
		const reasons = clearImpl.mock.calls.map(
			(call) => (call[0] as { reason?: string }).reason,
		);
		expect(reasons).not.toContain("workspace_switch");
	});

	// BORD-512 P2-B (review fix HIGH): the module-scope generation
	// counter is the canonical signal consumers in other modules
	// (e.g. useConversationCacheEffect) use to bail mid-flight when
	// a lifecycle clear has fired. Confirm reads return the same
	// value as the hook's per-instance API.
	it("getInboxCacheLifecycleGeneration reads the module-scope counter", async () => {
		const { client, harness } = createScriptedAuthClient();
		const { result } = renderHook(() =>
			useInboxCacheLifecycle({
				userId: "user-1",
				workspaceId: "ws-1",
				authClient: client,
				clearImpl,
				pruneImpl,
				enablePruneOnMount: false,
			}),
		);
		await act(async () => {
			await Promise.resolve();
		});
		expect(getInboxCacheLifecycleGeneration()).toBe(0);
		expect(result.current.getLifecycleGeneration()).toBe(0);

		await act(async () => {
			harness.emit("SIGNED_OUT", null);
			await Promise.resolve();
		});
		expect(getInboxCacheLifecycleGeneration()).toBe(1);
		expect(result.current.getLifecycleGeneration()).toBe(1);
	});

	// BORD-785: defense-in-depth — the lifecycle hook must attach its
	// Supabase auth listener at mount time, NOT after userId/workspaceId
	// resolve. The actual production race the conditional-mount guarded
	// against was narrow (AppShell unmounts entirely when /sign-in is
	// reached, since /sign-in is in an unauthenticated layout group with
	// no AppShell), but mounting unconditionally removes the misleading
	// conditional and hardens against future refactors that could leave
	// the listener detached at the moment SIGNED_OUT fires.
	it("attaches auth listener exactly once at mount, even when initial userId is null (BORD-785)", async () => {
		const { client, harness, listeners } = createScriptedAuthClient();
		const { rerender } = renderHook(
			(props: { userId: string | null; workspaceId: string | null }) =>
				useInboxCacheLifecycle({
					userId: props.userId,
					workspaceId: props.workspaceId,
					authClient: client,
					clearImpl,
					pruneImpl,
					enablePruneOnMount: false,
				}),
			{
				initialProps: {
					userId: null,
					workspaceId: null,
				} as { userId: string | null; workspaceId: string | null },
			},
		);
		// Listener should be attached even with the null initial tuple.
		await act(async () => {
			await Promise.resolve();
		});
		// Pin the attach-once-at-mount invariant — this is the actual
		// BORD-785 contract. Without this assertion the test would pass
		// even if a future refactor re-subscribed on every prop change.
		expect(listeners).toHaveLength(1);

		// Simulate the AppShell hydration completing — props update with
		// the resolved tuple.
		rerender({ userId: "user-1", workspaceId: "ws-1" });
		await act(async () => {
			await Promise.resolve();
		});
		expect(clearImpl).not.toHaveBeenCalled();
		// The listener must still be the same one — no re-subscribe on
		// the rerender.
		expect(listeners).toHaveLength(1);

		// Now SIGNED_OUT arrives. The listener was attached BEFORE the
		// tuple resolved, so it's still alive and fires the clear.
		await act(async () => {
			harness.emit("SIGNED_OUT", null);
			await Promise.resolve();
		});
		expect(clearImpl).toHaveBeenCalledTimes(1);
		expect(clearImpl).toHaveBeenCalledWith(
			expect.objectContaining({
				workspaceId: "ws-1",
				cacheOwnerId: "user-1",
				reason: "signed_out",
			}),
		);
	});

	// BORD-785: symmetric race — SIGNED_OUT arriving during the
	// null-tuple window (before any truthy tuple was ever observed)
	// must be a no-op. The hook's `if (previous)` guard at the start
	// of the SIGNED_OUT handler is what makes this safe; this test
	// documents and locks in that contract.
	it("SIGNED_OUT in the null-tuple window is a no-op (BORD-785)", async () => {
		const { client, harness, listeners } = createScriptedAuthClient();
		renderHook(() =>
			useInboxCacheLifecycle({
				userId: null,
				workspaceId: null,
				authClient: client,
				clearImpl,
				pruneImpl,
				enablePruneOnMount: false,
			}),
		);
		await act(async () => {
			await Promise.resolve();
		});
		expect(listeners).toHaveLength(1);
		// Fire SIGNED_OUT before any tuple resolved.
		await act(async () => {
			harness.emit("SIGNED_OUT", null);
			await Promise.resolve();
		});
		// previousScopeRef was never populated, so nothing to clear.
		expect(clearImpl).not.toHaveBeenCalled();
	});

	// BORD-783 P2-D Part A: cold-mount fires pruneForeignOwners alongside
	// the existing pruneWorkspaceCache pass.
	it("fires pruneForeignOwners on cold mount with the active operator's id (BORD-783)", async () => {
		const { client } = createScriptedAuthClient();
		renderHook(() =>
			useInboxCacheLifecycle({
				userId: "user-1",
				workspaceId: "ws-1",
				authClient: client,
				clearImpl,
				pruneImpl,
				pruneForeignOwnersImpl,
				enablePruneOnMount: true,
				enablePeriodicPrune: false,
			}),
		);
		await act(async () => {
			await Promise.resolve();
		});
		expect(pruneImpl).toHaveBeenCalledTimes(1);
		expect(pruneForeignOwnersImpl).toHaveBeenCalledTimes(1);
		expect(pruneForeignOwnersImpl).toHaveBeenCalledWith({
			keepCacheOwnerId: "user-1",
		});
	});

	// BORD-783 P2-D Part A: pruneForeignOwners failure must NOT crash
	// the lifecycle hook. Best-effort contract.
	it("does not crash when pruneForeignOwners rejects (BORD-783)", async () => {
		const { client } = createScriptedAuthClient();
		pruneForeignOwnersImpl.mockRejectedValueOnce(
			new Error("boom: cross-owner prune failed"),
		);
		renderHook(() =>
			useInboxCacheLifecycle({
				userId: "user-1",
				workspaceId: "ws-1",
				authClient: client,
				clearImpl,
				pruneImpl,
				pruneForeignOwnersImpl,
				enablePruneOnMount: true,
				enablePeriodicPrune: false,
			}),
		);
		await act(async () => {
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(pruneForeignOwnersImpl).toHaveBeenCalledTimes(1);
		// Hook stayed alive; pruneImpl still fired.
		expect(pruneImpl).toHaveBeenCalledTimes(1);
	});

	// BORD-783 HIGH-3 fix (PR #1350 adversarial review): workspace switch
	// must NOT re-fire pruneForeignOwners. The keepCacheOwnerId (userId)
	// didn't change, so a redundant O(N) scan would be wasted. Effect 3b's
	// guard is keyed on userId only, not workspaceId.
	it("does not re-fire pruneForeignOwners on workspace switch within the same user (BORD-783)", async () => {
		const { client } = createScriptedAuthClient();
		const { rerender } = renderHook(
			(props: { userId: string; workspaceId: string }) =>
				useInboxCacheLifecycle({
					userId: props.userId,
					workspaceId: props.workspaceId,
					authClient: client,
					clearImpl,
					pruneImpl,
					pruneForeignOwnersImpl,
					enablePruneOnMount: true,
					enablePeriodicPrune: false,
				}),
			{ initialProps: { userId: "user-1", workspaceId: "ws-1" } },
		);
		await act(async () => {
			await Promise.resolve();
		});
		// Cold-mount fires both prune passes once.
		expect(pruneImpl).toHaveBeenCalledTimes(1);
		expect(pruneForeignOwnersImpl).toHaveBeenCalledTimes(1);

		// Workspace switch with same user.
		rerender({ userId: "user-1", workspaceId: "ws-2" });
		await act(async () => {
			await Promise.resolve();
		});
		// pruneImpl re-fires for the new (workspaceId, userId) tuple.
		expect(pruneImpl).toHaveBeenCalledTimes(2);
		// CRITICAL: pruneForeignOwners does NOT re-fire — same operator,
		// no new cross-owner residue to scan for.
		expect(pruneForeignOwnersImpl).toHaveBeenCalledTimes(1);

		// User switch (different operator): pruneForeignOwners DOES re-fire.
		rerender({ userId: "user-2", workspaceId: "ws-2" });
		await act(async () => {
			await Promise.resolve();
		});
		expect(pruneForeignOwnersImpl).toHaveBeenCalledTimes(2);
		expect(pruneForeignOwnersImpl).toHaveBeenLastCalledWith({
			keepCacheOwnerId: "user-2",
		});
	});

	// BORD-783 P2-D Part B: periodic re-prune fires both pruneWorkspaceCache
	// AND pruneForeignOwners after the interval elapses. Uses an injected
	// scheduler so the test can drive the interval deterministically without
	// real wall-clock waits.
	//
	// Effect 4 (own-scope prune) and Effect 4b (foreign-owner prune) each
	// register their own interval, so setInterval is called twice. The two
	// ticks are captured separately so the test can fire them independently.
	it("fires periodic re-prune after the interval (BORD-783)", async () => {
		const { client } = createScriptedAuthClient();
		const registeredTicks: Array<() => void> = [];
		const scheduler = {
			setInterval: vi.fn((fn: () => void, _ms: number) => {
				registeredTicks.push(fn);
				return registeredTicks.length;
			}),
			clearInterval: vi.fn(),
		};
		renderHook(() =>
			useInboxCacheLifecycle({
				userId: "user-1",
				workspaceId: "ws-1",
				authClient: client,
				clearImpl,
				pruneImpl,
				pruneForeignOwnersImpl,
				enablePruneOnMount: false,
				enablePeriodicPrune: true,
				periodicPruneIntervalMs: 1000,
				scheduler,
			}),
		);
		await act(async () => {
			await Promise.resolve();
		});
		// Two intervals registered: own-scope prune + foreign-owner prune.
		expect(scheduler.setInterval).toHaveBeenCalledTimes(2);
		expect(registeredTicks).toHaveLength(2);
		// Both intervals use the same period.
		expect(scheduler.setInterval.mock.calls[0]?.[1]).toBe(1000);
		expect(scheduler.setInterval.mock.calls[1]?.[1]).toBe(1000);

		// Cold-mount prune was disabled; nothing has run yet.
		expect(pruneImpl).not.toHaveBeenCalled();
		expect(pruneForeignOwnersImpl).not.toHaveBeenCalled();

		// Trigger both ticks — each prune pass fires once.
		registeredTicks[0]?.();
		registeredTicks[1]?.();
		await act(async () => {
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(pruneImpl).toHaveBeenCalledTimes(1);
		expect(pruneForeignOwnersImpl).toHaveBeenCalledTimes(1);
		expect(pruneForeignOwnersImpl).toHaveBeenCalledWith({
			keepCacheOwnerId: "user-1",
		});

		// Two more rounds of both ticks — counts advance.
		registeredTicks[0]?.();
		registeredTicks[1]?.();
		registeredTicks[0]?.();
		registeredTicks[1]?.();
		await act(async () => {
			await Promise.resolve();
		});
		expect(pruneImpl).toHaveBeenCalledTimes(3);
		expect(pruneForeignOwnersImpl).toHaveBeenCalledTimes(3);
	});

	// BORD-783 P2-D Part B: the own-scope periodic interval (Effect 4) is
	// recreated on workspace switch so we stop pruning a stale scope.
	// The foreign-owner periodic interval (Effect 4b) is NOT recreated
	// because workspace doesn't change the keepCacheOwnerId — avoiding
	// redundant O(N) scans on every workspace toggle (HIGH-3 fix from
	// PR #1350 adversarial review).
	it("recreates own-scope periodic interval on workspace switch but preserves the foreign-owner interval (BORD-783)", async () => {
		const { client } = createScriptedAuthClient();
		const scheduler = {
			setInterval: vi.fn(() => 99),
			clearInterval: vi.fn(),
		};
		const { rerender, unmount } = renderHook(
			(props: { userId: string; workspaceId: string }) =>
				useInboxCacheLifecycle({
					userId: props.userId,
					workspaceId: props.workspaceId,
					authClient: client,
					clearImpl,
					pruneImpl,
					pruneForeignOwnersImpl,
					enablePruneOnMount: false,
					enablePeriodicPrune: true,
					periodicPruneIntervalMs: 60_000,
					scheduler,
				}),
			{ initialProps: { userId: "user-1", workspaceId: "ws-1" } },
		);
		await act(async () => {
			await Promise.resolve();
		});
		// Two intervals on initial mount: Effect 4 + Effect 4b.
		expect(scheduler.setInterval).toHaveBeenCalledTimes(2);

		// Workspace switch: Effect 4 tears down + re-registers because its
		// deps include workspaceId. Effect 4b's deps DO NOT include
		// workspaceId, so its interval survives the rerender.
		rerender({ userId: "user-1", workspaceId: "ws-2" });
		await act(async () => {
			await Promise.resolve();
		});
		// One additional setInterval call (Effect 4 only).
		expect(scheduler.setInterval).toHaveBeenCalledTimes(3);
		// And one corresponding clearInterval (the old Effect 4 handle).
		expect(scheduler.clearInterval).toHaveBeenCalledTimes(1);

		// Unmount: both remaining intervals are cleared.
		unmount();
		expect(scheduler.clearInterval).toHaveBeenCalledTimes(3);
	});

	// BORD-783 P2-D Part B: when enablePeriodicPrune is false, the
	// scheduler is never touched. Lets tests opt out cleanly to avoid
	// setInterval leaks between cases.
	it("does not schedule periodic re-prune when enablePeriodicPrune is false (BORD-783)", async () => {
		const { client } = createScriptedAuthClient();
		const scheduler = {
			setInterval: vi.fn(() => 1),
			clearInterval: vi.fn(),
		};
		renderHook(() =>
			useInboxCacheLifecycle({
				userId: "user-1",
				workspaceId: "ws-1",
				authClient: client,
				clearImpl,
				pruneImpl,
				pruneForeignOwnersImpl,
				enablePruneOnMount: false,
				enablePeriodicPrune: false,
				scheduler,
			}),
		);
		await act(async () => {
			await Promise.resolve();
		});
		expect(scheduler.setInterval).not.toHaveBeenCalled();
	});
});
