#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const [identifier = "BORD-000", title = "Documentation follow-up", body = ""] =
	process.argv.slice(2);

const now = new Date().toISOString();
const outPath = resolve(
	process.cwd(),
	"apps/docs/operations/pending-doc-updates.mdx",
);
const existing = readFileSync(outPath, "utf8");

// Wrap bare URLs in Markdown link syntax to satisfy MD034/no-bare-urls
const formattedBody = body?.match(/^https?:\/\//)
	? `[${body}](${body})`
	: body;
const entry = `\n- ${now} — **${identifier}**: ${title}${formattedBody ? `\n  - Notes: ${formattedBody}` : ""}`;

if (existing.includes(`**${identifier}**`)) {
	console.log(`Entry for ${identifier} already exists`);
	process.exit(0);
}

const marker = "## Tracking";
if (!existing.includes(marker)) {
	throw new Error("Missing tracking marker in pending-doc-updates.mdx");
}

const updated = existing.replace(marker, `${marker}${entry}`);
writeFileSync(outPath, updated);
console.log(`Added pending docs entry for ${identifier}`);
