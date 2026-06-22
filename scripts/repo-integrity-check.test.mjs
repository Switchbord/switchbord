import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const script = new URL("./repo-integrity-check.mjs", import.meta.url).pathname;

const createRepo = () => {
	const repo = mkdtempSync(join(tmpdir(), "repo-integrity-check-"));
	execFileSync("git", ["init"], { cwd: repo, stdio: "ignore" });
	execFileSync("git", ["config", "user.email", "test@example.com"], {
		cwd: repo,
		stdio: "ignore",
	});
	execFileSync("git", ["config", "user.name", "Test User"], {
		cwd: repo,
		stdio: "ignore",
	});
	return repo;
};

const commitAll = (repo) => {
	execFileSync("git", ["add", "."], { cwd: repo, stdio: "ignore" });
	execFileSync("git", ["commit", "-m", "test"], { cwd: repo, stdio: "ignore" });
};

test("passes when tracked text files and package manifests are clean", () => {
	const repo = createRepo();
	writeFileSync(join(repo, "package.json"), '{"name":"fixture"}\n');
	writeFileSync(join(repo, "README.md"), "clean content\n");
	commitAll(repo);

	const result = execFileSync(process.execPath, [script], {
		cwd: repo,
		encoding: "utf8",
	});

	assert.match(result, /Repository integrity check passed/);
});

test("fails on unresolved merge conflict markers in tracked text files", () => {
	const repo = createRepo();
	writeFileSync(join(repo, "package.json"), '{"name":"fixture"}\n');
	writeFileSync(
		join(repo, "README.md"),
		"before\n<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> branch\nafter\n",
	);
	commitAll(repo);

	assert.throws(
		() =>
			execFileSync(process.execPath, [script], { cwd: repo, encoding: "utf8" }),
		(error) => {
			assert.equal(error.status, 1);
			assert.match(
				error.stderr.toString(),
				/README\.md:2: unresolved merge conflict marker/,
			);
			return true;
		},
	);
});

test("fails fast on invalid tracked package manifests", () => {
	const repo = createRepo();
	writeFileSync(join(repo, "package.json"), '{"name":"fixture",}\n');
	commitAll(repo);

	assert.throws(
		() =>
			execFileSync(process.execPath, [script], { cwd: repo, encoding: "utf8" }),
		(error) => {
			assert.equal(error.status, 1);
			assert.match(error.stderr.toString(), /package\.json: invalid JSON/);
			return true;
		},
	);
});

test("scans lockfiles for unresolved conflict markers", () => {
	const repo = createRepo();
	writeFileSync(join(repo, "package.json"), '{"name":"fixture"}\n');
	writeFileSync(
		join(repo, "pnpm-lock.yaml"),
		"<<<<<<< HEAD\nlock A\n=======\nlock B\n>>>>>>> branch\n",
	);
	commitAll(repo);

	assert.throws(
		() =>
			execFileSync(process.execPath, [script], { cwd: repo, encoding: "utf8" }),
		(error) => {
			assert.equal(error.status, 1);
			assert.match(
				error.stderr.toString(),
				/pnpm-lock\.yaml:1: unresolved merge conflict marker/,
			);
			return true;
		},
	);
});

test("detects git conflict markers with custom marker sizes", () => {
	const repo = createRepo();
	writeFileSync(join(repo, "package.json"), '{"name":"fixture"}\n');
	writeFileSync(
		join(repo, "fixture.txt"),
		"<<<<<<<<< HEAD\nours\n=========\ntheirs\n>>>>>>>>> side\n",
	);
	commitAll(repo);

	assert.throws(
		() =>
			execFileSync(process.execPath, [script], { cwd: repo, encoding: "utf8" }),
		(error) => {
			assert.equal(error.status, 1);
			assert.match(
				error.stderr.toString(),
				/fixture\.txt:1: unresolved merge conflict marker/,
			);
			return true;
		},
	);
});

test("detects diff3 base conflict markers", () => {
	const repo = createRepo();
	writeFileSync(join(repo, "package.json"), '{"name":"fixture"}\n');
	writeFileSync(
		join(repo, "fixture.txt"),
		"<<<<<<< HEAD\nours\n||||||| base\nbase\n=======\ntheirs\n>>>>>>> side\n",
	);
	commitAll(repo);

	assert.throws(
		() =>
			execFileSync(process.execPath, [script], { cwd: repo, encoding: "utf8" }),
		(error) => {
			assert.equal(error.status, 1);
			assert.match(
				error.stderr.toString(),
				/fixture\.txt:3: unresolved merge conflict marker/,
			);
			return true;
		},
	);
});
