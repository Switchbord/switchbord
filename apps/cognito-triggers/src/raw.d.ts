// `?raw` imports are bundled as text: esbuild via the raw-text plugin in
// scripts/bundle.ts, vitest natively.
declare module "*.html?raw" {
	const content: string;
	export default content;
}
