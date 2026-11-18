/**
 * Safety rails of the R1 fake-Meta sender (scripts/fake-meta-send.mjs). Every
 * case exits before any network call: dry run, or a refused argument.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { randomSecret } from "./testing";

const script = join(
	dirname(fileURLToPath(import.meta.url)),
	"..",
	"scripts",
	"fake-meta-send.mjs",
);
const dir = mkdtempSync(join(tmpdir(), "sb12-fake-meta-send-"));
const secret = randomSecret();
const keyFile = join(dir, "test-key");
writeFileSync(keyFile, `${secret}\n`, { mode: 0o600 });
chmodSync(keyFile, 0o600);

afterAll(() => {
	rmSync(dir, { recursive: true, force: true });
});

const run = (args: string[]) =>
	spawnSync(process.execPath, [script, ...args], {
		encoding: "utf8",
		env: { PATH: process.env.PATH ?? "" },
	});

describe("fake-meta-send", () => {
	it("--dry-run signs and self-checks synthetic deliveries, sends nothing and never prints the key", () => {
		const result = run(["--key-file", keyFile, "--count", "25", "--dry-run"]);
		expect(result.status).toBe(0);
		expect(result.stdout).toContain("dry run: 25 synthetic deliveries");
		expect(`${result.stdout}${result.stderr}`).not.toContain(secret);
	});

	it("refuses a key file readable by group or others", () => {
		const loose = join(dir, "loose-key");
		writeFileSync(loose, secret, { mode: 0o644 });
		chmodSync(loose, 0o644);
		const result = run(["--key-file", loose, "--dry-run"]);
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("0600");
		expect(result.stderr).not.toContain(secret);
	});

	it.each([
		[
			"a production api host",
			"https://api.switchbord.ai/webhooks/meta",
			"refusing",
		],
		["plain http", "http://ingress.example.com/webhooks/meta", "https"],
		[
			"another path",
			"https://abc123.execute-api.eu-south-1.amazonaws.com/other",
			"/webhooks/meta",
		],
	])("refuses %s before sending", (_label, url, message) => {
		const result = run(["--key-file", keyFile, "--url", url, "--count", "1"]);
		expect(result.status).toBe(1);
		expect(result.stderr).toContain(message);
	});
});
