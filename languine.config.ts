/**
 * Languine configuration for the Switchbord monorepo.
 *
 * Manages translation files across the shared internationalization package
 * and the app-level message bundles.
 *
 * To run translations: LANGUINE_API_KEY=your_key npx languine@latest translate
 * Get your key from https://languine.ai/dashboard
 */

export default {
	locale: {
		source: "en",
		targets: ["it", "es", "de", "fr", "pt", "zh"],
	},
	files: {
		json: {
			include: [
				"packages/internationalization/dictionaries/[locale].json",
				"apps/app/messages/[locale].json",
				"apps/web/messages/[locale].json",
			],
		},
	},
};
