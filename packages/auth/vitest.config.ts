import { defineConfig } from "vitest/config";

export default defineConfig({
	resolve: {
		alias: {
			// The auth components import design-system primitives; resolve them
			// from the workspace like apps/app does (markup fixture tests).
			"@repo/design-system": new URL("../design-system", import.meta.url)
				.pathname,
		},
	},
	oxc: {
		jsx: { runtime: "automatic" },
	},
	test: {
		environment: "node",
	},
});
