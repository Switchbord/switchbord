#!/usr/bin/env node
/**
 * BORD-209 — dead-link audit.
 *
 * Walks apps/app, apps/web, apps/docs looking for internal links and
 * validates them against the actual Next.js app-router page tree
 * (for apps/app + apps/web) and the Mintlify navigation tree
 * (for apps/docs). External http(s) links are skipped.
 *
 * Exit codes:
 *   0  — no dead internal links
 *   1  — one or more dead internal links
 */

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");

const APPS = [
	{ name: "app", root: path.join(repoRoot, "apps/app") },
	{ name: "web", root: path.join(repoRoot, "apps/web") },
];
const DOCS_ROOT = path.join(repoRoot, "apps/docs");

const SOURCE_EXTS = new Set([".ts", ".tsx", ".mdx", ".md"]);
const IGNORE_DIRS = new Set([
	"node_modules",
	".next",
	".turbo",
	"dist",
	"build",
	"coverage",
	".git",
]);

/** Recursively walk a directory yielding file paths matching the ext allowlist. */
function* walk(dir) {
	let entries;
	try {
		entries = readdirSync(dir, { withFileTypes: true });
	} catch {
		return;
	}
	for (const entry of entries) {
		if (IGNORE_DIRS.has(entry.name)) continue;
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			yield* walk(full);
		} else if (SOURCE_EXTS.has(path.extname(entry.name))) {
			yield full;
		}
	}
}

/**
 * Build the set of valid routes for a Next.js app-router tree.
 * - Strips route groups: /(auth)/sign-in → /sign-in
 * - Keeps dynamic segments as [slug] markers so we can match any value later.
 */
function collectNextRoutes(appDir) {
	const routes = new Set();
	const appRoot = path.join(appDir, "app");
	const seen = new Set();

	function recurse(dir, segments) {
		let entries;
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				if (IGNORE_DIRS.has(entry.name)) continue;
				// skip API routes for link validation — they aren't navigable pages
				if (segments.length === 0 && entry.name === "api") continue;
				const nextSegments = [...segments];
				const isGroup = entry.name.startsWith("(") && entry.name.endsWith(")");
				const isParallel = entry.name.startsWith("@");
				if (!isGroup && !isParallel) {
					nextSegments.push(entry.name);
				}
				recurse(full, nextSegments);
			} else if (entry.name === "page.tsx" || entry.name === "page.ts") {
				const routeParts = segments.map((s) => {
					// Collapse catch-all [[...slug]] and [...slug] to [slug]
					if (/^\[\[?\.\.\.[^\]]+\]\]?$/.test(s)) return "[slug]";
					if (/^\[[^\]]+\]$/.test(s)) return "[slug]";
					return s;
				});
				const route = `/${routeParts.join("/")}`;
				const normalized = route === "/" ? "/" : route.replace(/\/+$/, "");
				if (!seen.has(normalized)) {
					seen.add(normalized);
					routes.add(normalized);
				}
			}
		}
	}

	recurse(appRoot, []);
	return routes;
}

/** Flatten Mintlify navigation (mint.json + docs.json) into a set of doc slugs. */
function collectDocRoutes(docsRoot) {
	const slugs = new Set();

	function addPages(node) {
		if (typeof node === "string") {
			slugs.add(node.replace(/^\/+/, ""));
			return;
		}
		if (Array.isArray(node)) {
			for (const item of node) addPages(item);
			return;
		}
		if (node && typeof node === "object") {
			if (Array.isArray(node.pages)) addPages(node.pages);
			if (Array.isArray(node.groups)) addPages(node.groups);
			if (Array.isArray(node.tabs)) addPages(node.tabs);
			if (Array.isArray(node.anchors)) addPages(node.anchors);
			if (node.navigation) addPages(node.navigation);
		}
	}

	for (const name of ["mint.json", "docs.json"]) {
		const file = path.join(docsRoot, name);
		try {
			const json = JSON.parse(readFileSync(file, "utf8"));
			if (json.navigation) addPages(json.navigation);
		} catch {
			/* file may not exist */
		}
	}

	// Also include every .mdx file that physically exists — some are referenced
	// directly (e.g. quickstart) and serve as authoritative slugs.
	function walkMdx(dir, rel = "") {
		let entries;
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			if (IGNORE_DIRS.has(entry.name)) continue;
			const full = path.join(dir, entry.name);
			const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
			if (entry.isDirectory()) {
				walkMdx(full, nextRel);
			} else if (entry.name.endsWith(".mdx") || entry.name.endsWith(".md")) {
				slugs.add(nextRel.replace(/\.(mdx|md)$/, ""));
			}
		}
	}
	walkMdx(docsRoot);

	return slugs;
}

/**
 * Match an incoming link path against a set of Next.js routes that may contain
 * [slug] placeholders. `/settings/billing` matches, as does `/contacts/123`
 * against `/contacts/[slug]`.
 */
function matchNextRoute(linkPath, routes) {
	// Strip query/hash.
	const clean = linkPath.split("#")[0].split("?")[0].replace(/\/+$/, "") || "/";
	if (routes.has(clean)) return true;

	const segs = clean.split("/").filter(Boolean);
	for (const route of routes) {
		const rSegs = route.split("/").filter(Boolean);
		if (rSegs.length !== segs.length) continue;
		let ok = true;
		for (let i = 0; i < rSegs.length; i++) {
			if (rSegs[i] === "[slug]") continue;
			if (rSegs[i] !== segs[i]) {
				ok = false;
				break;
			}
		}
		if (ok) return true;
	}
	return false;
}

function matchDocRoute(linkPath, slugs) {
	const clean = linkPath
		.replace(/^\/+/, "")
		.split("#")[0]
		.split("?")[0]
		.replace(/\/+$/, "")
		.replace(/\.(mdx|md)$/, "");
	if (!clean) return true; // root doc
	return slugs.has(clean);
}

/**
 * Extract internal links from a source file. Returns an array of
 * { raw, line } tuples. Handles:
 *   - <Link href="/path"> and <a href="/path">
 *   - markdown [text](/path)
 *   - href="/path" attributes in MDX
 */
function extractLinks(content) {
	const out = [];
	const lines = content.split(/\r?\n/);
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];

		// JSX/HTML href="..." — static string only (skip templates/variables).
		const hrefRegex = /href\s*=\s*"([^"]+)"/g;
		for (const match of line.matchAll(hrefRegex)) {
			out.push({ raw: match[1], line: i + 1 });
		}

		// Markdown-style [label](target) — only for .md/.mdx but harmless elsewhere.
		const mdRegex = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
		for (const match of line.matchAll(mdRegex)) {
			out.push({ raw: match[1], line: i + 1 });
		}
	}
	return out;
}

function isExternal(href) {
	return (
		/^https?:\/\//i.test(href) ||
		href.startsWith("mailto:") ||
		href.startsWith("tel:") ||
		href.startsWith("#") ||
		href.startsWith("//")
	);
}

function isSkippable(href) {
	// Template literals, empty, or Next API/static assets we don't validate here.
	if (!href) return true;
	if (href.startsWith("${") || href.includes("${")) return true;
	if (href.startsWith("{")) return true;
	if (href.startsWith("data:")) return true;
	// Public assets (png, svg, ...) live in /public and are not pages.
	if (/\.(png|jpe?g|svg|gif|webp|ico|pdf|css|js|mp4|webm)$/i.test(href))
		return true;
	return false;
}

function auditApp({ name, root }, deadByFile) {
	const routes = collectNextRoutes(root);
	if (routes.size === 0) return;
	for (const file of walk(root)) {
		// Skip generated / test files to reduce noise.
		if (file.includes("/__tests__/")) continue;
		if (file.endsWith(".test.ts") || file.endsWith(".test.tsx")) continue;
		const content = readFileSync(file, "utf8");
		const links = extractLinks(content);
		for (const { raw, line } of links) {
			if (isExternal(raw) || isSkippable(raw)) continue;
			if (!raw.startsWith("/")) continue; // relative links are rare; skip for now
			if (!matchNextRoute(raw, routes)) {
				const rel = path.relative(repoRoot, file);
				if (!deadByFile.has(rel)) deadByFile.set(rel, []);
				deadByFile.get(rel).push({ href: raw, line, app: name });
			}
		}
	}
}

function auditDocs(deadByFile) {
	const slugs = collectDocRoutes(DOCS_ROOT);
	for (const file of walk(DOCS_ROOT)) {
		if (!file.endsWith(".mdx") && !file.endsWith(".md")) continue;
		const content = readFileSync(file, "utf8");
		const links = extractLinks(content);
		for (const { raw, line } of links) {
			if (isExternal(raw) || isSkippable(raw)) continue;
			if (!raw.startsWith("/")) continue;
			if (!matchDocRoute(raw, slugs)) {
				const rel = path.relative(repoRoot, file);
				if (!deadByFile.has(rel)) deadByFile.set(rel, []);
				deadByFile.get(rel).push({ href: raw, line, app: "docs" });
			}
		}
	}
}

function main() {
	const deadByFile = new Map();
	for (const app of APPS) auditApp(app, deadByFile);
	auditDocs(deadByFile);

	if (deadByFile.size === 0) {
		console.log("audit-dead-links: OK — no dead internal links found.");
		process.exit(0);
	}

	console.error("audit-dead-links: dead internal links detected\n");
	let total = 0;
	for (const [file, entries] of [...deadByFile.entries()].sort()) {
		console.error(`  ${file}`);
		for (const { href, line, app } of entries) {
			console.error(`    [${app}] line ${line}: ${href}`);
			total++;
		}
	}
	console.error(`\n${total} dead link(s) across ${deadByFile.size} file(s).`);
	process.exit(1);
}

main();
