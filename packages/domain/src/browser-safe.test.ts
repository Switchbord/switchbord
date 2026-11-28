import { readdirSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { JobQueue } from "./queue";

/*
 * apps/app client components import values from the `@repo/domain` barrel.
 * A Node built-in imported anywhere in it (queue.ts had `node:crypto`) makes
 * Turbopack bundle its browser polyfill: crypto-browserify (~320 KB) plus
 * stream, util and buffer landed in /inbox, /journeys and the template routes.
 */
const srcDir = import.meta.dirname;
const packageJson = JSON.parse(
	readFileSync(path.join(srcDir, "../package.json"), "utf8"),
) as { sideEffects?: unknown };

const sourceFiles = (dir: string): string[] =>
	readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) return sourceFiles(full);
		return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)
			? [full]
			: [];
	});

const builtins = new Set(
	builtinModules.flatMap((name) => [name, `node:${name}`]),
);
const importSpecifiers = (source: string): string[] =>
	[
		...source.matchAll(
			/(?:^|\n)\s*(?:import|export)\s[^;]*?from\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|require\(\s*["']([^"']+)["']\s*\)/g,
		),
	].map((match) => match[1] ?? match[2] ?? match[3]);

describe("@repo/domain is browser-safe", () => {
	it("no source module imports a Node built-in", () => {
		const offenders = sourceFiles(srcDir).flatMap((file) =>
			importSpecifiers(readFileSync(file, "utf8"))
				.filter((specifier) => builtins.has(specifier))
				.map((specifier) => `${path.relative(srcDir, file)}: ${specifier}`),
		);
		expect(offenders).toEqual([]);
	});

	it('declares "sideEffects": false so unused barrel modules are dropped', () => {
		expect(packageJson.sideEffects).toBe(false);
	});

	it("JobQueue ids are unique UUIDs from Web Crypto", () => {
		const queue = new JobQueue();
		const ids = Array.from({ length: 50 }, () => queue.enqueue({}).id);
		for (const id of ids) {
			expect(id).toMatch(
				/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
			);
		}
		expect(new Set(ids).size).toBe(ids.length);
	});
});
