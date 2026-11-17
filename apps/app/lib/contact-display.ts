import { resolveMediaDisplayUrl } from "@repo/storage/media-url";

type WithAvatar = { readonly avatarUrl?: string | null };

/**
 * BORD-1128: contacts.avatar_url holds the canonical storage URL, and the
 * shared @repo/database mapper returns it unchanged because apps/api
 * serializes the same Contact objects to API-key clients (canonical-URL
 * contract; API fetchability is the presigned-URL follow-up from BORD-1109).
 *
 * The app maps it here, at each boundary that hands contacts to the browser,
 * to the authorized /api/media path under STORAGE_PRIVATE_MEDIA. External
 * URLs, null and flag off return the same object, untouched.
 */
export const withContactDisplayMedia = <
	T extends WithAvatar | null | undefined,
>(
	contact: T,
): T => {
	const stored = contact?.avatarUrl;
	if (!contact || !stored) return contact;
	const avatarUrl = resolveMediaDisplayUrl(stored);
	return avatarUrl === stored ? contact : { ...contact, avatarUrl };
};

/** Maps `conversation.contact` with {@link withContactDisplayMedia}. */
export const withConversationContactDisplayMedia = <
	T extends { readonly contact?: WithAvatar | null },
>(
	conversation: T,
): T => {
	const contact = withContactDisplayMedia(conversation.contact);
	return contact === conversation.contact
		? conversation
		: { ...conversation, contact };
};
