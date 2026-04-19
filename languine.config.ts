/**
 * Languine configuration for the Switchbord monorepo.
 *
 * Manages translation files across the shared internationalization package
 * and the app-level message bundles.
 */

export default {
	locale: {
		source: "en",
		targets: ["es", "de", "zh", "fr", "pt", "it"],
	},
	files: {
		json: {
			include: [
				"packages/internationalization/dictionaries/[locale].json",
				"apps/app/messages/[locale].json",
			],
		},
	},
};
