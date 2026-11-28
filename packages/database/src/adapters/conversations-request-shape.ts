/**
 * Inbox request-shape helpers for the conversation read paths (BORD-1097 I1).
 *
 * - `runIndependentLoads`: runs independent read stages together
 *   (Promise.all). INBOX_PARALLEL_HYDRATE=0 is a kill switch that runs them one
 *   after another in array order (the pre-BORD-1097 waterfall shape).
 * - `fetchHydrationTemplatesForWorkspace`: the templates list used to map
 *   template messages and quick actions, loaded once per request (request
 *   memo) and optionally reused across requests for INBOX_TEMPLATE_CACHE_TTL_MS
 *   (unset/0 = off, max 30000). Template writes live outside the inbox read
 *   path, so there is no invalidation hook: an edit shows within one TTL.
 * - `isInboxPreviewEmbedEnabled`: INBOX_PREVIEW_EMBED=1 loads the list's
 *   latest-message previews with one embedded read per 200 conversations
 *   instead of one messages read per conversation. Default off.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";
import { createTtlReadCache } from "../read-cache";
import { memoizeInRequest } from "../request-scope";
import { fetchTemplatesForWorkspace } from "./templates";

export const isInboxParallelHydrateEnabled = (
	raw: string | undefined = process.env.INBOX_PARALLEL_HYDRATE,
): boolean => {
	const value = raw?.trim().toLowerCase();
	return !(
		value === "0" ||
		value === "off" ||
		value === "false" ||
		value === "no"
	);
};

/** INBOX_PREVIEW_EMBED: "1" / "true" / "on" turns it on; anything else is off. */
export const isInboxPreviewEmbedEnabled = (
	raw: string | undefined = process.env.INBOX_PREVIEW_EMBED,
): boolean => {
	const value = raw?.trim().toLowerCase();
	return value === "1" || value === "true" || value === "on";
};

/**
 * Runs independent loads in parallel (default) or, with the kill switch, in
 * array order. Rejects with the first failure like Promise.all.
 */
export const runIndependentLoads = async <T extends readonly unknown[] | []>(
	loads: { readonly [K in keyof T]: () => PromiseLike<T[K]> },
): Promise<{ -readonly [K in keyof T]: Awaited<T[K]> }> => {
	const thunks = loads as unknown as ReadonlyArray<() => PromiseLike<unknown>>;
	if (isInboxParallelHydrateEnabled()) {
		return Promise.all(thunks.map((load) => load())) as unknown as Promise<{
			-readonly [K in keyof T]: Awaited<T[K]>;
		}>;
	}
	const results: unknown[] = [];
	for (const load of thunks) {
		results.push(await load());
	}
	return results as unknown as { -readonly [K in keyof T]: Awaited<T[K]> };
};

type WorkspaceTemplates = Awaited<
	ReturnType<typeof fetchTemplatesForWorkspace>
>;

const workspaceTemplatesCache = createTtlReadCache<WorkspaceTemplates>({
	ttlEnvVar: "INBOX_TEMPLATE_CACHE_TTL_MS",
	maxEntries: 500,
});

export const fetchHydrationTemplatesForWorkspace = (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<WorkspaceTemplates> =>
	memoizeInRequest(`templates:${workspaceId}`, () =>
		workspaceTemplatesCache.get(workspaceId, () =>
			fetchTemplatesForWorkspace(admin, workspaceId),
		),
	);
