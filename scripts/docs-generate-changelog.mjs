#!/usr/bin/env node
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(process.cwd());
const changelogPath = resolve(root, "CHANGELOG.md");
const packageJsonPath = resolve(root, "package.json");

const packageJson = JSON.parse(readFileSync(packageJsonPath, "utf8"));
const version = packageJson.version;
const date = new Date().toISOString().slice(0, 10);

const latestTag = (() => {
	try {
		return execSync("git describe --tags --abbrev=0", {
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
		}).trim();
	} catch {
		return "";
	}
})();

const range = latestTag ? `${latestTag}..HEAD` : "HEAD";
const log = execSync(
	`git log ${range} --pretty=format:%s --no-merges --max-count=200`,
	{ encoding: "utf8" },
)
	.split("\n")
	.map((line) => line.trim())
	.filter(Boolean);

const interesting = log
	.filter((line) =>
		/^(feat|fix|perf|refactor|ci|docs|chore)(\(.+\))?:/i.test(line),
	)
	.slice(0, 12)
	.map((line) => `- ${line}`);

if (interesting.length === 0) {
	interesting.push("- chore: maintenance and hygiene updates");
}

const sectionHeader = `## v${version} - ${date}`;
const newSection = `${sectionHeader}\n\nAutomated release notes generated from commit history.\n\nHighlights:\n\n${interesting.join("\n")}\n`;

const existing = readFileSync(changelogPath, "utf8");
if (existing.includes(sectionHeader)) {
	console.log(`CHANGELOG already contains ${sectionHeader}`);
	process.exit(0);
}

const marker = "This file stays intentionally short:";
const markerIndex = existing.indexOf(marker);
if (markerIndex === -1) {
	throw new Error("Could not find changelog insertion marker");
}

const markerEnd = existing.indexOf("\n\n", markerIndex);
if (markerEnd === -1) {
	throw new Error("Could not locate marker section end");
}

const updated = `${existing.slice(0, markerEnd + 2)}${newSection}\n${existing.slice(markerEnd + 2)}`;
writeFileSync(changelogPath, updated);

console.log(`Inserted ${sectionHeader} into CHANGELOG.md`);
