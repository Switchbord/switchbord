#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

const shouldPush = process.argv.includes("--push");

const repoRoot = execFileSync("git", ["rev-parse", "--show-toplevel"], {
	encoding: "utf8",
}).trim();

const status = execFileSync("git", ["status", "--porcelain"], {
	cwd: repoRoot,
	encoding: "utf8",
}).trim();

if (status.length > 0) {
	console.error("Refusing to tag with a dirty worktree.");
	process.exit(1);
}

const packageJson = JSON.parse(
	readFileSync(join(repoRoot, "package.json"), "utf8"),
);
const tagName = `v${packageJson.version}`;

try {
	execFileSync("git", ["rev-parse", "--verify", "--quiet", tagName], {
		cwd: repoRoot,
		stdio: "ignore",
	});
	console.error(`Tag already exists: ${tagName}`);
	process.exit(1);
} catch {
	// Tag does not exist; continue.
}

execFileSync("git", ["tag", "-a", tagName, "-m", `Release ${tagName}`], {
	cwd: repoRoot,
	stdio: "inherit",
});

if (shouldPush) {
	execFileSync("git", ["push", "origin", tagName], {
		cwd: repoRoot,
		stdio: "inherit",
	});
}

console.log(`Created tag ${tagName}`);
if (!shouldPush) {
	console.log(`Push it with: git push origin ${tagName}`);
}
