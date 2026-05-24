"use client";

// BORD-512 P2-B: client-side mount point for the inbox cache lifecycle
// hook. The AppShell (a server component) renders this next to
// `UserIdentify` so the hook receives the resolved (userId, workspaceId)
// tuple as soon as the operator-app shell hydrates.
//
// Like `UserIdentify`, this renders nothing — it exists purely for its
// side effects (subscribe to Supabase auth, react to workspace switch,
// fire prune on cold mount).

import { useInboxCacheLifecycle } from "@/lib/inbox-cache/use-cache-lifecycle";

interface InboxCacheLifecycleProps {
	userId: string | null;
	workspaceId: string | null;
}

export const InboxCacheLifecycle = ({
	userId,
	workspaceId,
}: InboxCacheLifecycleProps) => {
	useInboxCacheLifecycle({ userId, workspaceId });
	return null;
};
