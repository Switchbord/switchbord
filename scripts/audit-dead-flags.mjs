#!/usr/bin/env node
/**
 * BORD-209 — dead-flag (dead-constant-function) heuristic audit.
 *
 * Walks packages/** /src and apps/** /lib for small (<= 20 line) functions
 * that unconditionally return a constant and that do not branch on their
 * parameters. These are often stale feature-flag helpers or placeholder
 * utilities that can be inlined or removed.
 *
 * This is a heuristic — we print warnings and exit 0 unless --strict is
 * passed, in which case any findings become a hard failure.
 */

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");

const strict = process.argv.includes("--strict");

const ROOTS = [
	{ root: path.join(repoRoot, "packages"), match: /\/src\// },
	{ root: path.join(repoRoot, "apps"), match: /\/lib\// },
	// Components commonly host small UI helpers that become stale flags — include
	// them so we catch culprits like formatWebhookModeLabel in app-shell.tsx.
	{ root: path.join(repoRoot, "apps"), match: /\/components\// },
];

const IGNORE_DIRS = new Set([
	"node_modules",
	".next",
	".turbo",
	"dist",
	"build",
	"coverage",
	".git",
]);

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
		if (entry.isDirectory()) yield* walk(full);
		else if (/\.(ts|tsx)$/.test(entry.name)) yield full;
	}
}

const CONSTANT_RETURN =
	/^\s*return\s+("[^"]*"|'[^']*'|`[^`${}]*`|true|false|null|undefined|-?\d+(?:\.\d+)?)\s*;?\s*$/;
const BRANCH_TOKENS = /\b(if|switch|case|for|while|\?|\?\?|&&|\|\|)\b/;

/**
 * Parse a file's text and find candidate functions. We look for:
 *   const NAME = (...) => expr;              (arrow, single expression)
 *   const NAME = (...) => { ... return X; }  (arrow block)
 *   function NAME(...) { ... return X; }
 *
 * For each match we check:
 *   - <= 20 lines long
 *   - body contains a single `return <constant>` and no branching tokens
 *   - the function uses none of its named parameters (excluding _-prefixed)
 */
function* findCandidates(_filePath, source) {
	const lines = source.split(/\r?\n/);

	// Pattern A: single-line arrow returning a string/number/boolean literal.
	// const fooBar = (...) => "literal";
	// const fooBar = (...) => 42;
	const singleLineArrow =
		/^\s*(?:export\s+)?const\s+([A-Za-z_][\w]*)\s*(?::[^=]+)?=\s*\(([^)]*)\)\s*=>\s*(?:"[^"]*"|'[^']*'|`[^`${}]*`|true|false|null|undefined|-?\d+(?:\.\d+)?)\s*;?\s*$/;

	for (let i = 0; i < lines.length; i++) {
		const m = singleLineArrow.exec(lines[i]);
		if (m) {
			const [, name, params] = m;
			if (paramsAreUnused(params, lines[i])) {
				yield { name, line: i + 1, kind: "arrow-single", length: 1 };
			}
		}
	}

	// Pattern B: two-line arrow where signature and constant return are split.
	// const fooBar = (...) =>\n  "literal";
	const arrowHead =
		/^\s*(?:export\s+)?const\s+([A-Za-z_][\w]*)\s*(?::[^=]+)?=\s*\(([^)]*)\)\s*=>\s*$/;
	const constantLiteral =
		/^\s*(?:"[^"]*"|'[^']*'|`[^`${}]*`|true|false|null|undefined|-?\d+(?:\.\d+)?)\s*;?\s*$/;
	for (let i = 0; i < lines.length - 1; i++) {
		const m = arrowHead.exec(lines[i]);
		if (m && constantLiteral.test(lines[i + 1])) {
			const [, name, params] = m;
			if (paramsAreUnused(params, `${lines[i]} ${lines[i + 1]}`)) {
				yield { name, line: i + 1, kind: "arrow-wrapped", length: 2 };
			}
		}
	}

	// Pattern C: block-body function/arrow with exactly one return of a constant.
	// We scan forward to find the closing brace, enforce <= 20 lines.
	const blockHead =
		/^\s*(?:export\s+)?(?:function\s+([A-Za-z_][\w]*)\s*\(([^)]*)\)\s*(?::[^{]+)?\{|const\s+([A-Za-z_][\w]*)\s*(?::[^=]+)?=\s*(?:async\s+)?\(([^)]*)\)\s*(?::[^=]+)?=>\s*\{)\s*$/;
	for (let i = 0; i < lines.length; i++) {
		const m = blockHead.exec(lines[i]);
		if (!m) continue;
		const name = m[1] ?? m[3];
		const params = m[2] ?? m[4] ?? "";
		// Find the matching closing brace.
		let depth = 1;
		let end = -1;
		for (let j = i + 1; j < lines.length && j - i <= 25; j++) {
			for (const ch of lines[j]) {
				if (ch === "{") depth++;
				else if (ch === "}") depth--;
				if (depth === 0) {
					end = j;
					break;
				}
			}
			if (end !== -1) break;
		}
		if (end === -1) continue;
		const bodyLines = lines.slice(i + 1, end);
		if (bodyLines.length === 0 || bodyLines.length > 20) continue;
		const nonEmpty = bodyLines.filter(
			(l) => l.trim() && !l.trim().startsWith("//"),
		);
		if (nonEmpty.length !== 1) continue;
		if (!CONSTANT_RETURN.test(nonEmpty[0])) continue;
		if (BRANCH_TOKENS.test(nonEmpty[0])) continue;
		const bodyText = bodyLines.join(" ");
		if (BRANCH_TOKENS.test(bodyText)) continue;
		if (!paramsAreUnused(params, bodyText)) continue;
		yield {
			name,
			line: i + 1,
			kind: "block",
			length: end - i + 1,
		};
	}
}

/**
 * Decide whether the function body ignores its params. A param prefixed with
 * underscore (e.g. `_mode`) is explicitly marked unused and counts as a hit.
 */
function paramsAreUnused(paramStr, body) {
	const params = paramStr
		.split(",")
		.map((p) => p.trim())
		.filter(Boolean)
		.map((p) => p.split(/[:=]/)[0].trim())
		.filter(Boolean);
	if (params.length === 0) return true;
	for (const p of params) {
		if (p.startsWith("_")) return true;
		// If the body references the param as a word, it is probably used.
		const re = new RegExp(`\\b${p}\\b`);
		if (re.test(body)) return false;
	}
	return true;
}

function main() {
	const findings = [];
	for (const { root, match } of ROOTS) {
		for (const file of walk(root)) {
			if (!match.test(file)) continue;
			if (file.endsWith(".test.ts") || file.endsWith(".test.tsx")) continue;
			const src = readFileSync(file, "utf8");
			for (const c of findCandidates(file, src)) {
				findings.push({ file: path.relative(repoRoot, file), ...c });
			}
		}
	}

	if (findings.length === 0) {
		console.log("audit-dead-flags: OK — no constant-return candidates.");
		process.exit(0);
	}

	console.log(
		`audit-dead-flags: ${findings.length} possibly-dead flag candidate(s) (heuristic warning):\n`,
	);
	const byFile = new Map();
	for (const f of findings) {
		if (!byFile.has(f.file)) byFile.set(f.file, []);
		byFile.get(f.file).push(f);
	}
	for (const [file, entries] of [...byFile.entries()].sort()) {
		console.log(`  ${file}`);
		for (const e of entries) {
			console.log(`    line ${e.line} [${e.kind}]: ${e.name}`);
		}
	}
	console.log("");
	if (strict) {
		console.error("--strict set: failing on findings.");
		process.exit(1);
	}
	process.exit(0);
}

main();
