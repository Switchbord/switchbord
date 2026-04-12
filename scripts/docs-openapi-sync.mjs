#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "..");
const sourcePath = resolve(
	repoRoot,
	"apps/docs/api-reference/internal-spec.mdx",
);
const outPath = resolve(repoRoot, "apps/docs/api-reference/openapi.json");

const source = readFileSync(sourcePath, "utf8");
const fenceMatch = source.match(/```json\n([\s\S]*?)\n```/);
if (!fenceMatch) {
	console.log(
		"No embedded JSON fence found in internal-spec.mdx; leaving existing openapi.json unchanged.",
	);
	process.exit(0);
}

const parsed = JSON.parse(fenceMatch[1]);
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, `${JSON.stringify(parsed, null, 2)}\n`);

console.log(`Wrote OpenAPI JSON to ${outPath}`);
