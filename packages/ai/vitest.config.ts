import { defineConfig } from "vitest/config";

// BORD-328: include `.eval.ts` files so the golden-prompt eval harness
// runs alongside the regular unit tests. Eval files are separated by
// suffix purely so a human scanning the tree can tell them apart.
export default defineConfig({
	test: {
		include: [
			"**/*.{test,spec}.?(c|m)[jt]s?(x)",
			"**/*.eval.?(c|m)[jt]s?(x)",
		],
	},
});
