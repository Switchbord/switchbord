import { defineConfig } from "tsup";

/**
 * Lambda bundle (ADR Q §3.4): one self-contained ESM file, dist/handler.mjs,
 * for nodejs22.x arm64 with handler `handler.handler`. Everything is bundled
 * (the @repo/queue TypeScript sources and the pinned AWS SDK), so the zip does
 * not depend on the SDK version preinstalled in the Lambda runtime.
 * `pnpm --filter ingress package` then zips it deterministically.
 */
export default defineConfig({
	entry: { handler: "src/handler.ts" },
	outDir: "dist",
	format: ["esm"],
	platform: "node",
	target: "node22",
	bundle: true,
	noExternal: [/.*/],
	splitting: false,
	sourcemap: false,
	minify: true,
	clean: true,
	dts: false,
	// dist/metafile-esm.json: what got bundled (the zip holds handler.mjs only).
	metafile: true,
	outExtension: () => ({ js: ".mjs" }),
	// Bundled CommonJS code calls require() for node built-ins; ESM has none.
	banner: {
		js: 'import{createRequire as __sb12CreateRequire}from"node:module";const require=__sb12CreateRequire(import.meta.url);',
	},
	esbuildOptions(options) {
		// Prefer the packages' ESM builds (smaller, tree-shakable).
		options.mainFields = ["module", "main"];
	},
});
