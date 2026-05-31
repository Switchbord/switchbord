// BORD-781 P2-C-2: StrictMode regression test.
//
// The original P2-C-2 implementation used `useMemo` to construct the
// bridge. In React 18 StrictMode (which Next.js 16 enables by default
// in dev) the useEffect lifecycle runs setup → cleanup → setup, which
// disposed the freshly-built bridge and re-used the now-disposed
// instance for the rest of the component's life. The cleanup that
// called `bridge.dispose()` left the only-reachable bridge permanently
// non-functional in dev.
//
// The fix moved the bridge construction INTO the effect itself, using
// `useState` to expose the value to consumers. This test pins the fix
// by mounting a tiny consumer hook inside <React.StrictMode> and
// asserting that:
//   (a) the bridge ends up alive (disposed === false) after the
//       double-effect cycle settles;
//   (b) the bridge can still dispatch events post-settle.
//
// Without the fix, the test fails: the bridge would be disposed and
// any dispatch would short-circuit.

import { act, renderHook } from "@testing-library/react";
import { StrictMode, useEffect, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { createMemoryInboxCacheStore } from "../../lib/inbox-cache/memory-store";
import {
	bridgeRealtimeBroadcastsToCache,
	type RealtimeCacheBridge,
} from "./realtime-cache-bridge";

// Mirror the build-in-effect pattern from inbox-workspace.tsx.
const useBridgeUnderTest = (
	workspaceId: string,
	cacheOwnerId: string,
	syncImpl: ReturnType<typeof vi.fn>,
) => {
	const [bridge, setBridge] = useState<RealtimeCacheBridge | null>(null);
	useEffect(() => {
		const built = bridgeRealtimeBroadcastsToCache({
			workspaceId,
			cacheOwnerId,
			store: createMemoryInboxCacheStore(),
			syncImpl:
				syncImpl as unknown as typeof import("../../lib/inbox-cache/conversation-sync")["syncConversationMessages"],
		});
		// React `useState` treats functions passed to the setter as
		// updater callbacks. The bridge IS a function, so we must wrap
		// the setter call in a thunk so React stores the bridge itself.
		// (This is also the pattern inbox-workspace.tsx uses.)
		setBridge(() => built);
		return () => {
			built.dispose();
		};
	}, [workspaceId, cacheOwnerId, syncImpl]);
	return bridge;
};

describe("bridgeRealtimeBroadcastsToCache — StrictMode safety", () => {
	it("survives the StrictMode setup→cleanup→setup mount cycle without permanent disposal", async () => {
		const syncImpl = vi.fn(async () => ({
			newMessages: [],
			cacheWriteMs: 0,
			status: "ok" as const,
		}));

		const { result } = renderHook(
			() => useBridgeUnderTest("ws-1", "owner-1", syncImpl),
			{ wrapper: StrictMode },
		);

		// Allow the double-effect cycle to settle.
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 0));
		});

		const bridge = result.current;
		expect(bridge).not.toBeNull();
		if (!bridge) throw new Error("unreachable");
		expect(bridge.disposed).toBe(false);

		// Dispatch should still drive syncImpl post-settle.
		await act(async () => {
			await bridge({ conversationId: "conv-1" });
		});
		expect(syncImpl).toHaveBeenCalledTimes(1);
	});

	it("disposes the bridge when the StrictMode-mounted component truly unmounts", async () => {
		const syncImpl = vi.fn(async () => ({
			newMessages: [],
			cacheWriteMs: 0,
			status: "ok" as const,
		}));

		const { result, unmount } = renderHook(
			() => useBridgeUnderTest("ws-1", "owner-1", syncImpl),
			{ wrapper: StrictMode },
		);

		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
		const bridge = result.current;
		expect(bridge).not.toBeNull();
		if (!bridge) throw new Error("unreachable");
		expect(bridge.disposed).toBe(false);

		unmount();
		expect(bridge.disposed).toBe(true);

		// Post-unmount dispatch should NOT drive syncImpl.
		await act(async () => {
			await bridge({ conversationId: "conv-2" });
		});
		expect(syncImpl).not.toHaveBeenCalled();
	});

	it("disposes the OLD bridge and builds a NEW one when deps change (workspace switch)", async () => {
		const syncImpl = vi.fn(async () => ({
			newMessages: [],
			cacheWriteMs: 0,
			status: "ok" as const,
		}));

		const { result, rerender } = renderHook(
			({ ws }: { ws: string }) => useBridgeUnderTest(ws, "owner-1", syncImpl),
			{ wrapper: StrictMode, initialProps: { ws: "ws-1" } },
		);

		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
		const firstBridge = result.current;
		expect(firstBridge).not.toBeNull();
		if (!firstBridge) throw new Error("unreachable");
		expect(firstBridge.disposed).toBe(false);

		// Switch workspaces.
		rerender({ ws: "ws-2" });
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 0));
		});

		const secondBridge = result.current;
		expect(secondBridge).not.toBeNull();
		if (!secondBridge) throw new Error("unreachable");
		expect(secondBridge).not.toBe(firstBridge);
		expect(firstBridge.disposed).toBe(true);
		expect(secondBridge.disposed).toBe(false);
	});
});
