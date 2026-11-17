import { getWorkspaceRole } from "@repo/database";

/**
 * Workspace membership check for the /api/media route (BORD-1109).
 *
 * Positive answers are cached per instance for 30 s so an inbox full of
 * images does not cost one DB round trip per image; negative answers are
 * never cached. Revocation bound for a removed member: up to 30 s to mint
 * new URLs, plus the presign TTL (≤ STORAGE_MEDIA_URL_TTL_SECONDS) for URLs
 * already minted, plus the browser's private object cache.
 */
export const MEDIA_MEMBERSHIP_CACHE_TTL_MS = 30_000;
export const MEDIA_MEMBERSHIP_CACHE_MAX = 1000;

const membershipCache = new Map<string, number>();

export const isWorkspaceMemberCached = async (
	userId: string,
	workspaceId: string,
	now: number = Date.now(),
): Promise<boolean> => {
	const cacheKey = `${userId}:${workspaceId}`;
	const expiresAt = membershipCache.get(cacheKey);
	if (expiresAt && expiresAt > now) return true;
	const role = await getWorkspaceRole(userId, workspaceId);
	if (!role) {
		membershipCache.delete(cacheKey);
		return false;
	}
	if (membershipCache.size >= MEDIA_MEMBERSHIP_CACHE_MAX) {
		membershipCache.clear();
	}
	membershipCache.set(cacheKey, now + MEDIA_MEMBERSHIP_CACHE_TTL_MS);
	return true;
};

/** Test seams. */
export const clearMediaMembershipCacheForTests = () => membershipCache.clear();
export const mediaMembershipCacheSizeForTests = () => membershipCache.size;
