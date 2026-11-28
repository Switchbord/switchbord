import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
	plugins: [react()],
	test: {
		environment: "jsdom",
		setupFiles: ["./vitest.setup.ts"],
		alias: {
			"next/navigation": path.resolve(
				import.meta.dirname,
				"./__mocks__/next/navigation.ts",
			),
		},
	},
	resolve: {
		alias: {
			"@": path.resolve(import.meta.dirname, "./"),
			"@repo": path.resolve(import.meta.dirname, "../../packages"),
		},
	},
});
