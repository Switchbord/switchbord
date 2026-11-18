import {
	GetSecretValueCommand,
	PutSecretValueCommand,
} from "@aws-sdk/client-secrets-manager";
import { describe, expect, it } from "vitest";
import {
	EDGE_KEY_SET_MAX_KEYS,
	type EdgeKeySet,
	EdgeKeySetError,
	fetchEdgeKeySet,
	parseEdgeKeySet,
	type SecretsManagerClientLike,
	writeEdgeKeySet,
} from "./edge-keys";
import { QueueConfigError } from "./index";

// Every secret-like value contains MARK, so a leak in an error message is
// detectable. Dummy, non-functional values; generated workspace ids.
const MARK = "SECRETMARK";
const secret = (n: number) => `${MARK}-${n}-abcdefghij`;
const WS_A = "0d7e3b1a-6c2f-4e9d-8a5b-3f1e2d4c6b8a";
const WS_B = "5b4a3c2d-1e0f-4a9b-8c7d-6e5f4a3b2c1d";
const SECRET_ID = "sb12/ingress/meta-webhook";

const validSet = {
	version: 1,
	keys: [
		{ id: "platform", appSecret: secret(1), verifyToken: `${MARK}-verify-1` },
		{ id: `ws:${WS_A}`, appSecret: secret(2) },
		{ id: `ws:${WS_B}`, appSecret: secret(3), verifyToken: null },
	],
} as const;

const expectNoLeak = (run: () => unknown) => {
	try {
		run();
	} catch (error) {
		expect(error).toBeInstanceOf(EdgeKeySetError);
		expect((error as Error).name).toBe("EdgeKeySetError");
		expect((error as Error).message).not.toContain(MARK);
		expect(String((error as Error).stack)).not.toContain(MARK);
		expect(JSON.stringify(error)).not.toContain(MARK);
		return;
	}
	expect.unreachable("expected an EdgeKeySetError");
};

const fakeSecrets = (respond: (command: unknown) => unknown) => {
	const calls: { command: unknown; options: unknown }[] = [];
	const client: SecretsManagerClientLike = {
		send: async (command, options) => {
			calls.push({ command, options });
			return respond(command);
		},
	};
	return { client, calls };
};

describe("parseEdgeKeySet", () => {
	it("accepts a JSON string or an object and normalises it", () => {
		const expected: EdgeKeySet = {
			version: 1,
			keys: [
				{
					id: "platform",
					appSecret: secret(1),
					verifyToken: `${MARK}-verify-1`,
				},
				{ id: `ws:${WS_A}`, appSecret: secret(2) },
				{ id: `ws:${WS_B}`, appSecret: secret(3) },
			],
		};
		expect(parseEdgeKeySet(JSON.stringify(validSet))).toEqual(expected);
		expect(parseEdgeKeySet(validSet)).toEqual(expected);
		// Unknown fields are ignored (forward compatible), not copied.
		const extended = parseEdgeKeySet({
			...validSet,
			updatedAt: "2026-11-18",
			keys: [{ ...validSet.keys[0], wabaIds: ["1"] }],
		});
		expect(extended.keys[0]).toEqual(expected.keys[0]);
		expect(extended).not.toHaveProperty("updatedAt");
	});

	it("accepts the maximum key count", () => {
		const keys = Array.from({ length: EDGE_KEY_SET_MAX_KEYS }, (_, i) => ({
			id: `ws:${WS_A.slice(0, -2)}${i.toString(16).padStart(2, "0")}`,
			appSecret: secret(i),
		}));
		expect(EDGE_KEY_SET_MAX_KEYS).toBe(64);
		expect(parseEdgeKeySet({ version: 1, keys }).keys).toHaveLength(64);
	});

	it.each([
		[
			"invalid JSON that contains a secret",
			`{"version":1,"keys":[{"id":"platform","appSecret":"${secret(9)}"`,
		],
		["JSON with the secret at the error position", `${secret(9)}`],
		["not an object", JSON.stringify([validSet])],
		["null", "null"],
		["version 2", { ...validSet, version: 2 }],
		["version as string", { ...validSet, version: "1" }],
		["no keys", { version: 1 }],
		["empty keys", { version: 1, keys: [] }],
		[
			"65 keys",
			{
				version: 1,
				keys: Array.from({ length: 65 }, (_, i) => ({
					id: `ws:${WS_A}`,
					appSecret: secret(i),
				})),
			},
		],
		["key not an object", { version: 1, keys: [secret(1)] }],
		[
			"unknown id form",
			{ version: 1, keys: [{ id: "admin", appSecret: secret(1) }] },
		],
		[
			"id holding the secret (swapped fields)",
			{ version: 1, keys: [{ id: secret(1), appSecret: "platform" }] },
		],
		[
			"ws id without uuid",
			{ version: 1, keys: [{ id: "ws:not-a-uuid", appSecret: secret(1) }] },
		],
		[
			"ws id uppercase",
			{
				version: 1,
				keys: [{ id: `ws:${WS_A.toUpperCase()}`, appSecret: secret(1) }],
			},
		],
		[
			"duplicate ids",
			{
				version: 1,
				keys: [
					{ id: `ws:${WS_A}`, appSecret: secret(1) },
					{ id: `ws:${WS_A}`, appSecret: secret(2) },
				],
			},
		],
		[
			"appSecret too short (15 chars)",
			{ version: 1, keys: [{ id: "platform", appSecret: `${MARK}-1234` }] },
		],
		[
			"appSecret not a string",
			{ version: 1, keys: [{ id: "platform", appSecret: 1234567890123456 }] },
		],
		["appSecret missing", { version: 1, keys: [{ id: "platform" }] }],
		[
			"appSecret too long",
			{
				version: 1,
				keys: [{ id: "platform", appSecret: `${MARK}${"x".repeat(1100)}` }],
			},
		],
		[
			"verifyToken not a string",
			{
				version: 1,
				keys: [{ id: "platform", appSecret: secret(1), verifyToken: 5 }],
			},
		],
		[
			"verifyToken empty",
			{
				version: 1,
				keys: [{ id: "platform", appSecret: secret(1), verifyToken: "" }],
			},
		],
		[
			"verifyToken too long",
			{
				version: 1,
				keys: [
					{
						id: "platform",
						appSecret: secret(1),
						verifyToken: `${MARK}${"v".repeat(600)}`,
					},
				],
			},
		],
	])("rejects %s without echoing any value", (_label, input) => {
		expectNoLeak(() => parseEdgeKeySet(input));
	});

	it("names the failing field by index", () => {
		expect(() =>
			parseEdgeKeySet({
				version: 1,
				keys: [
					{ id: "platform", appSecret: secret(1) },
					{ id: `ws:${WS_A}`, appSecret: "short" },
				],
			}),
		).toThrow(/keys\[1\]\.appSecret/);
	});
});

describe("fetchEdgeKeySet", () => {
	it("reads SecretString from Secrets Manager and validates it", async () => {
		const { client, calls } = fakeSecrets(() => ({
			SecretString: JSON.stringify(validSet),
			VersionId: "v-1",
		}));
		const set = await fetchEdgeKeySet({
			region: "eu-south-1",
			secretId: SECRET_ID,
			client,
		});
		expect(set.keys.map((key) => key.id)).toEqual([
			"platform",
			`ws:${WS_A}`,
			`ws:${WS_B}`,
		]);
		const command = calls[0]?.command as GetSecretValueCommand;
		expect(command).toBeInstanceOf(GetSecretValueCommand);
		expect(command.input).toEqual({ SecretId: SECRET_ID });
	});

	it("fails closed without leaking: binary secret, invalid JSON, invalid set", async () => {
		for (const response of [
			{ SecretBinary: new Uint8Array([1]) },
			{ SecretString: `{"version":1,"keys":[{"appSecret":"${secret(5)}"` },
			{
				SecretString: JSON.stringify({
					version: 1,
					keys: [{ id: "x", appSecret: secret(6) }],
				}),
			},
		]) {
			const { client } = fakeSecrets(() => response);
			const error = await fetchEdgeKeySet({
				region: "eu-south-1",
				secretId: SECRET_ID,
				client,
			}).then(
				() => undefined,
				(caught: unknown) => caught,
			);
			expect(error).toBeInstanceOf(EdgeKeySetError);
			expect(String((error as Error).message)).not.toContain(MARK);
		}
	});

	it("propagates Secrets Manager errors and validates its config", async () => {
		const { client } = fakeSecrets(() => {
			throw Object.assign(new Error("not found"), {
				name: "ResourceNotFoundException",
			});
		});
		await expect(
			fetchEdgeKeySet({ region: "eu-south-1", secretId: SECRET_ID, client }),
		).rejects.toMatchObject({ name: "ResourceNotFoundException" });
		await expect(
			fetchEdgeKeySet({ region: "eu-south-1", secretId: "", client }),
		).rejects.toThrow(QueueConfigError);
		await expect(
			fetchEdgeKeySet({ region: "nowhere", secretId: SECRET_ID, client }),
		).rejects.toThrow(QueueConfigError);
	});
});

describe("writeEdgeKeySet", () => {
	it("validates first and never calls Secrets Manager with an invalid set", async () => {
		const { client, calls } = fakeSecrets(() => ({}));
		const error = await writeEdgeKeySet({
			region: "eu-south-1",
			secretId: SECRET_ID,
			set: {
				version: 1,
				keys: [{ id: "platform", appSecret: `${MARK}-shrt` }],
			} as never, // 15 chars
			client,
		}).then(
			() => undefined,
			(caught: unknown) => caught,
		);
		expect(error).toBeInstanceOf(EdgeKeySetError);
		expect(String((error as Error).message)).not.toContain(MARK);
		expect(calls).toHaveLength(0);
	});

	it("writes the normalised JSON with PutSecretValue", async () => {
		const { client, calls } = fakeSecrets(() => ({ VersionId: "v-2" }));
		const result = await writeEdgeKeySet({
			region: "eu-south-1",
			secretId: SECRET_ID,
			set: validSet as never,
			client,
		});
		expect(result).toEqual({ versionId: "v-2" });
		const command = calls[0]?.command as PutSecretValueCommand;
		expect(command).toBeInstanceOf(PutSecretValueCommand);
		expect(command.input.SecretId).toBe(SECRET_ID);
		expect(JSON.parse(command.input.SecretString ?? "")).toEqual(
			parseEdgeKeySet(validSet),
		);
	});
});
