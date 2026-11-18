/**
 * The `ws` namespace APPSYNC_JS handler, evaluated the way AppSync would see
 * it: the source file itself, with the `@aws-appsync/utils` import replaced by
 * a fake `util` (the package is not a dependency), in a fresh V8 context with
 * no Node globals. The fake `unauthorized()` throws, as the runtime halts.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { workspaceChannelPath } from "../v2/contract";

const SOURCE = readFileSync(
	fileURLToPath(new URL("./ws-namespace.js", import.meta.url)),
	"utf8",
);
const IMPORT_LINE = 'import { util } from "@aws-appsync/utils";';
const WS_A = "0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a";
const WS_B = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b";
const CH_A = workspaceChannelPath(WS_A, "a".repeat(16));
const CH_B = workspaceChannelPath(WS_B, "b".repeat(16));

class Unauthorized extends Error {}

type Handlers = {
	onSubscribe?: (ctx: unknown) => unknown;
	onPublish?: unknown;
};

const load = () => {
	const unauthorized = vi.fn(() => {
		throw new Unauthorized("Unauthorized");
	});
	const script = SOURCE.replace(IMPORT_LINE, "").replace(
		"export function onSubscribe(",
		"function onSubscribe(",
	);
	const handlers: Handlers = runInNewContext(
		`"use strict";\n${script}\n;({ onSubscribe: typeof onSubscribe === "function" ? onSubscribe : undefined, onPublish: typeof onPublish === "undefined" ? undefined : onPublish })`,
		{ util: { unauthorized } },
	);
	return { handlers, unauthorized };
};

const ctx = (identity: unknown, path: unknown) => ({
	identity,
	info: {
		channel: {
			path,
			segments: typeof path === "string" ? path.split("/").filter(Boolean) : [],
		},
		channelNamespace: { name: "ws" },
		operation: "SUBSCRIBE",
	},
	request: { headers: {}, domainName: null },
});

const lambdaIdentity = (ch: unknown) => ({
	handlerContext: { uid: "0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c", ws: WS_A, ch },
});

describe("ws namespace onSubscribe (APPSYNC_JS)", () => {
	it("is plain APPSYNC_JS: one utils import, only onSubscribe, no unsupported syntax or Node APIs", () => {
		expect(SOURCE.split(IMPORT_LINE)).toHaveLength(2);
		expect(SOURCE.length).toBeLessThanOrEqual(32_768);
		const code = SOURCE.replace(/\/\*[\s\S]*?\*\//g, "").replace(
			/\/\/.*$/gm,
			"",
		);
		expect(code.match(/\bexport\b/g)).toHaveLength(1);
		expect(code.match(/\bimport\b/g)).toHaveLength(1);
		expect(code).not.toMatch(/\bonPublish\b/);
		expect(code).not.toMatch(
			/\b(try|catch|finally|throw|while|do|continue|class|async|await|new|in|require|process|Buffer|globalThis|eval|Function)\b/,
		);
		expect(code).not.toMatch(/\+\+|--|~|for\s*\(/);
		expect(code).not.toMatch(/[=(,:!&|?]\s*\/[^/*]/);
		const { handlers } = load();
		expect(typeof handlers.onSubscribe).toBe("function");
		expect(handlers.onPublish).toBeUndefined();
	});

	it("allows the exact channel named by the authorizer's handlerContext", () => {
		const { handlers, unauthorized } = load();
		expect(
			handlers.onSubscribe?.(ctx(lambdaIdentity(CH_A), CH_A)),
		).toBeUndefined();
		expect(unauthorized).not.toHaveBeenCalled();
	});

	const rejected: Array<[string, unknown, unknown]> = [
		["another workspace's channel", lambdaIdentity(CH_A), CH_B],
		["namespace wildcard", lambdaIdentity(CH_A), "/ws/*"],
		["workspace wildcard", lambdaIdentity(CH_A), `/ws/${WS_A}/*`],
		["wildcard in both (never allowed)", lambdaIdentity("/ws/*"), "/ws/*"],
		["trailing slash", lambdaIdentity(CH_A), `${CH_A}/`],
		["case variant", lambdaIdentity(CH_A), CH_A.toUpperCase()],
		["missing identity", undefined, CH_A],
		["null identity", null, CH_A],
		[
			"IAM identity (no handlerContext)",
			{
				accountId: "000000000000",
				userArn: "arn:aws:iam::000000000000:role/x",
			},
			CH_A,
		],
		[
			"handlerContext without ch",
			{ handlerContext: { uid: "u", ws: WS_A } },
			CH_A,
		],
		["non-string ch", lambdaIdentity(42), CH_A],
		["empty ch and path", lambdaIdentity(""), ""],
		["missing ch and missing path", { handlerContext: {} }, undefined],
	];

	it.each(
		rejected,
	)("rejects %s with util.unauthorized()", (_, identity, path) => {
		const { handlers, unauthorized } = load();
		expect(() => handlers.onSubscribe?.(ctx(identity, path))).toThrow(
			Unauthorized,
		);
		expect(unauthorized).toHaveBeenCalledTimes(1);
	});

	it("rejects a context without info", () => {
		const { handlers, unauthorized } = load();
		expect(() =>
			handlers.onSubscribe?.({ identity: lambdaIdentity(CH_A) }),
		).toThrow(Unauthorized);
		expect(unauthorized).toHaveBeenCalledTimes(1);
	});
});
