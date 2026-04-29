#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { extname, join, relative } from "node:path";

const AREA_ROOTS = {
	app: "apps/app",
	web: "apps/web",
	docs: "apps/docs",
};

const CODE_EXTENSIONS = new Set([".js", ".jsx", ".ts", ".tsx"]);
const DOC_EXTENSIONS = new Set([".md", ".mdx"]);
const DEFAULT_TOP = 10;

const argv = process.argv.slice(2);
const selectedAreas = [];
let top = DEFAULT_TOP;
let json = false;

for (let index = 0; index < argv.length; index += 1) {
	const arg = argv[index];

	if (arg === "--area" || arg === "--areas") {
		const value = argv[index + 1];
		if (!value) {
			throw new Error(`${arg} requires a comma-separated value`);
		}
		selectedAreas.push(...value.split(",").map((area) => area.trim()));
		index += 1;
		continue;
	}

	if (arg.startsWith("--area=")) {
		selectedAreas.push(
			...arg
				.slice("--area=".length)
				.split(",")
				.map((area) => area.trim()),
		);
		continue;
	}

	if (arg.startsWith("--areas=")) {
		selectedAreas.push(
			...arg
				.slice("--areas=".length)
				.split(",")
				.map((area) => area.trim()),
		);
		continue;
	}

	if (arg === "--top") {
		const value = Number.parseInt(argv[index + 1] ?? "", 10);
		if (!Number.isFinite(value) || value < 1) {
			throw new Error("--top requires a positive integer");
		}
		top = value;
		index += 1;
		continue;
	}

	if (arg.startsWith("--top=")) {
		const value = Number.parseInt(arg.slice("--top=".length), 10);
		if (!Number.isFinite(value) || value < 1) {
			throw new Error("--top requires a positive integer");
		}
		top = value;
		continue;
	}

	if (arg === "--json") {
		json = true;
		continue;
	}

	if (arg === "--help" || arg === "-h") {
		console.log(`Usage: node scripts/audit-hardcoded-i18n.mjs [--area app,web,docs] [--top 10] [--json]

Reports likely hardcoded human-facing strings by Switchbord area. The audit is intentionally non-blocking: it ranks candidates so localization PRs can reduce the highest-impact files first.

Examples:
  node scripts/audit-hardcoded-i18n.mjs
  node scripts/audit-hardcoded-i18n.mjs --area app --top 20
  node scripts/audit-hardcoded-i18n.mjs --areas app,web,docs --json`);
		process.exit(0);
	}

	throw new Error(`Unknown argument: ${arg}`);
}

const areas = selectedAreas.length
	? [...new Set(selectedAreas.filter(Boolean))]
	: Object.keys(AREA_ROOTS);

for (const area of areas) {
	if (!AREA_ROOTS[area]) {
		throw new Error(
			`Unknown area "${area}". Expected one of: ${Object.keys(AREA_ROOTS).join(", ")}`,
		);
	}
}

const shouldSkipDirectory = (path) => {
	const normalized = path.replaceAll("\\", "/");
	const segments = normalized.split("/");
	return (
		segments.some((segment) =>
			[
				".git",
				".next",
				".turbo",
				"build",
				"coverage",
				"dist",
				"generated",
				"node_modules",
				"out",
				"public",
			].includes(segment),
		) ||
		segments.some((segment) => segment.toLowerCase().includes("generated")) ||
		segments.includes("__generated__") ||
		segments.includes("__tests__") ||
		segments.includes("locales") ||
		segments.includes("messages") ||
		segments.includes("api") ||
		segments.includes("api-reference")
	);
};

const shouldSkipFile = (path) => {
	const normalized = path.replaceAll("\\", "/");
	const extension = extname(normalized);
	if (![...CODE_EXTENSIONS, ...DOC_EXTENSIONS].includes(extension)) {
		return true;
	}

	return (
		/(^|[/.-])(test|spec|stories)\.[cm]?[jt]sx?$/i.test(normalized) ||
		/(^|[/.-])(test|spec|stories)\.mdx?$/i.test(normalized) ||
		normalized.endsWith("env.ts") ||
		normalized.endsWith("env.js") ||
		normalized.includes("/env/") ||
		normalized.includes("/api/") ||
		normalized.includes("/api-reference/") ||
		normalized.includes("/generated/") ||
		normalized.includes("/__generated__/")
	);
};

const walk = (root) => {
	if (!existsSync(root)) {
		return [];
	}

	const entries = readdirSync(root, { withFileTypes: true });
	const files = [];

	for (const entry of entries) {
		const path = join(root, entry.name);
		if (entry.isDirectory()) {
			if (!shouldSkipDirectory(path)) {
				files.push(...walk(path));
			}
			continue;
		}

		if (entry.isFile() && !shouldSkipFile(path)) {
			files.push(path);
		}
	}

	return files;
};

const looksLikeTailwind = (value) => {
	const tokens = value.split(/\s+/).filter(Boolean);
	if (tokens.length < 2) {
		return false;
	}

	const utilityLike = tokens.filter(
		(token) =>
			/^(\[?[-a-z0-9:/_.%#]+\]?|data-\[[^\]]+\]:[-a-z0-9:/_.%#]+)$/i.test(
				token,
			) && /[-:[\]0-9]/.test(token),
	);
	return utilityLike.length / tokens.length > 0.7;
};

const isCandidateText = (value) => {
	const rawText = value.replaceAll(/\\[nrt]/g, " ").trim();
	const text = rawText
		.replaceAll(/\{[^}]+\}/g, " ")
		.replaceAll(/\s+/g, " ")
		.trim();

	if (text.length < 3 || text.length > 240) {
		return false;
	}
	if (!/[\p{L}]/u.test(text)) {
		return false;
	}
	if (/^[A-Z0-9_]+$/.test(text)) {
		return false;
	}
	if (/^[A-Z][A-Z0-9_ -]{1,24}$/.test(text)) {
		return false;
	}
	if (/^[-_/.:?#[\]{}()&=+%@\w]+$/.test(text) && !/\s/.test(text)) {
		return /^[A-Z][\p{L}]+$/u.test(text);
	}
	if (/^https?:\/\//i.test(text) || /^mailto:/i.test(text)) {
		return false;
	}
	if (/^[@~]?\/?[\w.-]+(\/[\w${}.-]+)+\/?$/.test(rawText)) {
		return false;
	}
	if (
		/^[\w.-]+\.(js|jsx|ts|tsx|json|md|mdx|css|png|jpg|jpeg|svg|webp|ico)$/i.test(
			text,
		)
	) {
		return false;
	}
	if (/^[a-z][a-z0-9_.:-]+$/.test(text)) {
		return false;
	}
	if (/^[\w.-]+@[\w.-]+\.[a-z]+$/i.test(text)) {
		return false;
	}
	if (/^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(text)) {
		return false;
	}
	if (looksLikeTailwind(text)) {
		return false;
	}

	return /\s/.test(text) || /[.!?,:;()]/.test(text) || /^[A-Z]/.test(text);
};

const shouldSkipCodeLine = (line) => {
	const trimmed = line.trim();
	return (
		!trimmed ||
		trimmed === '"use client";' ||
		trimmed === "'use client';" ||
		trimmed === '"use server";' ||
		trimmed === "'use server';" ||
		trimmed === '"use client"' ||
		trimmed === "'use client'" ||
		trimmed === '"use server"' ||
		trimmed === "'use server'" ||
		trimmed.startsWith("//") ||
		trimmed.startsWith("/*") ||
		trimmed.startsWith("*") ||
		/^import\s/.test(trimmed) ||
		/^export\s+\{/.test(trimmed) ||
		/\sfrom\s+["'`]/.test(trimmed) ||
		/require\(["'`]/.test(trimmed) ||
		/import\(["'`]/.test(trimmed) ||
		/process\.env/.test(trimmed) ||
		/\benv\./i.test(trimmed)
	);
};

const shouldSkipLiteral = (line, startIndex) => {
	const prefix = line.slice(Math.max(0, startIndex - 60), startIndex);
	return /(className|classNames|style|styles|css|cva|cn|twMerge|font|variant|size|href|src|asChild)\s*(=|:|\()/i.test(
		prefix,
	);
};

const stripMarkdownNoise = (line) => {
	return line
		.replace(/^#{1,6}\s+/, "")
		.replace(/^[-*+]\s+/, "")
		.replace(/^>\s+/, "")
		.replace(/^\|/, "")
		.replace(/`[^`]+`/g, "")
		.replace(/\[[^\]]+\]\([^)]+\)/g, "")
		.replace(/<[^>]+>/g, " ")
		.trim();
};

const scanDocs = (content) => {
	const candidates = [];
	let inFence = false;
	let inFrontmatter = false;

	content.split(/\r?\n/).forEach((line, index) => {
		const trimmed = line.trim();
		if (index === 0 && trimmed === "---") {
			inFrontmatter = true;
			return;
		}
		if (inFrontmatter) {
			if (trimmed === "---") {
				inFrontmatter = false;
			}
			return;
		}
		if (trimmed.startsWith("```")) {
			inFence = !inFence;
			return;
		}
		if (
			inFence ||
			!trimmed ||
			trimmed.startsWith("import ") ||
			trimmed.startsWith("export ")
		) {
			return;
		}

		const text = stripMarkdownNoise(trimmed);
		if (isCandidateText(text)) {
			candidates.push({ line: index + 1, text });
		}
	});

	return candidates;
};

const scanCode = (content) => {
	const candidates = [];
	const literalPattern = /(["'`])((?:\\.|(?!\1).){2,})\1/g;
	const jsxTextPattern = />\s*([^<>{}\n][^<>{}\n]*?[\p{L}][^<>{}\n]*?)\s*</gu;

	content.split(/\r?\n/).forEach((line, index) => {
		if (shouldSkipCodeLine(line)) {
			return;
		}

		for (const match of line.matchAll(literalPattern)) {
			if (shouldSkipLiteral(line, match.index ?? 0)) {
				continue;
			}

			const text = match[2];
			if (isCandidateText(text)) {
				candidates.push({ line: index + 1, text });
			}
		}

		for (const match of line.matchAll(jsxTextPattern)) {
			const text = match[1];
			if (isCandidateText(text)) {
				candidates.push({ line: index + 1, text });
			}
		}
	});

	return candidates;
};

const scanFile = (path) => {
	const content = readFileSync(path, "utf8");
	const extension = extname(path);
	return DOC_EXTENSIONS.has(extension) ? scanDocs(content) : scanCode(content);
};

const results = areas.map((area) => {
	const root = AREA_ROOTS[area];
	const files = walk(root);
	const fileResults = files
		.map((file) => ({
			path: relative(process.cwd(), file),
			candidates: scanFile(file),
		}))
		.filter((file) => file.candidates.length > 0)
		.sort((left, right) => right.candidates.length - left.candidates.length);

	return {
		area,
		root,
		scannedFiles: files.length,
		filesWithCandidates: fileResults.length,
		totalCandidates: fileResults.reduce(
			(total, file) => total + file.candidates.length,
			0,
		),
		topFiles: fileResults.slice(0, top).map((file) => ({
			path: file.path,
			count: file.candidates.length,
			samples: file.candidates.slice(0, 3),
		})),
	};
});

if (json) {
	console.log(JSON.stringify({ areas: results }, null, 2));
	process.exit(0);
}

console.log("Hardcoded i18n candidate audit");
console.log(`Areas: ${areas.join(", ")}`);
console.log(
	"Excludes: tests/stories, generated output, message catalogs, imports, API paths, CSS/class utilities, env names, URLs/routes/file paths.",
);
console.log(
	"This report is non-blocking and intended to prioritize localization follow-up PRs.",
);

for (const result of results) {
	console.log("");
	console.log(
		`${result.area}: ${result.totalCandidates} candidates across ${result.filesWithCandidates}/${result.scannedFiles} scanned files`,
	);
	for (const file of result.topFiles) {
		console.log(`  ${file.count.toString().padStart(4, " ")}  ${file.path}`);
		for (const sample of file.samples) {
			console.log(`        L${sample.line}: ${sample.text}`);
		}
	}
}
