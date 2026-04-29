import { getPublicUrl } from "@repo/storage";

const escapeRegex = (value: string) =>
	value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const publicUrlToStorageKey = (
	publicUrl: string,
	bucket: string,
): string | null => {
	const marker = `/${bucket}/`;
	try {
		const url = new URL(publicUrl);
		const index = url.pathname.indexOf(marker);
		if (index === -1) {
			return null;
		}
		return decodeURIComponent(url.pathname.slice(index + marker.length));
	} catch {
		const index = publicUrl.indexOf(marker);
		if (index === -1) {
			return null;
		}
		return publicUrl.slice(index + marker.length);
	}
};

export const isStoragePublicUrl = (input: string, bucket: string): boolean => {
	const key = publicUrlToStorageKey(input, bucket);
	if (!key) {
		return false;
	}
	const expected = getPublicUrl(bucket, key);
	return new RegExp(`^${escapeRegex(expected)}(?:[?#].*)?$`).test(input);
};
