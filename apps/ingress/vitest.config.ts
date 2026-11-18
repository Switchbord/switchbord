import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		environment: "node",
		// The artifact test builds with esbuild; keep it from skewing the benchmark.
		fileParallelism: false,
	},
});
