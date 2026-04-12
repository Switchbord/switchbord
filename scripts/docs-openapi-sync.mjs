#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const root = resolve(process.cwd());
const sourcePath = resolve(root, "apps/docs/api-reference/internal-spec.mdx");
const outPath = resolve(root, "apps/docs/api-reference/openapi.json");

const source = readFileSync(sourcePath, "utf8");
const fenceMatch = source.match(/```json\n([\s\S]*?)\n```/);
if (!fenceMatch) {
	throw new Error("No JSON code fence found in internal-spec.mdx");
}

const parsed = JSON.parse(fenceMatch[1]);
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, `${JSON.stringify(parsed, null, 2)}\n`);

console.log(`Wrote OpenAPI JSON to ${outPath}`);
