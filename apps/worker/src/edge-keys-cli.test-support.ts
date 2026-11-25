import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { EdgeKeySet } from "@repo/queue/edge-keys";
import {
	type EdgeKeySecretKind,
	type EdgeKeysCliDeps,
	type EdgeKeysCliEnv,
	type EdgeKeysTarget,
	runEdgeKeysCli,
} from "./edge-keys-cli";

/**
 * Fakes for edge-keys-cli tests (BORD-1110 Q6). Every secret and token is a
 * marker generated per test and registered here; `assertNoMarkerLeaks` (run
 * after every test) fails when a marker, or its SHA-256 digest, reached any
 * captured stdout/stderr line.
 */

const markers = new Set<string>();
const outputs: string[][] = [];

export const registerMarker = (value: string): string => {
	markers.add(value);
	return value;
};

/** Meta app secret shape: 32 random hex characters. */
export const appSecretMarker = (): string =>
	registerMarker(randomBytes(16).toString("hex"));

/** Embedded Signup verify token shape: 48 random hex characters. */
export const verifyTokenMarker = (): string =>
	registerMarker(randomBytes(24).toString("hex"));

/**
 * Operator-chosen token shape: dash-separated 8-character groups, so no
 * opaque run reaches 16 characters and only exact known-value redaction can
 * keep it out of an error message.
 */
export const wordTokenMarker = (): string =>
	registerMarker(
		Array.from({ length: 4 }, () => randomBytes(4).toString("hex")).join("-"),
	);

/** 8 hex characters: below the 16-character app secret minimum. */
export const shortSecretMarker = (): string =>
	registerMarker(randomBytes(4).toString("hex"));

/** Adds text produced outside a harness (e.g. a spawned process) to the leak check. */
export const recordOutput = (text: string): void => {
	outputs.push([text]);
};

const digests = (value: string): readonly string[] => {
	const digest = createHash("sha256").update(value, "utf8").digest();
	return [digest.toString("hex"), digest.toString("base64")];
};

/** Throws when any registered marker (or its digest) appears in captured output; then resets. */
export const assertNoMarkerLeaks = (): void => {
	const text = outputs.map((lines) => lines.join("\n")).join("\n");
	let leaks = 0;
	for (const value of markers) {
		if ([value, ...digests(value)].some((needle) => text.includes(needle))) {
			leaks += 1;
		}
	}
	markers.clear();
	outputs.length = 0;
	if (leaks > 0) {
		throw new Error(`${leaks} marker value(s) or digest(s) reached CLI output`);
	}
};

export type FakeLookup =
	| { readonly value: string }
	| { readonly missing: "throw" | "undefined" }
	| { readonly error: unknown };

export const own = (value: string): FakeLookup => ({ value });
export const missing = (mode: "throw" | "undefined" = "throw"): FakeLookup => ({
	missing: mode,
});
export const fails = (error: unknown): FakeLookup => ({ error });

export type FakeWorkspace = {
	readonly id: string;
	/** Default: missing (vault_secret_missing thrown, as resolveWorkspaceSecret does in SaaS mode). */
	readonly appSecret?: FakeLookup;
	readonly verifyToken?: FakeLookup;
};

export const workspace = (
	appSecret?: FakeLookup,
	verifyToken?: FakeLookup,
): FakeWorkspace => ({ id: randomUUID(), appSecret, verifyToken });

/** The error resolveWorkspaceSecret throws when a workspace has no entry (vault-store.ts). */
export const vaultSecretMissing = (kind: string, workspaceId: string): Error =>
	new Error(
		`vault_secret_missing: No vault entry for "${kind}" in workspace ${workspaceId}. ` +
			"Set SELF_HOSTED=true to enable env-var fallback, or store the secret via the workspace settings UI.",
	);

export const namedError = (name: string, message: string): Error =>
	Object.assign(new Error(message), { name });

export const resourceNotFound = (): Error =>
	namedError(
		"ResourceNotFoundException",
		"Secrets Manager can't find the specified secret value for staging label: AWSCURRENT",
	);

export type HarnessOptions = {
	readonly workspaces?: readonly FakeWorkspace[];
	readonly env?: EdgeKeysCliEnv;
	/** Current secret value; default: no value yet (ResourceNotFoundException). */
	readonly current?: EdgeKeySet | { readonly error: unknown };
	readonly writeResult?:
		| { readonly versionId: string | null }
		| { readonly error: unknown };
	readonly listError?: unknown;
	readonly lookupDelayMs?: number;
};

export const FIXED_NOW = new Date("2026-11-18T12:00:00.000Z");

export const createHarness = (options: HarnessOptions = {}) => {
	const workspaces = options.workspaces ?? [];
	const byId = new Map(workspaces.map((entry) => [entry.id, entry]));
	const stdout: string[] = [];
	const stderr: string[] = [];
	outputs.push(stdout, stderr);
	const calls = {
		list: 0,
		lookups: [] as Array<{ kind: EdgeKeySecretKind; workspaceId: string }>,
		fetches: [] as EdgeKeysTarget[],
		writes: [] as Array<{ target: EdgeKeysTarget; set: EdgeKeySet }>,
	};
	let inFlight = 0;
	let maxInFlight = 0;

	const deps: EdgeKeysCliDeps = {
		listWorkspaceIds: async () => {
			calls.list += 1;
			if (options.listError !== undefined) throw options.listError;
			return workspaces.map((entry) => entry.id);
		},
		resolveSecret: async (kind, workspaceId) => {
			calls.lookups.push({ kind, workspaceId });
			inFlight += 1;
			maxInFlight = Math.max(maxInFlight, inFlight);
			try {
				await new Promise((resolve) =>
					setTimeout(resolve, options.lookupDelayMs ?? 0),
				);
				const entry = byId.get(workspaceId);
				const lookup: FakeLookup = (kind === "webhook-signing-secret"
					? entry?.appSecret
					: entry?.verifyToken) ?? { missing: "throw" };
				if ("value" in lookup) return lookup.value;
				if ("error" in lookup) throw lookup.error;
				if (lookup.missing === "undefined") return undefined;
				throw vaultSecretMissing(kind, workspaceId);
			} finally {
				inFlight -= 1;
			}
		},
		platformEnv: options.env ?? {},
		fetchCurrentSet: async (target) => {
			calls.fetches.push(target);
			const current = options.current;
			if (current === undefined) throw resourceNotFound();
			if ("error" in current) throw current.error;
			return current;
		},
		writeSet: async (target, set) => {
			calls.writes.push({ target, set });
			const result = options.writeResult ?? { versionId: randomUUID() };
			if ("error" in result) throw result.error;
			return result;
		},
		stdout: (line) => {
			stdout.push(line);
		},
		stderr: (line) => {
			stderr.push(line);
		},
		clock: () => FIXED_NOW,
	};

	return {
		deps,
		stdout,
		stderr,
		calls,
		maxInFlight: () => maxInFlight,
		text: () => [...stdout, ...stderr].join("\n"),
		run: (argv: readonly string[]) => runEdgeKeysCli(argv, deps),
	};
};

const KEY_ID =
	"(?:platform|ws:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})";

/** The documented stdout grammar: counts, key ids, flags, the target and a version id. */
const STDOUT_GRAMMAR: readonly RegExp[] = [
	/^edge-keys:export mode=(?:dry-run|diff|write) secret-id=\S+ region=[a-z0-9-]+ at=\S+$/,
	/^platform app_secret=(?:set|unset) verify_token=(?:set|unset)$/,
	/^workspaces scanned=\d+ with_secret=\d+ without_secret=\d+ verify_token_only=\d+$/,
	/^keys total=\d+ platform=[01] tenant=\d+ verify_tokens=\d+ deduplicated=\d+$/,
	new RegExp(`^key ${KEY_ID} verify_token=(?:yes|no)$`),
	/^dry run: Secrets Manager not called \(pass --diff to compare, --write to store\)$/,
	/^current (?:present keys=\d+|absent \([A-Za-z]+\)|invalid \(.+\))$/,
	new RegExp(`^(?:added|removed) ${KEY_ID}$`),
	new RegExp(
		`^changed ${KEY_ID} fields=(?:app_secret|verify_token|app_secret,verify_token)$`,
	),
	/^diff added=\d+ removed=\d+ changed=\d+ unchanged=\d+$/,
	/^wrote versionId=\S+ keys=\d+ verify_tokens=\d+$/,
	/^no change: not written \(pass --force to write a new version anyway\)$/,
];

/** Returns the stdout lines that fall outside the documented grammar. */
export const linesOutsideGrammar = (lines: readonly string[]): string[] =>
	lines.filter((line) => !STDOUT_GRAMMAR.some((rule) => rule.test(line)));
