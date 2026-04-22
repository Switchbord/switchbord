/**
 * BORD-326: Helper hook for pages to publish their `PageContext` to the
 * Margaret store. Call this once per mount (and whenever the relevant
 * state changes). The store is singleton-scoped to the client runtime,
 * so the most recent publisher wins — which matches the user's notion of
 * "the page I'm currently on".
 */
"use client";

import type { PageContext } from "@repo/ai";
import { useEffect } from "react";
import { useMargaretContextStore } from "./use-margaret-context";

/**
 * Publish a `PageContext` to the Margaret store. The context is stringified
 * for the dependency list so that semantically equal objects don't re-fire
 * the effect — fine for the small, serialisable payloads we publish here.
 */
export function usePublishMargaretContext(ctx: PageContext): void {
	const setContext = useMargaretContextStore((s) => s.setContext);
	// biome-ignore lint/correctness/useExhaustiveDependencies: stringified payload is the canonical identity.
	useEffect(() => {
		setContext(ctx);
	}, [JSON.stringify(ctx), setContext]);
}
