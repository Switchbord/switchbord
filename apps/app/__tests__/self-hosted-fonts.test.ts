// @vitest-environment node
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/*
 * Builds must never download fonts. next/font/google fetched Google Fonts during
 * `next build` and intermittently failed app/web builds (incl. a production
 * deploy), so every face is vendored and loaded with next/font/local.
 */
const repo = path.resolve(import.meta.dirname, "../../..");
const loaders = [
	"packages/design-system/lib/fonts.ts",
	"apps/web/lib/fonts.ts",
];
const fontDirs = ["packages/design-system/fonts", "apps/web/fonts"];

/*
 * The self-hosted faces are per-subset localFont families joined back into the
 * --font-* variables (lib/fonts.module.css), so a literal Google family name
 * matches no webfont any more and silently renders a system font instead.
 */
const familyNames = ["IBM Plex Sans", "JetBrains Mono", "Aleo", "VT323"].join(
	"|",
);
const familyLiteral = new RegExp(
	// A quoted name ("VT323", 'IBM Plex Sans Fallback', `Aleo`) ...
	`(["'\`])(?:${familyNames})(?: [^"'\`\\n]*)?\\1` +
		// ... or an unquoted one in a declaration (font-family: Aleo, serif).
		`|\\bfont(?:-family|Family)?\\s*[:=][^;\\n]*?\\b(?:${familyNames})\\b`,
	"g",
);
// Allowed: next/font/google's fallback faces ("IBM Plex Sans Fallback", ...)
// in the font modules. Not scanned: this file and the vendored font dirs
// (README.md and the OFL.txt licences name the families by design).
const fontModules = [
	"packages/design-system/lib/fonts.module.css",
	"apps/web/lib/fonts.module.css",
];
const fallbackFace = new RegExp(`(["'])(?:${familyNames}) Fallback\\1`, "g");
const notScanned = [
	"apps/app/__tests__/self-hosted-fonts.test.ts",
	...fontDirs,
].map((entry) => path.join(repo, entry));

const sourceFiles = (dir: string): string[] =>
	readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			return ["node_modules", ".next", ".turbo"].includes(entry.name)
				? []
				: sourceFiles(full);
		}
		return /\.(ts|tsx|js|jsx|mjs|cjs|css)$/.test(entry.name) ? [full] : [];
	});

describe("self-hosted fonts", () => {
	it("no app or package uses next/font/google", () => {
		const offenders = ["apps", "packages"]
			.flatMap((dir) => sourceFiles(path.join(repo, dir)))
			.filter((file) =>
				/["']next\/font\/google["']/.test(readFileSync(file, "utf8")),
			)
			.map((file) => path.relative(repo, file));
		expect(offenders).toEqual([]);
	});

	it("no app or package names a Google font family literally", () => {
		const offenders = ["apps", "packages"]
			.flatMap((dir) => sourceFiles(path.join(repo, dir)))
			.filter(
				(file) =>
					!notScanned.some(
						(entry) => file === entry || file.startsWith(entry + path.sep),
					),
			)
			.flatMap((file) => {
				const rel = path.relative(repo, file);
				const source = readFileSync(file, "utf8");
				const scanned = fontModules.includes(rel)
					? source.replace(fallbackFace, "")
					: source;
				return scanned
					.split("\n")
					.flatMap((line, index) =>
						[...line.matchAll(familyLiteral)].map(
							(match) => `${rel}:${index + 1}: ${match[0]}`,
						),
					);
			});
		expect(offenders).toEqual([]);
	});

	it.each(loaders)("%s points every src at a vendored woff2", (loader) => {
		const file = path.join(repo, loader);
		const source = readFileSync(file, "utf8");
		const paths = [...source.matchAll(/path: ["']([^"']+)["']/g)].map(
			(match) => match[1],
		);
		expect(paths.length).toBeGreaterThan(0);
		for (const src of paths) {
			const font = path.resolve(path.dirname(file), src);
			expect(existsSync(font), src).toBe(true);
			expect(readFileSync(font).subarray(0, 4).toString("latin1"), src).toBe(
				"wOF2",
			);
		}
		// One family per Google subset, each with its unicode-range and no
		// computed fallback (the fallback faces are next/font/google's own).
		const calls = source.split("localFont({").length - 1;
		expect(source.match(/prop: ["']unicode-range["']/g)).toHaveLength(calls);
		expect(source.match(/adjustFontFallback: false/g)).toHaveLength(calls);
	});

	it.each(fontDirs)("%s ships licences and matching hashes", (dir) => {
		const root = path.join(repo, dir);
		const readme = readFileSync(path.join(root, "README.md"), "utf8");
		const families = readdirSync(root).filter((name) =>
			statSync(path.join(root, name)).isDirectory(),
		);
		expect(families.length).toBeGreaterThan(0);
		for (const family of families) {
			expect(existsSync(path.join(root, family, "OFL.txt")), family).toBe(true);
			const woff2 = readdirSync(path.join(root, family)).filter((name) =>
				name.endsWith(".woff2"),
			);
			expect(woff2.length, family).toBeGreaterThan(0);
			for (const name of woff2) {
				const hash = createHash("sha256")
					.update(readFileSync(path.join(root, family, name)))
					.digest("hex");
				expect(readme, `${family}/${name}`).toContain(
					`| \`${family}/${name}\` | ${statSync(path.join(root, family, name)).size} | \`${hash}\` |`,
				);
			}
		}
	});
});
