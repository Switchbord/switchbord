import { defineConfig } from "tsup";

export default defineConfig({
	entry: ["src/worker.ts"],
	format: ["esm"],
	outDir: "dist",
	clean: true,
	sourcemap: true,
	target: "node20",
});
