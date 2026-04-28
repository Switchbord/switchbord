#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const repoRoot = execFileSync("git", ["rev-parse", "--show-toplevel"], {
	encoding: "utf8",
}).trim();

const packageJson = JSON.parse(
	readFileSync(join(repoRoot, "package.json"), "utf8"),
);
const version = String(packageJson.version ?? "");
const semverPattern = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const errors = [];

const fail = (message) => errors.push(message);

if (!semverPattern.test(version)) {
	fail(`package.json version is not valid semver: ${version}`);
}

const rootChangelog = readFileSync(join(repoRoot, "CHANGELOG.md"), "utf8");
const rootHeader = `## v${version}`;
if (!rootChangelog.includes(rootHeader)) {
	fail(`CHANGELOG.md is missing a section for ${rootHeader}`);
}

const tagName = `v${version}`;
try {
	execFileSync("git", ["rev-parse", "--verify", "--quiet", tagName], {
		cwd: repoRoot,
		stdio: "ignore",
	});
	const tagCommit = execFileSync("git", ["rev-list", "-n", "1", tagName], {
		cwd: repoRoot,
		encoding: "utf8",
	}).trim();
	const headCommit = execFileSync("git", ["rev-parse", "HEAD"], {
		cwd: repoRoot,
		encoding: "utf8",
	}).trim();
	if (
		tagCommit !== headCommit &&
		process.env.RELEASE_HYGIENE_STRICT_TAG === "true"
	) {
		fail(
			`${tagName} exists but points to ${tagCommit.slice(0, 7)}, not current HEAD ${headCommit.slice(0, 7)}. Bump package.json or move intentionally in a release-only operation.`,
		);
	}
} catch {
	// Untagged PR branches are OK. release.yml enforces tag creation later.
}

const webChangelogDir = join(repoRoot, "apps/web/content/changelog");
if (existsSync(webChangelogDir)) {
	for (const file of readdirSync(webChangelogDir).filter((name) =>
		name.endsWith(".mdx"),
	)) {
		const raw = readFileSync(join(webChangelogDir, file), "utf8");
		const frontmatter = raw.match(/^---\n([\s\S]*?)\n---/);
		if (!frontmatter) {
			fail(`${file}: missing frontmatter`);
			continue;
		}
		const data = Object.fromEntries(
			frontmatter[1].split("\n").flatMap((line) => {
				const idx = line.indexOf(":");
				if (idx < 0) return [];
				return [
					[
						line.slice(0, idx).trim(),
						line
							.slice(idx + 1)
							.trim()
							.replace(/^["']|["']$/g, ""),
					],
				];
			}),
		);
		const slug = file.replace(/\.mdx$/, "");
		if (data.version !== slug) {
			fail(
				`${file}: frontmatter version ${data.version ?? "<missing>"} must equal filename slug ${slug}`,
			);
		}
		if (!/^\d{4}-\d{2}-\d{2}$/.test(data.date ?? "")) {
			fail(
				`${file}: date must be ISO YYYY-MM-DD, got ${data.date ?? "<missing>"}`,
			);
		}
		if (!rootChangelog.includes(`## ${slug}`)) {
			fail(`${file}: root CHANGELOG.md is missing matching section ## ${slug}`);
		}
	}
}

if (errors.length > 0) {
	console.error("Release hygiene failed:");
	for (const error of errors) console.error(`- ${error}`);
	process.exit(1);
}

console.log(`Release hygiene passed for v${version}`);
