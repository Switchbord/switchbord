/**
 * Languine configuration for the Switchbord monorepo.
 *
 * Manages the app and marketing message bundles.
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
				"apps/app/messages/[locale].json",
				"apps/web/messages/[locale].json",
			],
		},
	},
};
