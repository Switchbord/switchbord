/**
 * BORD-1109: provider media links minted at send time.
 *
 * The send paths (outbox `message.dispatch`, the direct media sender) build
 * the Meta payload with the stored media link and persist that payload.
 * Right before the POST, `mintProviderMediaLinks` maps every media `link`
 * through `resolveProviderMediaUrl` (@repo/storage):
 *
 * - `/api/media/...` route URLs of the sending workspace: always presigned
 *   (the auth-gated route is never fetchable by Meta);
 * - other storage URLs (canonical S3, legacy MinIO hosts): presigned only
 *   with STORAGE_PRIVATE_MEDIA=true, otherwise unchanged (current behaviour);
 * - external links, other workspaces' objects, non-media buckets: unchanged.
 *
 * The presigned link is only ever put on the wire, never persisted.
 */
import { resolveProviderMediaUrl } from "@repo/storage";
import {
	type ProviderMediaLinkResolver,
	resolveProviderMediaLinks,
} from "@repo/whatsapp";

export const createProviderMediaLinkResolver = (scope: {
	readonly workspaceId: string;
	/**
	 * The row's media_s3_key. Only for a payload with exactly one link (a
	 * media message): it takes precedence over the URL for every link.
	 */
	readonly s3Key?: string | null;
}): ProviderMediaLinkResolver => {
	return (link) =>
		resolveProviderMediaUrl(link, {
			workspaceId: scope.workspaceId,
			s3Key: scope.s3Key ?? null,
		});
};

/** Resolve every media link of `value` for one send (see module comment). */
export const mintProviderMediaLinks = <T>(
	value: T,
	scope: Parameters<typeof createProviderMediaLinkResolver>[0],
): Promise<T> =>
	resolveProviderMediaLinks(value, createProviderMediaLinkResolver(scope));
