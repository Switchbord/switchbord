import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
	buildHermeticEnv,
	isAllowedEnvName,
	parseArgs,
} from "./test-hermetic-env.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const wrapper = join(repoRoot, "scripts", "test-hermetic-env.mjs");

// Production-shaped deployment env (fake values) — what a Vercel build has.
const deploymentEnv = {
	VERCEL: "1",
	VERCEL_ENV: "production",
	VERCEL_OIDC_TOKEN: "fake",
	NODE_ENV: "production",
	NEXT_PUBLIC_APP_URL: "https://app.example.com",
	STORAGE_DRIVER: "aws_s3",
	STORAGE_PRIVATE_MEDIA: "true",
	STORAGE_AWS_ROLE_ARN: "arn:aws:iam::000000000000:role/fake",
	MESSAGE_STATUS_CAS: "true",
	TURBO_TOKEN: "fake",
	NPM_TOKEN: "fake",
	COREPACK_NPM_TOKEN: "fake",
};

test("drops deployment env, secrets and flags", () => {
	const env = buildHermeticEnv({
		...deploymentEnv,
		PATH: "/usr/bin",
		HOME: "/home/ci",
	});
	assert.deepEqual(env, { PATH: "/usr/bin", HOME: "/home/ci" });
});

test("keeps system and tooling variables", () => {
	for (const name of [
		"PATH",
		"HOME",
		"TMPDIR",
		"TZ",
		"LANG",
		"LC_ALL",
		"CI",
		"NODE_OPTIONS",
		"npm_config_user_agent",
		"npm_lifecycle_event",
		"PNPM_HOME",
		"COREPACK_HOME",
		"VITEST_MAX_WORKERS",
		"Path",
		"SystemRoot",
	]) {
		assert.equal(isAllowedEnvName(name), true, name);
	}
	for (const name of Object.keys(deploymentEnv)) {
		assert.equal(isAllowedEnvName(name), false, name);
	}
});

test("explicit NAME=value arguments win over the filter", () => {
	assert.deepEqual(parseArgs(["NODE_ENV=test", "vitest", "run"]), {
		assignments: { NODE_ENV: "test" },
		command: ["vitest", "run"],
	});
	assert.deepEqual(parseArgs(["--", "A=1"]), {
		assignments: {},
		command: ["A=1"],
	});
	assert.equal(
		buildHermeticEnv({ NODE_ENV: "production" }, { NODE_ENV: "test" }).NODE_ENV,
		"test",
	);
});

test("end to end: the child sees only the hermetic env and its exit code propagates", () => {
	const printEnv =
		"process.stdout.write(JSON.stringify(process.env)); process.exitCode = 0";
	const out = execFileSync(
		process.execPath,
		[wrapper, "NODE_ENV=test", process.execPath, "-e", printEnv],
		{
			env: { ...deploymentEnv, PATH: process.env.PATH ?? "" },
			encoding: "utf8",
		},
	);
	const childEnv = JSON.parse(out);
	assert.equal(childEnv.NODE_ENV, "test");
	for (const name of Object.keys(deploymentEnv)) {
		if (name !== "NODE_ENV") assert.equal(childEnv[name], undefined, name);
	}

	assert.throws(
		() =>
			execFileSync(process.execPath, [
				wrapper,
				process.execPath,
				"-e",
				"process.exit(3)",
			]),
		(error) => error.status === 3,
	);
});

test("every workspace vitest `test` script runs through the wrapper", () => {
	const offenders = [];
	for (const group of ["apps", "packages"]) {
		for (const dir of readdirSync(join(repoRoot, group))) {
			let manifest;
			try {
				manifest = JSON.parse(
					readFileSync(join(repoRoot, group, dir, "package.json"), "utf8"),
				);
			} catch {
				continue;
			}
			const script = manifest.scripts?.test;
			if (
				script &&
				/\bvitest\b/.test(script) &&
				!script.startsWith("node ../../scripts/test-hermetic-env.mjs ")
			) {
				offenders.push(`${group}/${dir}: ${script}`);
			}
		}
	}
	assert.deepEqual(offenders, []);
});
