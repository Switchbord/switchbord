import { createAdminClient } from "@repo/database";
import {
	parseMediaRoutePath,
	type StorageObjectRef,
} from "@repo/storage/media-url";
import type { TemplateComponent } from "@repo/whatsapp";
import { publicUrlToStorageKey } from "@/lib/asset-url";

const IMAGE_HEADER_BUCKETS = [
	"workspace-assets",
	"workspace-attachments",
] as const;

/**
 * BORD-1109: `/api/media/<bucket>/<key>` link on the request's own origin.
 * Foreign origins are never treated as ours (they would reach Meta as-is).
 */
const routeRefForLink = (
	link: string,
	appOrigin: string | null | undefined,
): StorageObjectRef | null => {
	if (!appOrigin) return null;
	try {
		const url = new URL(link);
		if (url.origin !== new URL(appOrigin).origin) return null;
		const ref = parseMediaRoutePath(url.pathname);
		return ref &&
			(IMAGE_HEADER_BUCKETS as readonly string[]).includes(ref.bucket)
			? ref
			: null;
	} catch {
		return null;
	}
};

export const imageHeaderReferencesFromComponents = (
	components: readonly TemplateComponent[] | undefined,
): { readonly links: string[]; readonly mediaIds: string[] } => {
	const references = { links: [] as string[], mediaIds: [] as string[] };
	if (!components) return references;
	for (const component of components) {
		if (component.type !== "header") continue;
		for (const parameter of component.parameters ?? []) {
			const image = parameter.image;
			if (
				parameter.type !== "image" ||
				typeof image !== "object" ||
				image === null ||
				Array.isArray(image)
			) {
				continue;
			}
			const link = (image as { readonly link?: unknown }).link;
			if (typeof link === "string") {
				references.links.push(link);
			}
			const id = (image as { readonly id?: unknown }).id;
			if (typeof id === "string") {
				references.mediaIds.push(id);
			}
		}
	}
	return references;
};

const storageKeyCandidatesForImageHeaderLink = (link: string) => {
	const candidates = IMAGE_HEADER_BUCKETS.flatMap((bucket) => {
		const storageKey = publicUrlToStorageKey(link, bucket);
		return storageKey ? [{ bucket, storageKey, link }] : [];
	});
	if (candidates.length > 0) return candidates;
	try {
		const url = new URL(link);
		const marker = "/assets/";
		const index = url.pathname.indexOf(marker);
		if (index === -1) return [];
		const storageKey = decodeURIComponent(url.pathname.slice(index + 1));
		return IMAGE_HEADER_BUCKETS.map((bucket) => ({ bucket, storageKey, link }));
	} catch {
		return [];
	}
};

export const verifyWorkspaceImageHeaderLinks = async ({
	workspaceId,
	components,
	additionalLinks,
	appOrigin,
}: {
	readonly workspaceId: string;
	readonly components: readonly TemplateComponent[] | undefined;
	readonly additionalLinks?: readonly string[];
	/**
	 * BORD-1109: origin of the incoming request. With STORAGE_PRIVATE_MEDIA the
	 * asset library hands out `${origin}/api/media/<bucket>/<key>` URLs; those
	 * are accepted only on this origin and only for an asset row with that
	 * exact bucket + storage key. Omitted = route URLs are rejected.
	 */
	readonly appOrigin?: string | null;
}) => {
	const { links, mediaIds } = imageHeaderReferencesFromComponents(components);
	if (mediaIds.length > 0) {
		throw new Error("image_header_asset_not_found");
	}
	const linksToVerify = [...links, ...(additionalLinks ?? [])];
	if (linksToVerify.length === 0) {
		return;
	}

	const routeRefs = new Map(
		linksToVerify.map((link) => [link, routeRefForLink(link, appOrigin)]),
	);
	const linkCandidates = new Map(
		linksToVerify.map((link) => {
			const routeRef = routeRefs.get(link);
			return [
				link,
				routeRef
					? [{ bucket: routeRef.bucket, storageKey: routeRef.key, link }]
					: storageKeyCandidatesForImageHeaderLink(link),
			];
		}),
	);
	if (
		[...linkCandidates.values()].some((candidates) => candidates.length === 0)
	) {
		throw new Error("image_header_asset_not_found");
	}

	const storageKeys = [
		...new Set(
			[...linkCandidates.values()]
				.flat()
				.map((candidate) => candidate.storageKey),
		),
	];

	const admin = createAdminClient();
	// biome-ignore lint/suspicious/noExplicitAny: asset_files added by BORD-187 migration
	const { data, error } = await (admin as any)
		.from("asset_files")
		.select("bucket, storage_key, public_url, content_type")
		.eq("workspace_id", workspaceId)
		.eq("asset_type", "image")
		.in("storage_key", storageKeys);
	if (error) {
		throw error;
	}
	const assetsByIdentity = new Map(
		(data ?? []).map(
			(row: {
				readonly bucket?: string;
				readonly storage_key?: string;
				readonly public_url?: string;
				readonly content_type?: string;
			}) => [
				`${row.bucket ?? ""}\u0000${row.storage_key ?? ""}\u0000${row.public_url ?? ""}`,
				row,
			],
		),
	);
	const assetsByObject = new Map(
		(data ?? []).map(
			(row: {
				readonly bucket?: string;
				readonly storage_key?: string;
				readonly content_type?: string;
			}) => [`${row.bucket ?? ""}\u0000${row.storage_key ?? ""}`, row],
		),
	);
	for (const [link, candidates] of linkCandidates) {
		const routeRef = routeRefs.get(link);
		const asset = routeRef
			? (assetsByObject.get(`${routeRef.bucket}\u0000${routeRef.key}`) as
					| { readonly content_type?: string }
					| undefined)
			: candidates
					.map((candidate) =>
						assetsByIdentity.get(
							`${candidate.bucket}\u0000${candidate.storageKey}\u0000${link}`,
						),
					)
					.find(
						(
							row,
						): row is {
							readonly content_type?: string;
						} => Boolean(row),
					);
		if (!asset) {
			throw new Error("image_header_asset_not_found");
		}
		if (
			asset.content_type !== "image/jpeg" &&
			asset.content_type !== "image/png"
		) {
			throw new Error("unsupported_image_header_mime");
		}
	}
};
