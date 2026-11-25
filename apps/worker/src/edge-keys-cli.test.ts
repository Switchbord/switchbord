import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
	type EdgeKeySet,
	EdgeKeySetError,
	parseEdgeKeySet,
} from "@repo/queue/edge-keys";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	DEFAULT_EDGE_KEYS_REGION,
	DEFAULT_EDGE_KEYS_SECRET_ID,
	listWorkspaceIdsPaged,
	RESOLVE_CONCURRENCY,
} from "./edge-keys-cli";
import {
	appSecretMarker,
	assertNoMarkerLeaks,
	createHarness,
	type FakeWorkspace,
	fails,
	linesOutsideGrammar,
	missing,
	namedError,
	own,
	recordOutput,
	registerMarker,
	shortSecretMarker,
	verifyTokenMarker,
	wordTokenMarker,
	workspace,
} from "./edge-keys-cli.test-support";

const hoisted = vi.hoisted(() => ({ loadEnv: 0, database: 0 }));
vi.mock("./load-env", () => {
	hoisted.loadEnv += 1;
	return {};
});
vi.mock("@repo/database", () => {
	hoisted.database += 1;
	return {};
});

const here = path.dirname(fileURLToPath(import.meta.url));
const workerDir = path.resolve(here, "..");

const ws = (id: string) => `ws:${id}`;
const withIdPrefix = (prefix: string, entry: FakeWorkspace): FakeWorkspace => ({
	...entry,
	id: `${prefix}${entry.id.slice(1)}`,
});
const sortedIds = (set: EdgeKeySet) => set.keys.map((key) => key.id);

// Every test: no marker secret, token or digest in any captured output line.
afterEach(() => {
	assertNoMarkerLeaks();
});

describe("leak check (self-test)", () => {
	it("fails when a marker reaches output, so the per-test check is not vacuous", () => {
		const secret = appSecretMarker();
		recordOutput(`oops ${secret}`);
		expect(() => assertNoMarkerLeaks()).toThrow(/1 marker value/);
	});
});

describe("usage (exit 2, nothing looked up)", () => {
	it.each([
		[["--bogus"]],
		[["--write", "--yes"]],
		[["-w"]],
	])("rejects unknown flags %j", async (argv) => {
		const harness = createHarness({ workspaces: [workspace()] });
		await expect(harness.run(argv)).resolves.toBe(2);
		expect(harness.stderr.join("\n")).toMatch(/unknown option/);
		expect(harness.calls.list).toBe(0);
		expect(harness.calls.lookups).toHaveLength(0);
		expect(harness.calls.fetches).toHaveLength(0);
		expect(harness.calls.writes).toHaveLength(0);
	});

	it("never echoes a value glued to an unknown flag or passed as a positional argument", async () => {
		const secret = appSecretMarker();
		for (const argv of [
			[`--app-secret=${secret}`],
			["--write", secret],
			[secret],
			[`--secret-id=${DEFAULT_EDGE_KEYS_SECRET_ID}`, `--token=${secret}`],
		]) {
			const harness = createHarness();
			await expect(harness.run(argv)).resolves.toBe(2);
			expect(harness.text()).not.toContain(secret);
			expect(harness.calls.list).toBe(0);
		}
	});

	it.each([
		[["--secret-id"], /--secret-id needs a value/],
		[["--secret-id", "--write"], /--secret-id needs a value/],
		[
			[
				"--secret-id",
				DEFAULT_EDGE_KEYS_SECRET_ID,
				"--secret-id",
				"sb12/ingress/other",
			],
			/--secret-id given twice/,
		],
		[["--force"], /--force needs --write/],
		[["--diff", "--allow-removals"], /--allow-removals needs --write/],
	])("rejects %j", async (argv, message) => {
		const harness = createHarness({ workspaces: [workspace()] });
		await expect(harness.run(argv)).resolves.toBe(2);
		expect(harness.stderr.join("\n")).toMatch(message);
		expect(harness.calls.list).toBe(0);
	});

	it("--help prints usage on stdout and exits 0 without lookups", async () => {
		const harness = createHarness({ workspaces: [workspace()] });
		await expect(harness.run(["--help"])).resolves.toBe(0);
		expect(harness.stdout.join("\n")).toMatch(
			/edge-keys:export \[--diff\] \[--write/,
		);
		expect(harness.calls.list).toBe(0);
	});
});

describe("secret id and region", () => {
	const arn = (region: string, name = "sb12/ingress/meta-webhook-AbC123") =>
		`arn:aws:secretsmanager:${region}:123456789012:secret:${name}`;

	it(`defaults to ${DEFAULT_EDGE_KEYS_SECRET_ID} in ${DEFAULT_EDGE_KEYS_REGION}`, async () => {
		const harness = createHarness({
			workspaces: [workspace(own(appSecretMarker()))],
		});
		await expect(harness.run(["--diff"])).resolves.toBe(0);
		expect(harness.calls.fetches).toEqual([
			{ secretId: "sb12/ingress/meta-webhook", region: "eu-south-1" },
		]);
		expect(harness.stdout[0]).toBe(
			"edge-keys:export mode=diff secret-id=sb12/ingress/meta-webhook region=eu-south-1 at=2026-11-18T12:00:00.000Z",
		);
	});

	it("uses INGRESS_EDGE_KEYS_SECRET_ARN and the ARN's region", async () => {
		const harness = createHarness({
			workspaces: [workspace(own(appSecretMarker()))],
			env: { INGRESS_EDGE_KEYS_SECRET_ARN: arn("eu-central-1") },
		});
		await expect(harness.run(["--diff"])).resolves.toBe(0);
		expect(harness.calls.fetches).toEqual([
			{ secretId: arn("eu-central-1"), region: "eu-central-1" },
		]);
	});

	it("--secret-id overrides the env (name => default region, ARN => its region)", async () => {
		for (const [secretId, region] of [
			["sb12/ingress/meta-webhook-r1", "eu-south-1"],
			[arn("eu-south-1"), "eu-south-1"],
		] as const) {
			const harness = createHarness({
				workspaces: [workspace(own(appSecretMarker()))],
				env: { INGRESS_EDGE_KEYS_SECRET_ARN: arn("eu-central-1") },
			});
			await expect(
				harness.run([`--secret-id=${secretId}`, "--diff"]),
			).resolves.toBe(0);
			expect(harness.calls.fetches).toEqual([{ secretId, region }]);
		}
	});

	it.each([
		["arn:aws:secretsmanager:bogus"],
		["arn:aws:s3:::sb12-webhook-raw"],
		[arn("eu-south-1", "sb12/bridge/jwt-AbC123")],
		["sb12/bridge/jwt"],
		["sb12/ingress/"],
		["sb12/ingress/meta webhook"],
	])("rejects secret id %s (exit 2, nothing looked up)", async (secretId) => {
		const harness = createHarness({ workspaces: [workspace()] });
		await expect(
			harness.run(["--secret-id", secretId, "--write"]),
		).resolves.toBe(2);
		expect(harness.stderr.join("\n")).toMatch(/secret id/);
		expect(harness.calls.list).toBe(0);
		expect(harness.calls.writes).toHaveLength(0);
	});

	it("rejects an invalid INGRESS_EDGE_KEYS_SECRET_ARN (exit 2)", async () => {
		const harness = createHarness({
			env: {
				INGRESS_EDGE_KEYS_SECRET_ARN:
					"arn:aws:secretsmanager:eu-south-1:1:secret:x",
			},
		});
		await expect(harness.run([])).resolves.toBe(2);
		expect(harness.calls.list).toBe(0);
	});

	it("refuses SELF_HOSTED=true: resolveWorkspaceSecret would return the env fallback for every workspace", async () => {
		const harness = createHarness({
			workspaces: [workspace(own(appSecretMarker()))],
			env: { SELF_HOSTED: "true", WEBHOOK_SIGNATURE_SECRET: appSecretMarker() },
		});
		await expect(harness.run(["--write"])).resolves.toBe(2);
		expect(harness.stderr.join("\n")).toMatch(/SELF_HOSTED/);
		expect(harness.calls.list).toBe(0);
		expect(harness.calls.writes).toHaveLength(0);
	});

	it("refuses META_WEBHOOK_VERIFY_TOKEN without WEBHOOK_SIGNATURE_SECRET (a key needs an app secret)", async () => {
		const harness = createHarness({
			workspaces: [workspace(own(appSecretMarker()))],
			env: { META_WEBHOOK_VERIFY_TOKEN: verifyTokenMarker() },
		});
		await expect(harness.run([])).resolves.toBe(2);
		expect(harness.stderr.join("\n")).toMatch(/WEBHOOK_SIGNATURE_SECRET/);
		expect(harness.calls.list).toBe(0);
	});
});

describe("dry run (default)", () => {
	it("resolves both secrets of every workspace, prints counts and key ids only, never calls Secrets Manager", async () => {
		const a = workspace(own(appSecretMarker()), own(verifyTokenMarker()));
		const b = workspace(own(appSecretMarker()));
		const c = workspace(missing("throw"), own(verifyTokenMarker()));
		const d = workspace(missing("undefined"), missing("undefined"));
		const harness = createHarness({
			workspaces: [a, b, c, d],
			env: {
				WEBHOOK_SIGNATURE_SECRET: appSecretMarker(),
				META_WEBHOOK_VERIFY_TOKEN: verifyTokenMarker(),
			},
		});

		await expect(harness.run([])).resolves.toBe(0);

		expect(harness.calls.fetches).toHaveLength(0);
		expect(harness.calls.writes).toHaveLength(0);
		expect(harness.calls.lookups).toHaveLength(8);
		for (const entry of [a, b, c, d]) {
			expect(harness.calls.lookups).toContainEqual({
				kind: "webhook-signing-secret",
				workspaceId: entry.id,
			});
			expect(harness.calls.lookups).toContainEqual({
				kind: "meta-verify-token",
				workspaceId: entry.id,
			});
		}
		const tenantIds = [a.id, b.id].sort();
		expect(harness.stdout).toEqual([
			"edge-keys:export mode=dry-run secret-id=sb12/ingress/meta-webhook region=eu-south-1 at=2026-11-18T12:00:00.000Z",
			"platform app_secret=set verify_token=set",
			"workspaces scanned=4 with_secret=2 without_secret=2 verify_token_only=1",
			"keys total=3 platform=1 tenant=2 verify_tokens=2 deduplicated=0",
			"key platform verify_token=yes",
			...tenantIds.map(
				(id) => `key ${ws(id)} verify_token=${id === a.id ? "yes" : "no"}`,
			),
			"dry run: Secrets Manager not called (pass --diff to compare, --write to store)",
		]);
		expect(harness.stderr).toEqual([]);
		expect(linesOutsideGrammar(harness.stdout)).toEqual([]);
	});

	it("adds the platform key only when WEBHOOK_SIGNATURE_SECRET is set", async () => {
		const tenant = workspace(own(appSecretMarker()));
		const without = createHarness({ workspaces: [tenant] });
		await expect(without.run(["--write"])).resolves.toBe(0);
		expect(without.stdout).toContain(
			"platform app_secret=unset verify_token=unset",
		);
		expect(sortedIds(without.calls.writes[0]?.set as EdgeKeySet)).toEqual([
			ws(tenant.id),
		]);

		const platformSecret = appSecretMarker();
		const withEnv = createHarness({
			workspaces: [tenant],
			env: {
				WEBHOOK_SIGNATURE_SECRET: platformSecret,
				META_WEBHOOK_VERIFY_TOKEN: "",
			},
		});
		await expect(withEnv.run(["--write"])).resolves.toBe(0);
		expect(withEnv.stdout).toContain(
			"platform app_secret=set verify_token=unset",
		);
		const written = withEnv.calls.writes[0]?.set as EdgeKeySet;
		expect(sortedIds(written)).toEqual(["platform", ws(tenant.id)]);
		expect(written.keys[0]).toEqual({
			id: "platform",
			appSecret: platformSecret,
		});
	});

	it(`resolves with at most ${RESOLVE_CONCURRENCY} lookups in flight`, async () => {
		const workspaces = Array.from({ length: 12 }, () =>
			workspace(own(appSecretMarker()), own(verifyTokenMarker())),
		);
		const harness = createHarness({ workspaces, lookupDelayMs: 2 });
		await expect(harness.run([])).resolves.toBe(0);
		expect(harness.calls.lookups).toHaveLength(24);
		expect(RESOLVE_CONCURRENCY).toBe(4);
		expect(harness.maxInFlight()).toBeLessThanOrEqual(4);
		expect(harness.maxInFlight()).toBeGreaterThan(1);
	});

	it("drops a tenant key identical to the platform key, keeps one that adds its own verify token", async () => {
		const platformSecret = appSecretMarker();
		const platformToken = verifyTokenMarker();
		const sameNoToken = workspace(own(platformSecret));
		const sameSameToken = workspace(own(platformSecret), own(platformToken));
		const sameOwnToken = workspace(
			own(platformSecret),
			own(verifyTokenMarker()),
		);
		const harness = createHarness({
			workspaces: [sameNoToken, sameSameToken, sameOwnToken],
			env: {
				WEBHOOK_SIGNATURE_SECRET: platformSecret,
				META_WEBHOOK_VERIFY_TOKEN: platformToken,
			},
		});
		await expect(harness.run(["--write"])).resolves.toBe(0);
		expect(harness.stdout).toContain(
			"workspaces scanned=3 with_secret=3 without_secret=0 verify_token_only=0",
		);
		expect(harness.stdout).toContain(
			"keys total=2 platform=1 tenant=1 verify_tokens=2 deduplicated=2",
		);
		expect(sortedIds(harness.calls.writes[0]?.set as EdgeKeySet)).toEqual([
			"platform",
			ws(sameOwnToken.id),
		]);
	});

	it("an empty key set fails validation (exit 1)", async () => {
		const harness = createHarness({
			workspaces: [workspace(), workspace(missing("undefined"))],
		});
		await expect(harness.run(["--write"])).resolves.toBe(1);
		expect(harness.stderr.join("\n")).toMatch(/no keys/);
		expect(harness.calls.fetches).toHaveLength(0);
		expect(harness.calls.writes).toHaveLength(0);
	});
});

describe("all-or-nothing", () => {
	it("a lookup error exits 1, stops scheduling lookups, never reads or writes, and redacts values", async () => {
		const platformSecret = appSecretMarker();
		const seen = appSecretMarker();
		const unknown = appSecretMarker();
		// Ids sort `broken` first: after it fails, only the 3 workspaces already in
		// flight finish (2 lookups each); nothing new is scheduled.
		const broken = withIdPrefix(
			"0",
			workspace(
				fails(
					new Error(
						`vault_rpc_error: upstream echoed ${platformSecret} and ${seen} and ${unknown}`,
					),
				),
			),
		);
		const workspaces = [
			withIdPrefix("1", workspace(own(seen))),
			broken,
			...Array.from({ length: 20 }, () =>
				withIdPrefix("f", workspace(own(appSecretMarker()))),
			),
		];
		const harness = createHarness({
			workspaces,
			env: { WEBHOOK_SIGNATURE_SECRET: platformSecret },
			lookupDelayMs: 1,
		});

		await expect(
			harness.run(["--write", "--force", "--allow-removals"]),
		).resolves.toBe(1);

		expect(harness.calls.fetches).toHaveLength(0);
		expect(harness.calls.writes).toHaveLength(0);
		expect(harness.calls.lookups.length).toBeLessThanOrEqual(1 + 3 * 2);
		const stderr = harness.stderr.join("\n");
		expect(stderr).toContain(
			`lookup failed for ${ws(broken.id)} (webhook-signing-secret): Error: vault_rpc_error: upstream echoed [redacted] and [redacted] and [redacted]`,
		);
		expect(stderr).toMatch(/nothing written/);
	});

	it("redacts every value it has seen, even ones no opaque-run rule would catch", async () => {
		const platformToken = wordTokenMarker();
		const tenantToken = wordTokenMarker();
		// Both workspaces are scheduled at once, so the tenant token is resolved
		// (and known) before the failure is formatted.
		const harness = createHarness({
			workspaces: [
				workspace(own(appSecretMarker()), own(tenantToken)),
				workspace(
					fails(new Error(`rpc said ${platformToken} / ${tenantToken}`)),
				),
			],
			env: {
				WEBHOOK_SIGNATURE_SECRET: appSecretMarker(),
				META_WEBHOOK_VERIFY_TOKEN: platformToken,
			},
		});
		await expect(harness.run(["--write"])).resolves.toBe(1);
		expect(harness.calls.writes).toHaveLength(0);
		expect(harness.stderr.join("\n")).toContain(
			"(webhook-signing-secret): Error: rpc said [redacted] / [redacted]; nothing written",
		);
	});

	it("redacts a short known value (below the output scrub floor) inside an error message", async () => {
		// "§" never appears in CLI output, so the 6-character marker cannot match by chance.
		const shortToken = registerMarker(
			`§${randomBytes(3).toString("hex").slice(0, 5)}`,
		);
		const harness = createHarness({
			workspaces: [workspace(fails(new Error(`token=${shortToken};`)))],
			env: {
				WEBHOOK_SIGNATURE_SECRET: appSecretMarker(),
				META_WEBHOOK_VERIFY_TOKEN: shortToken,
			},
		});
		await expect(harness.run([])).resolves.toBe(1);
		expect(harness.stderr.join("\n")).toContain("Error: token=[redacted];");
	});

	it("the output scrub redacts a known value even inside a composed line", async () => {
		const platformSecret = appSecretMarker();
		const harness = createHarness({
			workspaces: [workspace(own(appSecretMarker()))],
			env: { WEBHOOK_SIGNATURE_SECRET: platformSecret },
		});
		// An operator pasting the platform secret into --secret-id.
		await expect(
			harness.run(["--secret-id", `sb12/ingress/${platformSecret}`]),
		).resolves.toBe(0);
		expect(harness.stdout[0]).toContain("secret-id=sb12/ingress/[redacted] ");
	});

	it("reports a non-Error throw and an error name carrying a value without the value", async () => {
		const thrown = verifyTokenMarker();
		const inName = appSecretMarker();
		for (const error of [
			thrown,
			namedError(inName, "boom"),
			{ message: thrown },
		]) {
			const harness = createHarness({
				workspaces: [workspace(own(appSecretMarker()), fails(error))],
			});
			await expect(harness.run(["--write"])).resolves.toBe(1);
			expect(harness.calls.writes).toHaveLength(0);
			expect(harness.stderr.join("\n")).toMatch(/lookup failed for ws:/);
		}
	});

	it("a failure listing workspaces exits 1 with no lookups and no write", async () => {
		const leaked = appSecretMarker();
		const harness = createHarness({
			workspaces: [workspace(own(appSecretMarker()))],
			listError: new Error(`workspaces select failed: ${leaked}`),
		});
		await expect(harness.run(["--write"])).resolves.toBe(1);
		expect(harness.calls.lookups).toHaveLength(0);
		expect(harness.calls.writes).toHaveLength(0);
		expect(harness.stderr.join("\n")).toContain(
			"listing workspaces failed: Error: workspaces select failed: [redacted]",
		);
	});

	it("a tenant secret that fails the schema exits 1, names the key id, never reads or writes", async () => {
		const bad = workspace(own(shortSecretMarker()));
		const harness = createHarness({
			workspaces: [workspace(own(appSecretMarker())), bad],
			env: { WEBHOOK_SIGNATURE_SECRET: appSecretMarker() },
		});
		await expect(harness.run(["--write", "--force"])).resolves.toBe(1);
		expect(harness.calls.fetches).toHaveLength(0);
		expect(harness.calls.writes).toHaveLength(0);
		const stderr = harness.stderr.join("\n");
		expect(stderr).toContain(
			`invalid key ${ws(bad.id)}: appSecret must be a string of 16 to 1024 characters.`,
		);
		expect(stderr).toMatch(/validation failed; nothing written/);
	});

	it("more keys than the Lambda accepts (64) exits 1 without writing", async () => {
		const workspaces = Array.from({ length: 65 }, () =>
			workspace(own(appSecretMarker())),
		);
		const harness = createHarness({ workspaces });
		await expect(harness.run(["--write"])).resolves.toBe(1);
		expect(harness.stderr.join("\n")).toMatch(/1 to 64 keys/);
		expect(harness.calls.writes).toHaveLength(0);
	});
});

const keySet = (
	keys: ReadonlyArray<{ id: string; appSecret: string; verifyToken?: string }>,
): EdgeKeySet => parseEdgeKeySet({ version: 1, keys });

describe("--diff", () => {
	it("prints added, removed and changed ids only; reads once and never writes", async () => {
		const platformSecret = appSecretMarker();
		const kept = workspace(own(appSecretMarker()), own(verifyTokenMarker()));
		const rotated = workspace(own(appSecretMarker()));
		const tokenChanged = workspace(
			own(appSecretMarker()),
			own(verifyTokenMarker()),
		);
		const added = workspace(own(appSecretMarker()));
		const gone = randomUUID();
		const lookupValue = (lookup: unknown) =>
			(lookup as { value: string }).value;
		const current = keySet([
			{ id: "platform", appSecret: platformSecret },
			{
				id: ws(kept.id),
				appSecret: lookupValue(kept.appSecret),
				verifyToken: lookupValue(kept.verifyToken),
			},
			{ id: ws(rotated.id), appSecret: appSecretMarker() },
			{
				id: ws(tokenChanged.id),
				appSecret: lookupValue(tokenChanged.appSecret),
				verifyToken: verifyTokenMarker(),
			},
			{ id: ws(gone), appSecret: appSecretMarker() },
		]);
		const harness = createHarness({
			workspaces: [kept, rotated, tokenChanged, added],
			env: { WEBHOOK_SIGNATURE_SECRET: platformSecret },
			current,
		});

		await expect(harness.run(["--diff"])).resolves.toBe(0);

		expect(harness.calls.fetches).toHaveLength(1);
		expect(harness.calls.writes).toHaveLength(0);
		expect(harness.stdout).toContain("current present keys=5");
		expect(harness.stdout).toContain(`added ${ws(added.id)}`);
		expect(harness.stdout).toContain(`removed ${ws(gone)}`);
		expect(harness.stdout).toContain(
			`changed ${ws(rotated.id)} fields=app_secret`,
		);
		expect(harness.stdout).toContain(
			`changed ${ws(tokenChanged.id)} fields=verify_token`,
		);
		expect(harness.stdout).toContain(
			"diff added=1 removed=1 changed=2 unchanged=2",
		);
		expect(linesOutsideGrammar(harness.stdout)).toEqual([]);
	});

	it("an absent or invalid current secret diffs against an empty set (exit 0)", async () => {
		const tenant = workspace(own(appSecretMarker()));
		const absent = createHarness({ workspaces: [tenant] });
		await expect(absent.run(["--diff"])).resolves.toBe(0);
		expect(absent.stdout).toContain(
			"current absent (ResourceNotFoundException)",
		);
		expect(absent.stdout).toContain(`added ${ws(tenant.id)}`);

		const invalid = createHarness({
			workspaces: [tenant],
			current: {
				error: new EdgeKeySetError("Edge key set version must be 1."),
			},
		});
		await expect(invalid.run(["--diff"])).resolves.toBe(0);
		expect(invalid.stdout).toContain(
			"current invalid (EdgeKeySetError: Edge key set version must be 1.)",
		);
		expect(invalid.stdout).toContain(
			"diff added=1 removed=0 changed=0 unchanged=0",
		);
		expect(invalid.calls.writes).toHaveLength(0);
	});

	it("any other read failure exits 1 and redacts the message", async () => {
		const leaked = appSecretMarker();
		const harness = createHarness({
			workspaces: [workspace(own(appSecretMarker()))],
			current: {
				error: namedError("AccessDeniedException", `denied; value ${leaked}`),
			},
		});
		await expect(harness.run(["--diff"])).resolves.toBe(1);
		expect(harness.stderr.join("\n")).toContain(
			"reading the current set failed: AccessDeniedException: denied; value [redacted]",
		);
		expect(harness.calls.writes).toHaveLength(0);
	});
});

describe("--write", () => {
	it("writes exactly once with a set that parses and holds exactly the expected keys", async () => {
		const platformSecret = appSecretMarker();
		const platformToken = verifyTokenMarker();
		const a = workspace(own(appSecretMarker()), own(verifyTokenMarker()));
		const b = workspace(own(appSecretMarker()));
		const skipped = workspace(missing("throw"), own(verifyTokenMarker()));
		const versionId = randomUUID();
		const harness = createHarness({
			workspaces: [b, skipped, a],
			env: {
				WEBHOOK_SIGNATURE_SECRET: platformSecret,
				META_WEBHOOK_VERIFY_TOKEN: platformToken,
			},
			writeResult: { versionId },
		});

		await expect(harness.run(["--write"])).resolves.toBe(0);

		expect(harness.calls.writes).toHaveLength(1);
		const { target, set } = harness.calls.writes[0] as {
			target: unknown;
			set: EdgeKeySet;
		};
		expect(target).toEqual({
			secretId: DEFAULT_EDGE_KEYS_SECRET_ID,
			region: "eu-south-1",
		});
		expect(parseEdgeKeySet(JSON.parse(JSON.stringify(set)))).toEqual(set);
		const value = (lookup: unknown) => (lookup as { value: string }).value;
		const tenants = [a, b].sort((x, y) => (x.id < y.id ? -1 : 1));
		expect(set).toEqual({
			version: 1,
			keys: [
				{
					id: "platform",
					appSecret: platformSecret,
					verifyToken: platformToken,
				},
				...tenants.map((entry) =>
					entry === a
						? {
								id: ws(a.id),
								appSecret: value(a.appSecret),
								verifyToken: value(a.verifyToken),
							}
						: { id: ws(b.id), appSecret: value(b.appSecret) },
				),
			],
		});
		expect(harness.stdout).toContain(
			`wrote versionId=${versionId} keys=3 verify_tokens=2`,
		);
		expect(harness.stdout).toContain(
			"diff added=3 removed=0 changed=0 unchanged=0",
		);
		expect(linesOutsideGrammar(harness.stdout)).toEqual([]);
	});

	it("skips the write when nothing changed, unless --force", async () => {
		const secret = appSecretMarker();
		const tenant = workspace(own(secret));
		const current = keySet([{ id: ws(tenant.id), appSecret: secret }]);

		const unchanged = createHarness({ workspaces: [tenant], current });
		await expect(unchanged.run(["--write"])).resolves.toBe(0);
		expect(unchanged.calls.fetches).toHaveLength(1);
		expect(unchanged.calls.writes).toHaveLength(0);
		expect(unchanged.stdout).toContain(
			"no change: not written (pass --force to write a new version anyway)",
		);

		const forced = createHarness({ workspaces: [tenant], current });
		await expect(forced.run(["--write", "--force"])).resolves.toBe(0);
		expect(forced.calls.writes).toHaveLength(1);
	});

	it("refuses to remove keys unless --allow-removals", async () => {
		const platformSecret = appSecretMarker();
		const tenant = workspace(own(appSecretMarker()));
		const current = keySet([{ id: "platform", appSecret: platformSecret }]);

		const refused = createHarness({ workspaces: [tenant], current });
		await expect(refused.run(["--write"])).resolves.toBe(1);
		expect(refused.calls.writes).toHaveLength(0);
		expect(refused.stdout).toContain("removed platform");
		expect(refused.stderr.join("\n")).toMatch(
			/refusing to write: 1 key\(s\) would be removed/,
		);

		const allowed = createHarness({ workspaces: [tenant], current });
		await expect(allowed.run(["--write", "--allow-removals"])).resolves.toBe(0);
		expect(allowed.calls.writes).toHaveLength(1);
		expect(sortedIds(allowed.calls.writes[0]?.set as EdgeKeySet)).toEqual([
			ws(tenant.id),
		]);
	});

	it("a write failure exits 1 and redacts every value in the message", async () => {
		const platformSecret = appSecretMarker();
		const tenantSecret = appSecretMarker();
		const unknown = registerMarker("9f".repeat(20));
		const harness = createHarness({
			workspaces: [workspace(own(tenantSecret))],
			env: { WEBHOOK_SIGNATURE_SECRET: platformSecret },
			writeResult: {
				error: namedError(
					"InternalServiceError",
					`put failed: ${tenantSecret}|${platformSecret}|${unknown}\nsecond line`,
				),
			},
		});
		await expect(harness.run(["--write"])).resolves.toBe(1);
		expect(harness.calls.writes).toHaveLength(1);
		expect(harness.stderr.join("\n")).toContain(
			"write failed: InternalServiceError: put failed: [redacted]|[redacted]|[redacted] second line",
		);
	});

	it("does not echo a version id of unexpected shape", async () => {
		const odd = appSecretMarker();
		const harness = createHarness({
			workspaces: [workspace(own(appSecretMarker()))],
			writeResult: { versionId: `${odd} x` },
		});
		await expect(harness.run(["--write"])).resolves.toBe(0);
		expect(harness.stdout).toContain(
			"wrote versionId=unknown keys=1 verify_tokens=0",
		);
	});
});

describe("listWorkspaceIdsPaged", () => {
	const ids = Array.from({ length: 7 }, () => randomUUID()).sort();

	it("walks keyset pages until an empty page, so a server-side row cap cannot truncate the scan", async () => {
		const afterIds: Array<string | null> = [];
		const result = await listWorkspaceIdsPaged(async (afterId) => {
			afterIds.push(afterId);
			// The server caps every page at 2 rows, below the requested page size.
			return ids.filter((id) => afterId === null || id > afterId).slice(0, 2);
		});
		expect(result).toEqual(ids);
		expect(afterIds).toEqual([null, ids[1], ids[3], ids[5], ids[6]]);
	});

	it("throws when a page does not advance, or returns a non-string id", async () => {
		await expect(
			listWorkspaceIdsPaged(async () => [ids[0] as string]),
		).rejects.toThrow(/did not advance/);
		await expect(
			listWorkspaceIdsPaged(async () => [42 as unknown as string]),
		).rejects.toThrow(/not a string/);
	});
});

describe("module wiring", () => {
	const source = readFileSync(path.join(here, "edge-keys-cli.ts"), "utf8");

	it("importing the module loads no env files and no @repo/database", () => {
		expect(hoisted.loadEnv).toBe(0);
		expect(hoisted.database).toBe(0);
		expect(source).not.toMatch(/^import [^;]*from "@repo\/database"/m);
		expect(source).not.toMatch(/^import "\.\/load-env"/m);
		expect(source).toMatch(/await import\("\.\/load-env"\)/);
		expect(source).toMatch(/await import\("@repo\/database"\)/);
	});

	it("package.json runs the CLI with node --import tsx", () => {
		const manifest = JSON.parse(
			readFileSync(path.join(workerDir, "package.json"), "utf8"),
		) as { scripts: Record<string, string> };
		expect(manifest.scripts["edge-keys:export"]).toBe(
			"node --import tsx src/edge-keys-cli.ts",
		);
	});

	it("the script entry runs under Node's ESM loader: --help exits 0, an unknown flag exits 2", () => {
		const envSecret = appSecretMarker();
		const run = (args: readonly string[]) => {
			const result = spawnSync(
				process.execPath,
				["--import", "tsx", "src/edge-keys-cli.ts", ...args],
				{
					cwd: workerDir,
					encoding: "utf8",
					timeout: 30_000,
					env: {
						PATH: process.env.PATH,
						HOME: process.env.HOME,
						WEBHOOK_SIGNATURE_SECRET: envSecret,
						NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:9",
						AWS_EC2_METADATA_DISABLED: "true",
					},
				},
			);
			recordOutput(`${result.stdout ?? ""}\n${result.stderr ?? ""}`);
			return result;
		};
		const help = run(["--help"]);
		expect(help.status, help.stderr).toBe(0);
		expect(help.stdout).toMatch(/edge-keys:export \[--diff\] \[--write/);
		const bogus = run(["--bogus"]);
		expect(bogus.status, bogus.stderr).toBe(2);
		expect(bogus.stderr).toMatch(/unknown option --bogus/);
	}, 45_000);
});
