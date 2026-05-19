#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const DEFAULT_GITHUB_OWNER = "Switchbord";
export const DEFAULT_GITHUB_REPO = "switchbord";
export const DEFAULT_GITHUB_REPO_SLUG = `${DEFAULT_GITHUB_OWNER}/${DEFAULT_GITHUB_REPO}`;
export const GITHUB_API_BASE = "https://api.github.com";

const USER_AGENT = "switchbord-bord-624-gh-fallback";
const GRAPHQL_REPO_RESOLUTION_MESSAGE =
	"Could not resolve to a Repository with the name";

const booleanFlags = new Set([
	"delete-branch",
	"draft",
	"help",
	"no-gh",
	"no-network",
	"rest-only",
]);

const PROTECTED_BRANCH_NAMES = new Set([
	"main",
	"master",
	"production",
	"staging",
]);

class UserError extends Error {
	constructor(message) {
		super(message);
		this.name = "UserError";
	}
}

class GitHubApiError extends Error {
	constructor(message, { status, body } = {}) {
		super(message);
		this.name = "GitHubApiError";
		this.status = status;
		this.body = body;
	}
}

const usage = `Usage:
  node scripts/github-pr-fallback.mjs diagnose [--remote origin] [--no-network]
  node scripts/github-pr-fallback.mjs pr-create --title <title> [--head <branch>] [--base main] [--body <text>|--body-file <path>] [--draft] [--rest-only]
  node scripts/github-pr-fallback.mjs pr-merge <number> [--merge-method squash|merge|rebase] [--delete-branch] [--commit-title <title>] [--commit-message <text>] [--sha <expected-head-sha>] [--rest-only]
  node scripts/github-pr-fallback.mjs pr-checks <number> [--rest-only]

This helper defaults to ${DEFAULT_GITHUB_REPO_SLUG}. It uses gh first unless --rest-only/--no-gh is set,
then falls back to GitHub REST using the token embedded in the git remote URL.
The token is read only in memory, never printed, and never written.`;

const normalizeFlagName = (flag) => flag.replace(/_/g, "-");

const safeDecodeURIComponent = (value) => {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
};

const stripGitSuffix = (repo) => repo.replace(/\.git$/i, "");

const parseGitHubPath = (pathname) => {
	const pathParts = pathname.replace(/^\/+/, "").split("/").filter(Boolean);

	if (pathParts.length < 2) {
		throw new UserError(
			"Remote URL does not include a GitHub owner and repo path.",
		);
	}

	return {
		owner: pathParts[0],
		repo: stripGitSuffix(pathParts[1]),
	};
};

const isPlaceholderPassword = (value) =>
	["", "oauth2", "token", "x-oauth-basic"].includes(value.toLowerCase());

const looksLikeGitHubToken = (value) =>
	/^(gh[pousr]_|github_pat_|[a-f0-9]{40}$)/i.test(value);

export const extractGitHubRemoteAuth = (remoteUrl) => {
	const trimmed = remoteUrl.trim();
	if (!trimmed) {
		throw new UserError("Remote URL is empty.");
	}

	const sshMatch = trimmed.match(
		/^(?:ssh:\/\/)?git@github\.com[:/](?<owner>[^/]+)\/(?<repo>.+?)(?:\.git)?$/i,
	);
	if (sshMatch?.groups) {
		return {
			host: "github.com",
			owner: sshMatch.groups.owner,
			repo: stripGitSuffix(sshMatch.groups.repo),
			token: undefined,
			tokenSource: undefined,
			hasToken: false,
		};
	}

	let parsed;
	try {
		parsed = new URL(trimmed);
	} catch (error) {
		throw new UserError(`Remote URL is not parseable: ${error.message}`);
	}

	if (parsed.hostname.toLowerCase() !== "github.com") {
		throw new UserError(
			`Remote URL host is ${parsed.hostname}; expected github.com.`,
		);
	}

	const { owner, repo } = parseGitHubPath(parsed.pathname);
	const username = safeDecodeURIComponent(parsed.username);
	const password = safeDecodeURIComponent(parsed.password);
	let token;
	let tokenSource;

	if (password && !isPlaceholderPassword(password)) {
		token = password;
		tokenSource = "password";
	} else if (
		username &&
		(looksLikeGitHubToken(username) ||
			(password && isPlaceholderPassword(password)))
	) {
		token = username;
		tokenSource = "username";
	}

	return {
		host: parsed.hostname,
		owner,
		repo,
		token,
		tokenSource,
		hasToken: Boolean(token),
	};
};

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const redactSecrets = (input, secrets = []) => {
	let output = String(input ?? "");
	for (const secret of secrets.filter(Boolean)) {
		const variants = new Set([secret, encodeURIComponent(secret)]);
		for (const variant of variants) {
			if (variant) {
				output = output.replace(
					new RegExp(escapeRegExp(variant), "g"),
					"<redacted>",
				);
			}
		}
	}

	output = output.replace(
		/(authorization:\s*(?:bearer|token)\s+)[^\s]+/gi,
		"$1<redacted>",
	);
	output = output.replace(
		/https:\/\/[^@/\s]+@github\.com/gi,
		"https://***@github.com",
	);

	return output;
};

export const buildGitHubApiUrl = (pathSegments, query = {}) => {
	const encodedPath = pathSegments
		.map((segment) => encodeURIComponent(String(segment)))
		.join("/");
	const url = new URL(`${GITHUB_API_BASE}/${encodedPath}`);

	for (const [key, value] of Object.entries(query)) {
		if (value !== undefined && value !== null && value !== false) {
			url.searchParams.set(key, String(value));
		}
	}

	return url.toString();
};

export const buildGitHubRequest = ({
	method,
	pathSegments,
	token,
	body,
	query,
}) => {
	const headers = {
		accept: "application/vnd.github+json",
		"user-agent": USER_AGENT,
		"x-github-api-version": "2022-11-28",
	};

	if (token) {
		headers.authorization = `Bearer ${token}`;
	}

	const request = {
		method,
		url: buildGitHubApiUrl(pathSegments, query),
		headers,
	};

	if (body !== undefined) {
		headers["content-type"] = "application/json";
		request.body = JSON.stringify(body);
	}

	return request;
};

export const buildPrCreateRequest = ({
	token,
	title,
	head,
	base = "main",
	body = "",
	draft = false,
	maintainerCanModify = true,
}) =>
	buildGitHubRequest({
		method: "POST",
		pathSegments: ["repos", DEFAULT_GITHUB_OWNER, DEFAULT_GITHUB_REPO, "pulls"],
		token,
		body: {
			title,
			head,
			base,
			body,
			draft: Boolean(draft),
			maintainer_can_modify: Boolean(maintainerCanModify),
		},
	});

export const buildPrMergeRequest = (
	prNumber,
	{
		token,
		mergeMethod = "squash",
		commitTitle,
		commitMessage,
		expectedHeadSha,
	} = {},
) => {
	const body = {
		merge_method: mergeMethod,
	};

	if (commitTitle) {
		body.commit_title = commitTitle;
	}
	if (commitMessage) {
		body.commit_message = commitMessage;
	}
	if (expectedHeadSha) {
		body.sha = expectedHeadSha;
	}

	return buildGitHubRequest({
		method: "PUT",
		pathSegments: [
			"repos",
			DEFAULT_GITHUB_OWNER,
			DEFAULT_GITHUB_REPO,
			"pulls",
			assertPrNumber(prNumber),
			"merge",
		],
		token,
		body,
	});
};

const buildPrViewRequest = (prNumber, token) =>
	buildGitHubRequest({
		method: "GET",
		pathSegments: [
			"repos",
			DEFAULT_GITHUB_OWNER,
			DEFAULT_GITHUB_REPO,
			"pulls",
			assertPrNumber(prNumber),
		],
		token,
	});

const buildCheckRunsRequest = (sha, token) =>
	buildGitHubRequest({
		method: "GET",
		pathSegments: [
			"repos",
			DEFAULT_GITHUB_OWNER,
			DEFAULT_GITHUB_REPO,
			"commits",
			sha,
			"check-runs",
		],
		query: { per_page: 100 },
		token,
	});

const buildCombinedStatusRequest = (sha, token) =>
	buildGitHubRequest({
		method: "GET",
		pathSegments: [
			"repos",
			DEFAULT_GITHUB_OWNER,
			DEFAULT_GITHUB_REPO,
			"commits",
			sha,
			"status",
		],
		token,
	});

const buildDeleteBranchRequest = (branchName, token) =>
	buildGitHubRequest({
		method: "DELETE",
		pathSegments: [
			"repos",
			DEFAULT_GITHUB_OWNER,
			DEFAULT_GITHUB_REPO,
			"git",
			"refs",
			"heads",
			...branchName.split("/").filter(Boolean),
		],
		token,
	});

const parseArgs = (argv) => {
	const [command, ...rest] = argv;
	const flags = {};
	const positionals = [];

	for (let index = 0; index < rest.length; index += 1) {
		const arg = rest[index];
		if (!arg.startsWith("--")) {
			positionals.push(arg);
			continue;
		}

		const withoutPrefix = arg.slice(2);
		const equalsIndex = withoutPrefix.indexOf("=");
		if (equalsIndex >= 0) {
			const key = normalizeFlagName(withoutPrefix.slice(0, equalsIndex));
			const value = withoutPrefix.slice(equalsIndex + 1);
			if (booleanFlags.has(key)) {
				if (value === "true") {
					flags[key] = true;
					continue;
				}
				if (value === "false") {
					flags[key] = false;
					continue;
				}
				throw new UserError(
					`--${key} must be true or false when a value is provided.`,
				);
			}
			flags[key] = value;
			continue;
		}

		const key = normalizeFlagName(withoutPrefix);
		if (booleanFlags.has(key)) {
			flags[key] = true;
			continue;
		}

		const next = rest[index + 1];
		if (!next || next.startsWith("--")) {
			throw new UserError(`Missing value for --${key}.`);
		}
		flags[key] = next;
		index += 1;
	}

	return { command, flags, positionals };
};

const assertPrNumber = (value) => {
	if (!/^[1-9][0-9]*$/.test(String(value ?? ""))) {
		throw new UserError("A positive numeric PR number is required.");
	}
	return Number(value);
};

const assertMergeMethod = (value) => {
	const method = value ?? "squash";
	if (!["squash", "merge", "rebase"].includes(method)) {
		throw new UserError(
			`Unsupported merge method "${method}". Use squash, merge, or rebase.`,
		);
	}
	return method;
};

const runCommand = (command, args, { secrets = [] } = {}) => {
	const result = spawnSync(command, args, {
		cwd: process.cwd(),
		encoding: "utf8",
		env: process.env,
		stdio: ["ignore", "pipe", "pipe"],
	});

	return {
		ok: result.status === 0,
		status: result.status,
		error: result.error,
		stdout: redactSecrets(result.stdout, secrets),
		stderr: redactSecrets(result.stderr, secrets),
	};
};

const getGitOutput = (args, { secrets = [] } = {}) => {
	const result = spawnSync("git", args, {
		cwd: process.cwd(),
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	});

	if (result.status !== 0) {
		const message = result.error?.message || result.stderr || result.stdout;
		throw new UserError(
			`git ${args.join(" ")} failed: ${redactSecrets(message.trim(), secrets)}`,
		);
	}

	return result.stdout.trim();
};

const shellQuote = (value) => {
	if (/^[A-Za-z0-9_./:=@-]+$/.test(value)) {
		return value;
	}
	return `'${value.replace(/'/g, "'\\''")}'`;
};

const printCapturedOutput = ({ stdout, stderr }) => {
	if (stdout.trim()) {
		process.stdout.write(stdout.endsWith("\n") ? stdout : `${stdout}\n`);
	}
	if (stderr.trim()) {
		process.stderr.write(stderr.endsWith("\n") ? stderr : `${stderr}\n`);
	}
};

const tryGh = (args, { secrets = [] } = {}) => {
	console.log(`Trying gh ${args.map(shellQuote).join(" ")} ...`);
	const result = runCommand("gh", args, { secrets });

	if (result.error?.code === "ENOENT") {
		console.warn("gh is not installed or not on PATH; using REST fallback.");
		return false;
	}

	if (result.ok) {
		printCapturedOutput(result);
		return true;
	}

	console.warn(
		`gh failed with exit ${result.status ?? "unknown"}; using REST fallback.`,
	);
	printCapturedOutput(result);

	const combinedOutput = `${result.stdout}\n${result.stderr}`;
	if (combinedOutput.includes(GRAPHQL_REPO_RESOLUTION_MESSAGE)) {
		console.warn(
			"Detected the BORD-624 GraphQL repository-resolution failure pattern.",
		);
	}

	return false;
};

const getRemoteContext = (remoteName) => {
	const remoteUrl = getGitOutput(["remote", "get-url", remoteName]);
	const auth = extractGitHubRemoteAuth(remoteUrl);
	const secrets = auth.token ? [auth.token] : [];
	return { auth, remoteName, remoteUrl, secrets };
};

const requireRemoteToken = ({ auth, remoteName }) => {
	if (!auth.token) {
		throw new UserError(
			`Remote ${remoteName} does not contain an HTTPS GitHub token. ` +
				"REST fallback cannot authenticate without the token embedded in the remote URL.",
		);
	}
	return auth.token;
};

const assertSafeBranchDeletion = (branchName) => {
	if (!branchName || PROTECTED_BRANCH_NAMES.has(branchName)) {
		throw new UserError(
			`Refusing to delete protected branch ${branchName || "<unknown>"}.`,
		);
	}
};

const warnIfRemoteRepoDiffers = (auth) => {
	if (
		auth.owner !== DEFAULT_GITHUB_OWNER ||
		auth.repo !== DEFAULT_GITHUB_REPO
	) {
		console.warn(
			`Warning: remote URL points at ${auth.owner}/${auth.repo}, but this helper defaults to ${DEFAULT_GITHUB_REPO_SLUG}.`,
		);
	}
};

const readBody = (flags) => {
	if (flags.body !== undefined && flags["body-file"] !== undefined) {
		throw new UserError("Use only one of --body or --body-file.");
	}
	if (flags["body-file"] !== undefined) {
		return readFileSync(flags["body-file"], "utf8");
	}
	return flags.body ?? "";
};

const parseJsonResponse = (text, request, response, secrets) => {
	if (!text) {
		return undefined;
	}

	try {
		return JSON.parse(text);
	} catch {
		throw new GitHubApiError(
			`GitHub API returned non-JSON for ${request.method} ${request.url}: ${redactSecrets(text, secrets)}`,
			{ status: response.status, body: redactSecrets(text, secrets) },
		);
	}
};

const requestGitHub = async (request, { secrets = [] } = {}) => {
	let response;
	try {
		response = await fetch(request.url, {
			method: request.method,
			headers: request.headers,
			body: request.body,
		});
	} catch (error) {
		throw new GitHubApiError(
			`GitHub API request failed for ${request.method} ${request.url}: ${redactSecrets(error.message, secrets)}`,
		);
	}

	const text = await response.text();
	const data = parseJsonResponse(text, request, response, secrets);

	if (!response.ok) {
		const message =
			data?.message || redactSecrets(text, secrets) || response.statusText;
		throw new GitHubApiError(
			`GitHub API ${request.method} ${request.url} failed (${response.status}): ${message}`,
			{ status: response.status, body: redactSecrets(text, secrets) },
		);
	}

	return data;
};

const runDiagnose = async (flags) => {
	const remoteName = flags.remote ?? "origin";
	console.log(
		`BORD-624 GitHub PR fallback diagnostics for ${DEFAULT_GITHUB_REPO_SLUG}`,
	);
	console.log(
		`REST API target: ${buildGitHubApiUrl(["repos", DEFAULT_GITHUB_OWNER, DEFAULT_GITHUB_REPO])}`,
	);
	console.log(`Git remote inspected: ${remoteName}`);

	let context;
	try {
		context = getRemoteContext(remoteName);
		warnIfRemoteRepoDiffers(context.auth);
		console.log(
			`Remote parsed: ${context.auth.host}/${context.auth.owner}/${context.auth.repo}`,
		);
		console.log(
			`Remote token embedded: ${context.auth.hasToken ? `yes (${context.auth.tokenSource})` : "no"}`,
		);
	} catch (error) {
		console.warn(`Remote inspection failed: ${error.message}`);
	}

	const secrets = context?.secrets ?? [];
	const ghVersion = runCommand("gh", ["--version"], { secrets });
	if (ghVersion.error?.code === "ENOENT") {
		console.warn("gh version: not installed or not on PATH");
	} else if (ghVersion.ok) {
		const firstLine = ghVersion.stdout.split("\n").find(Boolean) ?? "unknown";
		console.log(`gh version: ${firstLine}`);
	} else {
		console.warn(
			`gh --version failed: ${(ghVersion.stderr || ghVersion.stdout).trim()}`,
		);
	}

	if (flags["no-network"]) {
		console.log("gh repo view: skipped because --no-network was set.");
		console.log("REST probe: skipped because --no-network was set.");
		return;
	}

	const ghRepoView = runCommand(
		"gh",
		["repo", "view", DEFAULT_GITHUB_REPO_SLUG, "--json", "nameWithOwner"],
		{ secrets },
	);
	if (ghRepoView.error?.code === "ENOENT") {
		console.warn("gh repo view: skipped because gh is not on PATH");
	} else if (ghRepoView.ok) {
		console.log("gh repo view: succeeded");
		printCapturedOutput(ghRepoView);
	} else {
		console.warn(
			`gh repo view: failed with exit ${ghRepoView.status ?? "unknown"}`,
		);
		printCapturedOutput(ghRepoView);
		const combinedOutput = `${ghRepoView.stdout}\n${ghRepoView.stderr}`;
		if (combinedOutput.includes(GRAPHQL_REPO_RESOLUTION_MESSAGE)) {
			console.warn(
				"gh repo view matched the BORD-624 GraphQL repository-resolution failure.",
			);
		}
	}

	if (!context?.auth.token) {
		console.warn("REST probe: skipped because no remote token was found.");
		return;
	}

	const token = requireRemoteToken(context);
	const request = buildGitHubRequest({
		method: "GET",
		pathSegments: ["repos", DEFAULT_GITHUB_OWNER, DEFAULT_GITHUB_REPO],
		token,
	});
	const repo = await requestGitHub(request, { secrets });
	console.log(
		`REST probe: succeeded for ${repo.full_name ?? DEFAULT_GITHUB_REPO_SLUG} (private=${Boolean(repo.private)})`,
	);
};

const runPrCreate = async (flags) => {
	const title = flags.title;
	if (!title) {
		throw new UserError("pr-create requires --title <title>.");
	}

	const head = flags.head ?? getGitOutput(["branch", "--show-current"]);
	if (!head) {
		throw new UserError(
			"Could not determine head branch; pass --head <branch>.",
		);
	}

	const base = flags.base ?? "main";
	const body = readBody(flags);
	const draft = Boolean(flags.draft);
	const skipGh = Boolean(flags["rest-only"] || flags["no-gh"]);
	const context = getRemoteContext(flags.remote ?? "origin");
	warnIfRemoteRepoDiffers(context.auth);

	if (!skipGh) {
		const ghArgs = [
			"pr",
			"create",
			"--repo",
			DEFAULT_GITHUB_REPO_SLUG,
			"--base",
			base,
			"--head",
			head,
			"--title",
			title,
			"--body",
			body,
		];
		if (draft) {
			ghArgs.push("--draft");
		}
		if (tryGh(ghArgs, { secrets: context.secrets })) {
			return;
		}
	}

	const token = requireRemoteToken(context);
	const request = buildPrCreateRequest({
		token,
		title,
		head,
		base,
		body,
		draft,
	});
	const pullRequest = await requestGitHub(request, {
		secrets: context.secrets,
	});
	console.log(
		`Created PR #${pullRequest.number}: ${pullRequest.html_url ?? pullRequest.url}`,
	);
};

const runPrMerge = async (positionals, flags) => {
	const prNumber = assertPrNumber(positionals[0]);
	const mergeMethod = assertMergeMethod(flags["merge-method"] ?? flags.method);
	const deleteBranch = Boolean(flags["delete-branch"]);
	const skipGh = Boolean(flags["rest-only"] || flags["no-gh"]);
	const context = getRemoteContext(flags.remote ?? "origin");
	warnIfRemoteRepoDiffers(context.auth);

	if (!skipGh) {
		const ghArgs = [
			"pr",
			"merge",
			String(prNumber),
			"--repo",
			DEFAULT_GITHUB_REPO_SLUG,
			`--${mergeMethod}`,
		];
		if (deleteBranch) {
			ghArgs.push("--delete-branch");
		}
		if (flags["commit-title"]) {
			ghArgs.push("--subject", flags["commit-title"]);
		}
		if (flags["commit-message"]) {
			ghArgs.push("--body", flags["commit-message"]);
		}
		if (flags.sha) {
			ghArgs.push("--match-head-commit", flags.sha);
		}
		if (tryGh(ghArgs, { secrets: context.secrets })) {
			return;
		}
	}

	const token = requireRemoteToken(context);
	const pr = deleteBranch
		? await requestGitHub(buildPrViewRequest(prNumber, token), {
				secrets: context.secrets,
			})
		: undefined;

	const mergeRequest = buildPrMergeRequest(prNumber, {
		token,
		mergeMethod,
		commitTitle: flags["commit-title"],
		commitMessage: flags["commit-message"],
		expectedHeadSha: flags.sha,
	});
	const mergeResult = await requestGitHub(mergeRequest, {
		secrets: context.secrets,
	});

	if (!mergeResult?.merged) {
		throw new GitHubApiError(
			`GitHub API did not report PR #${prNumber} as merged: ${mergeResult?.message ?? "unknown response"}`,
		);
	}
	console.log(
		`Merged PR #${prNumber} with ${mergeMethod}: ${mergeResult.sha ?? "sha unavailable"}`,
	);

	if (!deleteBranch) {
		return;
	}

	const headRepo = pr?.head?.repo?.full_name;
	const headRef = pr?.head?.ref;
	if (!headRepo || !headRef) {
		console.warn("Branch deletion skipped: PR head repo/ref was unavailable.");
		return;
	}
	assertSafeBranchDeletion(headRef);
	if (headRepo !== DEFAULT_GITHUB_REPO_SLUG) {
		console.warn(
			`Branch deletion skipped: PR head repo is ${headRepo}, not ${DEFAULT_GITHUB_REPO_SLUG}.`,
		);
		return;
	}

	await requestGitHub(buildDeleteBranchRequest(headRef, token), {
		secrets: context.secrets,
	});
	console.log(`Deleted branch ${headRef}.`);
};

const getCheckRunState = (checkRun) => {
	if (checkRun.status === "completed") {
		return checkRun.conclusion ?? "completed";
	}
	return checkRun.status ?? "unknown";
};

const summarizeCheckState = (checkRuns, statuses) => {
	const failingCheckConclusions = new Set([
		"action_required",
		"cancelled",
		"failure",
		"startup_failure",
		"timed_out",
	]);
	const passingCheckConclusions = new Set(["neutral", "skipped", "success"]);
	const failingStatuses = new Set(["error", "failure"]);

	let hasFailure = false;
	let hasPending = false;
	let total = 0;

	for (const checkRun of checkRuns) {
		total += 1;
		if (checkRun.status !== "completed") {
			hasPending = true;
			continue;
		}
		if (failingCheckConclusions.has(checkRun.conclusion)) {
			hasFailure = true;
		} else if (!passingCheckConclusions.has(checkRun.conclusion)) {
			hasPending = true;
		}
	}

	for (const status of statuses) {
		total += 1;
		if (failingStatuses.has(status.state)) {
			hasFailure = true;
		} else if (status.state !== "success") {
			hasPending = true;
		}
	}

	if (hasFailure) {
		return { state: "failure", exitCode: 1, total };
	}
	if (hasPending) {
		return { state: "pending", exitCode: 2, total };
	}
	return { state: total === 0 ? "none" : "success", exitCode: 0, total };
};

const runPrChecks = async (positionals, flags) => {
	const prNumber = assertPrNumber(positionals[0]);
	const skipGh = Boolean(flags["rest-only"] || flags["no-gh"]);
	const context = getRemoteContext(flags.remote ?? "origin");
	warnIfRemoteRepoDiffers(context.auth);

	if (!skipGh) {
		if (
			tryGh(
				["pr", "checks", String(prNumber), "--repo", DEFAULT_GITHUB_REPO_SLUG],
				{ secrets: context.secrets },
			)
		) {
			return;
		}
	}

	const token = requireRemoteToken(context);
	const pr = await requestGitHub(buildPrViewRequest(prNumber, token), {
		secrets: context.secrets,
	});
	const sha = pr?.head?.sha;
	if (!sha) {
		throw new GitHubApiError(
			`Could not determine head SHA for PR #${prNumber}.`,
		);
	}

	const [checkRuns, combinedStatus] = await Promise.all([
		requestGitHub(buildCheckRunsRequest(sha, token), {
			secrets: context.secrets,
		}),
		requestGitHub(buildCombinedStatusRequest(sha, token), {
			secrets: context.secrets,
		}),
	]);

	const runs = checkRuns.check_runs ?? [];
	const statuses = combinedStatus.statuses ?? [];
	const summary = summarizeCheckState(runs, statuses);

	console.log(
		`PR #${prNumber} checks for ${pr.head?.ref ?? "unknown branch"} @ ${sha.slice(0, 12)}`,
	);
	console.log(
		`Overall: ${summary.state} (${summary.total} REST check/status item(s))`,
	);

	if (runs.length > 0) {
		console.log("Check runs:");
		for (const run of runs) {
			console.log(`- ${run.name}: ${getCheckRunState(run)}`);
		}
	}

	if (statuses.length > 0) {
		console.log("Commit statuses:");
		for (const status of statuses) {
			const description = status.description ? ` — ${status.description}` : "";
			console.log(`- ${status.context}: ${status.state}${description}`);
		}
	}

	if (summary.state === "none") {
		console.log(
			"No check runs or commit statuses were reported by the REST API.",
		);
	}

	process.exitCode = summary.exitCode;
};

const main = async (argv) => {
	const { command, flags, positionals } = parseArgs(argv);

	if (!command || flags.help || command === "help") {
		console.log(usage);
		return;
	}

	switch (command) {
		case "diagnose":
			await runDiagnose(flags);
			break;
		case "pr-create":
			await runPrCreate(flags);
			break;
		case "pr-merge":
			await runPrMerge(positionals, flags);
			break;
		case "pr-checks":
			await runPrChecks(positionals, flags);
			break;
		default:
			throw new UserError(`Unknown command: ${command}\n\n${usage}`);
	}
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	main(process.argv.slice(2)).catch((error) => {
		const secrets = [];
		console.error(redactSecrets(error.message, secrets));
		if (!(error instanceof UserError)) {
			process.exitCode = 1;
		} else {
			process.exitCode = 2;
		}
	});
}
