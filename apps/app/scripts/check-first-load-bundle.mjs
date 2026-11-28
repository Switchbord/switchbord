#!/usr/bin/env node
/**
 * First-load bundle guard for apps/app. Run it after `next build`:
 *
 *   node apps/app/scripts/check-first-load-bundle.mjs
 *
 * It reads `.next/diagnostics/route-bundle-stats.json` and fails when a
 * route's first-load JS contains a module that must stay out of it:
 *
 * - /inbox must not ship the Node crypto polyfill (crypto-browserify, marked by
 *   `createDiffieHellman`). A client value import from the `@repo/domain`
 *   barrel pulled it in through `node:crypto` in `packages/domain/src/queue.ts`.
 * - /sign-in must not ship zod (marked by its `invalid_type` issue code). A
 *   client module that calls a `createEnv` `keys()` helper pulls it into every
 *   route.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

export const FIRST_LOAD_RULES = [
	{
		route: "/inbox",
		marker: "createDiffieHellman",
		module: "the Node crypto polyfill (crypto-browserify)",
	},
	{
		route: "/sign-in/[[...sign-in]]",
		marker: "invalid_type",
		module: "zod",
	},
];

/**
 * @param {{ route: string, firstLoadChunkPaths: string[] }[]} stats
 * @param {(chunkPath: string) => string} readChunk
 * @param {typeof FIRST_LOAD_RULES} [rules]
 * @returns {{ route: string, module: string, marker: string, chunk: string | null }[]}
 *   one entry per offending chunk; `chunk: null` when the route is missing
 *   from the stats (a renamed route must not silently pass).
 */
export const findFirstLoadViolations = (
	stats,
	readChunk,
	rules = FIRST_LOAD_RULES,
) =>
	rules.flatMap((rule) => {
		const entry = stats.find((candidate) => candidate.route === rule.route);
		if (!entry) {
			return [{ ...rule, chunk: null }];
		}
		return entry.firstLoadChunkPaths
			.filter((chunk) => readChunk(chunk).includes(rule.marker))
			.map((chunk) => ({ ...rule, chunk }));
	});

const main = () => {
	const appDir = path.resolve(
		path.dirname(fileURLToPath(import.meta.url)),
		"..",
	);
	const statsFile = path.join(
		appDir,
		".next/diagnostics/route-bundle-stats.json",
	);
	let stats;
	try {
		stats = JSON.parse(readFileSync(statsFile, "utf8"));
	} catch (error) {
		console.error(
			`[bundle-check] Cannot read ${path.relative(process.cwd(), statsFile)}. Run \`next build\` for apps/app first.`,
		);
		console.error(error instanceof Error ? error.message : error);
		process.exit(1);
	}

	const cache = new Map();
	const readChunk = (chunk) => {
		if (!cache.has(chunk)) {
			cache.set(chunk, readFileSync(path.join(appDir, chunk)));
		}
		return cache.get(chunk).toString("utf8");
	};

	for (const rule of FIRST_LOAD_RULES) {
		const entry = stats.find((candidate) => candidate.route === rule.route);
		if (!entry) continue;
		let raw = 0;
		let gzip = 0;
		for (const chunk of entry.firstLoadChunkPaths) {
			readChunk(chunk);
			const bytes = cache.get(chunk);
			raw += bytes.length;
			gzip += gzipSync(bytes, { level: 9 }).length;
		}
		console.log(
			`[bundle-check] ${rule.route}: first-load JS ${(raw / 1024).toFixed(0)} KB raw, ${(gzip / 1024).toFixed(0)} KB gzip (${entry.firstLoadChunkPaths.length} chunks)`,
		);
	}

	const violations = findFirstLoadViolations(stats, readChunk);
	if (violations.length === 0) {
		console.log("[bundle-check] OK");
		return;
	}
	for (const violation of violations) {
		console.error(
			violation.chunk
				? `[bundle-check] ${violation.route} first-load chunk ${violation.chunk} contains ${violation.module} (found "${violation.marker}").`
				: `[bundle-check] ${violation.route} is missing from route-bundle-stats.json; update FIRST_LOAD_RULES if the route moved.`,
		);
	}
	process.exit(1);
};

if (
	process.argv[1] &&
	path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
	main();
}
