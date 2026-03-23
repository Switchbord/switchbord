#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";

const [, , branchName, ...rest] = process.argv;

if (!branchName) {
	console.error(
		"Usage: node scripts/create-worktree.mjs <branch-name> [--base <branch>] [--root <dir>]",
	);
	process.exit(1);
}

const getArgValue = (flag, fallback) => {
	const index = rest.indexOf(flag);
	return index >= 0 ? (rest[index + 1] ?? fallback) : fallback;
};

const repoRoot = execFileSync("git", ["rev-parse", "--show-toplevel"], {
	encoding: "utf8",
}).trim();

const baseBranch = getArgValue("--base", "main");
const worktreeRoot = resolve(repoRoot, getArgValue("--root", "../worktrees"));
const safeBranch = branchName.replace(/[\\/]/g, "-");
const worktreePath = join(worktreeRoot, safeBranch);

mkdirSync(dirname(worktreePath), { recursive: true });

const localBranches = execFileSync("git", ["branch", "--list", branchName], {
	encoding: "utf8",
}).trim();

if (existsSync(worktreePath)) {
	console.error(`Worktree path already exists: ${worktreePath}`);
	process.exit(1);
}

const args =
	localBranches.length > 0
		? ["worktree", "add", worktreePath, branchName]
		: ["worktree", "add", "-b", branchName, worktreePath, baseBranch];

execFileSync("git", args, {
	cwd: repoRoot,
	stdio: "inherit",
});

console.log(`\nCreated worktree: ${worktreePath}`);
console.log(`Branch: ${branchName}`);
console.log(`Next: cd ${worktreePath}`);
