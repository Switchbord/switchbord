import { defineConfig } from "vitest/config";
import { resolve } from "node:path";

// BORD-328: include `.eval.ts` files so the golden-prompt eval harness
// runs alongside the regular unit tests. Eval files are separated by
// suffix purely so a human scanning the tree can tell them apart.
export default defineConfig({
	resolve: {
		alias: {
			// BORD-565: resolve workspace packages for vitest
			"@repo/domain": resolve(__dirname, "../../packages/domain/src/index.ts"),
			"@repo/database": resolve(__dirname, "../../packages/database/src/index.ts"),
		},
	},
	test: {
		include: [
			"**/*.{test,spec}.?(c|m)[jt]s?(x)",
			"**/*.eval.?(c|m)[jt]s?(x)",
		],
	},
});
