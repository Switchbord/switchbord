#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const repoRoot = execFileSync("git", ["rev-parse", "--show-toplevel"], {
	encoding: "utf8",
}).trim();

const errors = [];
const fail = (message) => errors.push(message);

const textFiles = execFileSync("git", ["grep", "-Il", "", "--", "."], {
	cwd: repoRoot,
	encoding: "utf8",
})
	.split("\n")
	.map((line) => line.trim())
	.filter(Boolean);

const startMarkerPattern = /^(<{7,})(?: .*)?$/;
const baseMarkerPattern = /^(\|{7,})(?: .*)?$/;
const separatorMarkerPattern = /^(={7,})$/;
const endMarkerPattern = /^(>{7,})(?: .*)?$/;

const matchingMarker = (line, marker, char) =>
	line === char.repeat(marker.length) ||
	line.startsWith(`${char.repeat(marker.length)} `);

const conflictMarkerLines = (lines) => {
	const markerLines = new Set();

	for (let index = 0; index < lines.length; index += 1) {
		const start = lines[index].match(startMarkerPattern);
		if (!start) continue;

		markerLines.add(index + 1);
		const marker = start[1];
		let sawSeparator = false;

		for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
			const line = lines[cursor];
			if (baseMarkerPattern.test(line) && matchingMarker(line, marker, "|")) {
				markerLines.add(cursor + 1);
				continue;
			}

			if (
				separatorMarkerPattern.test(line) &&
				matchingMarker(line, marker, "=")
			) {
				markerLines.add(cursor + 1);
				sawSeparator = true;
				continue;
			}

			if (endMarkerPattern.test(line) && matchingMarker(line, marker, ">")) {
				if (sawSeparator) markerLines.add(cursor + 1);
				break;
			}
		}
	}

	return [...markerLines].sort((a, b) => a - b);
};

for (const path of textFiles) {
	const lines = readFileSync(join(repoRoot, path), "utf8").split("\n");
	for (const lineNumber of conflictMarkerLines(lines)) {
		fail(`${path}:${lineNumber}: unresolved merge conflict marker`);
	}
}

const packageJsonFiles = execFileSync("git", ["ls-files", "*package.json"], {
	cwd: repoRoot,
	encoding: "utf8",
})
	.split("\n")
	.map((line) => line.trim())
	.filter(Boolean);

for (const path of packageJsonFiles) {
	try {
		JSON.parse(readFileSync(join(repoRoot, path), "utf8"));
	} catch (error) {
		fail(
			`${path}: invalid JSON (${error instanceof Error ? error.message : String(error)})`,
		);
	}
}

if (errors.length > 0) {
	console.error("Repository integrity check failed:");
	for (const error of errors) console.error(`- ${error}`);
	process.exit(1);
}

console.log(
	`Repository integrity check passed (${textFiles.length} text files, ${packageJsonFiles.length} package manifests).`,
);
