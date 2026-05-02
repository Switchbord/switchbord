import merge from "lodash.merge";
import type { Metadata } from "next";

type MetadataGenerator = Omit<Metadata, "description" | "title"> & {
	title: string;
	description: string;
	image?: string;
	/**
	 * Absolute pathname for this page, e.g. "/pricing" or "/changelog/v0-15".
	 * When provided, `alternates.canonical` and `alternates.languages` are
	 * automatically generated for all supported locales. Locale switching is
	 * cookie-based (no path prefix), so every locale points to the same URL —
	 * this is valid per Google's cookie-based i18n guidance.
	 */
	pathname?: string;
};

const applicationName = "Switchbord";
const author: Metadata["authors"] = {
	name: "Switchbord",
	url: "https://switchbord.ai/",
};
const publisher = "Switchbord";
const twitterHandle = "@switchbord_ai";
const protocol = process.env.NODE_ENV === "production" ? "https" : "http";
const productionUrl = process.env.VERCEL_PROJECT_PRODUCTION_URL;

const SITE_URL = "https://switchbord.ai";

/** All locales served by the marketing site (cookie-based switching). */
const LOCALES = ["en", "it", "es", "de", "fr", "pt", "zh"] as const;

export const createMetadata = ({
	title,
	description,
	image,
	pathname,
	...properties
}: MetadataGenerator): Metadata => {
	const parsedTitle = `${title} | ${applicationName}`;

	// Build alternates when a pathname is supplied
	const alternates: Metadata["alternates"] = pathname
		? {
				canonical: `${SITE_URL}${pathname}`,
				languages: Object.fromEntries([
					...LOCALES.map((locale) => [locale, `${SITE_URL}${pathname}`]),
					["x-default", `${SITE_URL}${pathname}`],
				]),
			}
		: undefined;

	const defaultMetadata: Metadata = {
		title: parsedTitle,
		description,
		applicationName,
		metadataBase: productionUrl
			? new URL(`${protocol}://${productionUrl}`)
			: undefined,
		authors: [author],
		creator: author.name,
		formatDetection: {
			telephone: false,
		},
		appleWebApp: {
			capable: true,
			statusBarStyle: "default",
			title: parsedTitle,
		},
		openGraph: {
			title: parsedTitle,
			description,
			type: "website",
			siteName: applicationName,
			locale: "en_US",
		},
		publisher,
		twitter: {
			card: "summary_large_image",
			creator: twitterHandle,
		},
		...(alternates ? { alternates } : {}),
	};

	const metadata: Metadata = merge(defaultMetadata, properties);

	if (image && metadata.openGraph) {
		metadata.openGraph.images = [
			{
				url: image,
				width: 1200,
				height: 630,
				alt: title,
			},
		];
	}

	return metadata;
};
