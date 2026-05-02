import type { MetadataRoute } from "next";
import { getAllChangelog } from "@/lib/changelog";

const BASE = "https://switchbord.ai";

const STATIC_ROUTES = [
	"",
	"/product",
	"/solutions",
	"/pricing",
	"/security",
	"/customers",
	"/compare/respond-io",
	"/compare/charles",
	"/changelog",
	"/legal/terms",
	"/legal/privacy",
];

const CUSTOMER_SLUGS = ["gbvai"];

export default function sitemap(): MetadataRoute.Sitemap {
	const staticEntries: MetadataRoute.Sitemap = STATIC_ROUTES.map((route) => ({
		url: `${BASE}${route}`,
		lastModified: new Date(),
		changeFrequency: "weekly" as const,
		priority: route === "" ? 1.0 : 0.8,
	}));

	const changelogEntries: MetadataRoute.Sitemap = getAllChangelog().map(
		(entry) => ({
			url: `${BASE}/changelog/${entry.slug}`,
			lastModified: new Date(entry.date),
			changeFrequency: "never" as const,
			priority: 0.6,
		}),
	);

	const customerEntries: MetadataRoute.Sitemap = CUSTOMER_SLUGS.map((slug) => ({
		url: `${BASE}/customers/${slug}`,
		lastModified: new Date(),
		changeFrequency: "monthly" as const,
		priority: 0.7,
	}));

	return [...staticEntries, ...changelogEntries, ...customerEntries];
}
