import assert from "node:assert/strict";
import test from "node:test";

import {
	buildGitHubApiUrl,
	buildPrCreateRequest,
	buildPrMergeRequest,
	extractGitHubRemoteAuth,
	redactSecrets,
} from "./github-pr-fallback.mjs";

test("extractGitHubRemoteAuth reads the password token from an HTTPS git remote", () => {
	const auth = extractGitHubRemoteAuth(
		"https://mlenarciak:gho_unit%2Bvalue@github.com/Switchbord/switchbord.git",
	);

	assert.equal(auth.owner, "Switchbord");
	assert.equal(auth.repo, "switchbord");
	assert.equal(auth.token, "gho_unit+value");
	assert.equal(auth.tokenSource, "password");
});

test("extractGitHubRemoteAuth supports token-as-username GitHub remotes", () => {
	const auth = extractGitHubRemoteAuth(
		"https://ghp_12...cdef@github.com/Switchbord/switchbord.git",
	);

	assert.equal(auth.owner, "Switchbord");
	assert.equal(auth.repo, "switchbord");
	assert.equal(auth.token, "ghp_12...cdef");
	assert.equal(auth.tokenSource, "username");
});

test("buildGitHubApiUrl constructs encoded repo-local GitHub REST URLs", () => {
	assert.equal(
		buildGitHubApiUrl([
			"repos",
			"Switchbord",
			"switchbord",
			"pulls",
			1142,
			"merge",
		]),
		"https://api.github.com/repos/Switchbord/switchbord/pulls/1142/merge",
	);
});

test("buildPrCreateRequest and buildPrMergeRequest keep tokens out of URLs and bodies", () => {
	const token = ["gho", "unit", "token"].join("_");
	const createRequest = buildPrCreateRequest({
		token,
		title: "feat: add fallback",
		head: "fix/bord-624-gh-fallback",
		base: "main",
		body: "BORD-624",
		draft: true,
	});
	const mergeRequest = buildPrMergeRequest(1142, {
		token,
		mergeMethod: "squash",
		commitTitle: "fix: add fallback",
		commitMessage: "BORD-624",
	});

	assert.equal(createRequest.method, "POST");
	assert.equal(
		createRequest.url,
		"https://api.github.com/repos/Switchbord/switchbord/pulls",
	);
	assert.deepEqual(JSON.parse(createRequest.body), {
		title: "feat: add fallback",
		head: "fix/bord-624-gh-fallback",
		base: "main",
		body: "BORD-624",
		draft: true,
		maintainer_can_modify: true,
	});
	assert.equal(createRequest.headers.authorization, `Bearer ${token}`);
	assert.ok(!createRequest.url.includes(token));
	assert.ok(!createRequest.body.includes(token));

	assert.equal(mergeRequest.method, "PUT");
	assert.equal(
		mergeRequest.url,
		"https://api.github.com/repos/Switchbord/switchbord/pulls/1142/merge",
	);
	assert.deepEqual(JSON.parse(mergeRequest.body), {
		merge_method: "squash",
		commit_title: "fix: add fallback",
		commit_message: "BORD-624",
	});
	assert.ok(!mergeRequest.url.includes(token));
	assert.ok(!mergeRequest.body.includes(token));
});

test("redactSecrets removes raw and URL-encoded token material from logs", () => {
	const token = `${["gho", "secret"].join("_")}/with+chars`;
	const encodedToken = encodeURIComponent(token);
	const output = redactSecrets(
		`remote=https://mlenarciak:${encodedToken}@github.com/Switchbord/switchbord.git\nAuthorization: Bearer ${token}\n${encodedToken}`,
		[token],
	);

	assert.ok(!output.includes(token));
	assert.ok(!output.includes(encodedToken));
	assert.match(output, /<redacted>/);
});
