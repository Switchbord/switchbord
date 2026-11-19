// The Lambda artifact: deterministic esbuild bundle + stored zip (PR E
// packages dist/cognito-triggers.zip).
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test, vi } from "vitest";
import { bundle, crc32, createDeterministicZip } from "../scripts/bundle";
import { renderEmail } from "../src/templates";
import { COGNITO_USERNAME, customMessageEvent } from "./events";
import { SITE_URL } from "./harness";

const repoRoot = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"../../..",
);

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

describe("deterministic zip", () => {
	test("crc32 matches the standard check value", () => {
		expect(crc32(Buffer.from("123456789"))).toBe(0xcbf43926);
	});

	test("stored entry, fixed timestamp and mode; same input → same bytes", () => {
		const data = Buffer.from("exports.handler = async (event) => event;\n");
		const zip = createDeterministicZip([{ name: "index.js", data }]);
		expect(
			createDeterministicZip([{ name: "index.js", data }]).equals(zip),
		).toBe(true);

		expect(zip.readUInt32LE(0)).toBe(0x04034b50);
		expect(zip.readUInt16LE(8)).toBe(0); // method: stored
		expect(zip.readUInt16LE(10)).toBe(0); // 00:00:00
		expect(zip.readUInt16LE(12)).toBe(0x21); // 1980-01-01
		expect(zip.readUInt32LE(14)).toBe(crc32(data));
		expect(zip.readUInt32LE(18)).toBe(data.length);
		expect(zip.subarray(30, 38).toString()).toBe("index.js");
		expect(zip.subarray(38, 38 + data.length).equals(data)).toBe(true);

		const end = zip.length - 22;
		expect(zip.readUInt32LE(end)).toBe(0x06054b50);
		expect(zip.readUInt16LE(end + 10)).toBe(1);
		const central = zip.readUInt32LE(end + 16);
		expect(zip.readUInt32LE(central)).toBe(0x02014b50);
		expect(zip.readUInt32LE(central + 38) >>> 16).toBe(0o100644);
		expect(zip.readUInt32LE(central + 42)).toBe(0);
	});
});

describe("bundle", () => {
	test("is byte-identical across builds: CommonJS, AWS SDK external, templates inlined, no absolute paths", async () => {
		const first = Buffer.from(await bundle());
		expect(Buffer.from(await bundle()).equals(first)).toBe(true);
		const code = first.toString("utf8");
		expect(code).toContain('require("@aws-sdk/client-secrets-manager")');
		expect(code).not.toContain(repoRoot);
		expect(code).toContain("Finish setting up your account");
		expect(code).toContain("This link can be used once and expires soon.");
	});

	test("the bundled index.handler renders the same email as the source", async () => {
		const dir = mkdtempSync(path.join(tmpdir(), "cognito-triggers-"));
		try {
			writeFileSync(path.join(dir, "index.js"), await bundle());
			const { handler } = createRequire(import.meta.url)(
				path.join(dir, "index.js"),
			);
			vi.stubEnv("SITE_URL", SITE_URL);
			const log = vi.spyOn(console, "log").mockImplementation(() => {});
			const event = await handler(
				customMessageEvent("CustomMessage_SignUp", { next: "/invite/abc123" }),
			);
			expect(event.response.emailMessage).toBe(
				renderEmail("confirmation", {
					siteOrigin: SITE_URL,
					userName: COGNITO_USERNAME,
					codeParameter: "{####}",
					next: "/invite/abc123",
				}),
			);
			expect(log).toHaveBeenCalledWith(
				'{"triggerSource":"CustomMessage_SignUp","outcome":"rendered"}',
			);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
