// @vitest-environment node
/**
 * Static guard for BORD-1126 (radix-ui/primitives#3963): fail if a Radix
 * primitive that the app can load composes a ref with an inline function, or
 * uses a render-inline `composeRefs(...)` as a ref. Under React 19 both give
 * the ref a new identity on every render, which detaches and re-attaches it
 * on every commit and can loop until React #185 ("Maximum update depth
 * exceeded"). This catches a silent `radix-ui` downgrade and stale transitive
 * copies (vaul and cmdk bring their own `@radix-ui/react-dialog` chain).
 */
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"../../..",
);
const designSystemDir = path.join(repoRoot, "packages/design-system");

/**
 * Entry points we ship that depend on Radix primitives. apps/app has no direct
 * cmdk dependency; it renders the design system's Command components, so the
 * design system's cmdk is the only copy the app can load.
 */
const ROOTS: Array<{ from: string; name: string }> = [
	{ from: designSystemDir, name: "radix-ui" },
	{ from: designSystemDir, name: "vaul" },
	{ from: designSystemDir, name: "cmdk" },
];

/** Resolve an installed package directory with Node's lookup paths. */
function resolvePackageDir(fromDir: string, name: string): string | null {
	const lookupPaths =
		createRequire(path.join(fromDir, "package.json")).resolve.paths(name) ?? [];
	for (const base of lookupPaths) {
		const candidate = path.join(base, name, "package.json");
		if (existsSync(candidate)) {
			return realpathSync(path.dirname(candidate));
		}
	}
	return null;
}

type PackageJson = {
	name: string;
	version: string;
	dependencies?: Record<string, string>;
};

function readPackageJson(dir: string): PackageJson {
	return JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));
}

/** Every `@radix-ui/react-*` package reachable from the roots, keyed by real path. */
function collectRadixPackages(): Map<string, PackageJson> {
	const found = new Map<string, PackageJson>();
	const visited = new Set<string>();
	const queue: string[] = [];
	for (const root of ROOTS) {
		const dir = resolvePackageDir(root.from, root.name);
		if (!dir) {
			throw new Error(`cannot resolve ${root.name} from ${root.from}`);
		}
		queue.push(dir);
	}
	while (queue.length > 0) {
		const dir = queue.shift() as string;
		if (visited.has(dir)) {
			continue;
		}
		visited.add(dir);
		const pkg = readPackageJson(dir);
		if (pkg.name.startsWith("@radix-ui/react-")) {
			found.set(dir, pkg);
		}
		for (const dep of Object.keys(pkg.dependencies ?? {})) {
			if (dep === "radix-ui" || dep.startsWith("@radix-ui/react-")) {
				const depDir = resolvePackageDir(dir, dep);
				if (depDir) {
					queue.push(depDir);
				}
			}
		}
	}
	return found;
}

function distFiles(dir: string): string[] {
	const dist = path.join(dir, "dist");
	if (!existsSync(dist)) {
		return [];
	}
	return readdirSync(dist, { recursive: true, encoding: "utf8" })
		.filter((file) => /\.(c|m)?js$/.test(file))
		.map((file) => path.join(dist, file));
}

/** Text between the parenthesis at `open` and its matching close. */
function callArguments(source: string, open: number): string {
	let depth = 0;
	for (let i = open; i < source.length; i++) {
		if (source[i] === "(") {
			depth++;
		} else if (source[i] === ")") {
			depth--;
			if (depth === 0) {
				return source.slice(open + 1, i);
			}
		}
	}
	return source.slice(open + 1);
}

/** Unstable composed-ref call sites in a bundled source file. */
function findUnstableComposedRefs(source: string): string[] {
	const hits: string[] = [];
	for (const match of source.matchAll(/\buseComposedRefs\)?\(/g)) {
		const args = callArguments(source, match.index + match[0].length - 1);
		if (/=>|\bfunction\b/.test(args)) {
			hits.push(`useComposedRefs(${args.replace(/\s+/g, " ").slice(0, 120)})`);
		}
	}
	for (const match of source.matchAll(/\bref:\s*(\(0,\s*)?composeRefs\)?\(/g)) {
		const args = callArguments(source, match.index + match[0].length - 1);
		hits.push(`ref: composeRefs(${args.replace(/\s+/g, " ").slice(0, 120)})`);
	}
	return hits;
}

describe("Radix composed-ref guard (BORD-1126)", () => {
	const packages = collectRadixPackages();
	const byName = (name: string) =>
		[...packages.entries()].filter(([, pkg]) => pkg.name === name);

	it("detects the patterns it guards against", () => {
		expect(
			findUnstableComposedRefs(
				"const composedRefs = useComposedRefs(forwardedRef, (node) => setScrollArea(node));",
			),
		).toHaveLength(1);
		expect(
			findUnstableComposedRefs(
				"ref: composeRefs(forwardedRef, context.triggerRef),",
			),
		).toHaveLength(1);
		expect(
			findUnstableComposedRefs(
				"const composedRefs = useComposedRefs(forwardedRef, setScrollArea);",
			),
		).toHaveLength(0);
	});

	it("installed @radix-ui/react-scroll-area passes the state setter directly", () => {
		const scrollAreas = byName("@radix-ui/react-scroll-area");
		expect(scrollAreas.length).toBeGreaterThan(0);
		for (const [dir, pkg] of scrollAreas) {
			const files = distFiles(dir);
			expect(
				files.length,
				`${pkg.name}@${pkg.version} has no dist`,
			).toBeGreaterThan(0);
			for (const file of files) {
				const source = readFileSync(file, "utf8");
				expect(
					source,
					`${pkg.name}@${pkg.version} ${path.basename(file)}`,
				).not.toMatch(/\(\s*node\s*\)\s*=>\s*setScrollArea\(\s*node\s*\)/);
				expect(source).toMatch(
					/useComposedRefs\)?\(\s*forwardedRef,\s*setScrollArea\s*\)/,
				);
			}
		}
	});

	it("no reachable Radix primitive composes refs with an inline function", () => {
		// Sanity: the walk must reach the primitives named in radix-ui/primitives#3963.
		for (const name of [
			"@radix-ui/react-scroll-area",
			"@radix-ui/react-select",
			"@radix-ui/react-dropdown-menu",
			"@radix-ui/react-menu",
			"@radix-ui/react-popper",
			"@radix-ui/react-focus-scope",
			"@radix-ui/react-dismissable-layer",
		]) {
			expect(byName(name).length, name).toBeGreaterThan(0);
		}
		const violations: string[] = [];
		for (const [dir, pkg] of packages) {
			for (const file of distFiles(dir)) {
				for (const hit of findUnstableComposedRefs(
					readFileSync(file, "utf8"),
				)) {
					violations.push(
						`${pkg.name}@${pkg.version} ${path.basename(file)}: ${hit}`,
					);
				}
			}
		}
		expect([...new Set(violations)]).toEqual([]);
	});
});
