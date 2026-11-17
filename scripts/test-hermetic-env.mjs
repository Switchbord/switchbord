#!/usr/bin/env node
/**
 * Run a unit-test command with a hermetic environment (BORD-1109).
 *
 * Why: in turbo.json `build` depends on `test`, and turbo runs with
 * `envMode: "loose"`. So in a Vercel production build every package's unit
 * tests inherit the full deployment env: STORAGE_DRIVER=aws_s3,
 * STORAGE_PRIVATE_MEDIA=true, VERCEL=1, NEXT_PUBLIC_APP_URL, feature flags,
 * the build's OIDC token, and so on. Tests then take production code paths
 * and fail there, while GitHub CI (clean env) passes the same commit.
 *
 * This wrapper runs the command with the environment reduced to an
 * allow-list of system and tooling variables. A unit test then sees the same
 * environment in CI, on a laptop and inside a Vercel build. Tests that need
 * env set it themselves (`test.env` in the vitest config, `vi.stubEnv`, or
 * plain `process.env` writes). Vitest applies those inside its workers after
 * this process has spawned it, so they keep working.
 *
 * Usage (from a workspace package):
 *   node ../../scripts/test-hermetic-env.mjs [NAME=value ...] <command> [args...]
 *   e.g. node ../../scripts/test-hermetic-env.mjs NODE_ENV=test vitest run
 *
 * Leading NAME=value arguments are set explicitly after filtering, as in
 * env(1). Use them for values the test script itself owns (NODE_ENV=test).
 *
 * Builds keep the real env: only the `test` scripts go through this file.
 */
import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Exact names (compared upper-cased: Windows env names are case-insensitive). */
const ALLOWED_NAMES = new Set([
	"PATH",
	"HOME",
	"USER",
	"LOGNAME",
	"SHELL",
	"TMPDIR",
	"TMP",
	"TEMP",
	"TZ",
	"LANG",
	"LANGUAGE",
	"TERM",
	"COLORTERM",
	"CI",
	// Adds vitest's github-actions reporter (annotations only, no behaviour).
	"GITHUB_ACTIONS",
	"NODE_OPTIONS",
	"FORCE_COLOR",
	"NO_COLOR",
	// Windows process essentials.
	"SYSTEMROOT",
	"WINDIR",
	"COMSPEC",
	"PATHEXT",
	"USERPROFILE",
	"APPDATA",
	"LOCALAPPDATA",
	"PROGRAMDATA",
	"HOMEDRIVE",
	"HOMEPATH",
]);

/** Prefixes, case-sensitive: `npm_*` is set by pnpm, `NPM_TOKEN` is a secret. */
const ALLOWED_PREFIXES = [
	"LC_",
	"npm_",
	"pnpm_",
	"PNPM_",
	"COREPACK_",
	"VITEST",
];

/** Never forwarded, even under an allowed prefix (e.g. COREPACK_NPM_TOKEN). */
const SECRET_LIKE = /token|secret|passw|auth|credential|api_?key|private/i;

export const isAllowedEnvName = (name) => {
	if (SECRET_LIKE.test(name)) return false;
	if (ALLOWED_NAMES.has(name.toUpperCase())) return true;
	return ALLOWED_PREFIXES.some((prefix) => name.startsWith(prefix));
};

/**
 * @param {Record<string, string | undefined>} source  usually process.env
 * @param {Record<string, string>} [assignments]       explicit NAME=value args
 * @returns {Record<string, string>}
 */
export const buildHermeticEnv = (source, assignments = {}) => {
	const env = {};
	for (const [name, value] of Object.entries(source)) {
		if (value !== undefined && isAllowedEnvName(name)) env[name] = value;
	}
	return { ...env, ...assignments };
};

const ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s;

/** Split `[NAME=value ...] [--] command [args...]`. */
export const parseArgs = (args) => {
	const assignments = {};
	let index = 0;
	for (; index < args.length; index += 1) {
		const match = ASSIGNMENT.exec(args[index]);
		if (!match) break;
		assignments[match[1]] = match[2];
	}
	if (args[index] === "--") index += 1;
	return { assignments, command: args.slice(index) };
};

const main = () => {
	const { assignments, command } = parseArgs(process.argv.slice(2));
	if (command.length === 0) {
		console.error(
			"usage: test-hermetic-env.mjs [NAME=value ...] <command> [args...]",
		);
		process.exit(2);
	}

	const child = spawn(command[0], command.slice(1), {
		stdio: "inherit",
		env: buildHermeticEnv(process.env, assignments),
		// Resolves `vitest.cmd` from node_modules/.bin on Windows.
		shell: process.platform === "win32",
	});

	const forward = (signal) => {
		if (child.exitCode === null && child.signalCode === null) {
			child.kill(signal);
		}
	};
	for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
		process.on(signal, () => forward(signal));
	}

	child.on("error", (error) => {
		console.error(
			`test-hermetic-env: cannot run ${command[0]}: ${error.message}`,
		);
		process.exit(127);
	});
	child.on("exit", (code, signal) => {
		if (signal) {
			process.removeAllListeners(signal);
			process.kill(process.pid, signal);
			return;
		}
		process.exit(code ?? 1);
	});
};

const invokedDirectly = (() => {
	try {
		return (
			realpathSync(process.argv[1] ?? "") ===
			realpathSync(fileURLToPath(import.meta.url))
		);
	} catch {
		return false;
	}
})();

if (invokedDirectly) main();
