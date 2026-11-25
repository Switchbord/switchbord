/**
 * Deployment artifact tests (ADR Q §3.4 Build): the bundle and the zip are
 * reproducible, the zip is the shape Lambda expects, and the bundled handler
 * runs on plain Node against local fake AWS endpoints (no network egress).
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32 } from "node:zlib";
import { afterAll, describe, expect, it } from "vitest";

const appDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const tsupCli = join(
	dirname(createRequire(import.meta.url).resolve("tsup/package.json")),
	"dist",
	"cli-default.js",
);
const workDirs: string[] = [];

afterAll(() => {
	for (const dir of workDirs) rmSync(dir, { recursive: true, force: true });
});

const run = (args: string[]) => {
	const result = spawnSync(process.execPath, args, {
		cwd: appDir,
		encoding: "utf8",
		env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" },
	});
	if (result.status !== 0) {
		throw new Error(
			`node ${args.join(" ")} exited ${result.status}: ${result.stderr}${result.stdout}`,
		);
	}
	return result.stdout;
};

const buildAndPackage = () => {
	const dir = mkdtempSync(join(tmpdir(), "sb12-ingress-build-"));
	workDirs.push(dir);
	run([tsupCli, "--config", "tsup.config.ts", "--out-dir", dir]);
	const output = run(["scripts/package.mjs", "--dist", dir]);
	const zip = readFileSync(join(dir, "sb12-ingress.zip"));
	return {
		dir,
		output,
		zip,
		bundle: readFileSync(join(dir, "handler.mjs")),
		printedSha: /^sha256-base64=(\S+)$/m.exec(output)?.[1],
		printedBytes: Number(/^bytes=(\d+)$/m.exec(output)?.[1]),
	};
};

type ZipEntry = {
	readonly name: string;
	readonly method: number;
	readonly dosTime: number;
	readonly dosDate: number;
	readonly crc: number;
	readonly unixMode: number;
	readonly data: Buffer;
};

/** Minimal central-directory reader (stored entries), enough to check the artifact. */
const readZip = (zip: Buffer): ZipEntry[] => {
	const eocd = zip.length - 22;
	expect(zip.readUInt32LE(eocd)).toBe(0x06054b50);
	const count = zip.readUInt16LE(eocd + 10);
	let offset = zip.readUInt32LE(eocd + 16);
	const entries: ZipEntry[] = [];
	for (let index = 0; index < count; index += 1) {
		expect(zip.readUInt32LE(offset)).toBe(0x02014b50);
		const method = zip.readUInt16LE(offset + 10);
		const nameLength = zip.readUInt16LE(offset + 28);
		const extraLength = zip.readUInt16LE(offset + 30);
		const commentLength = zip.readUInt16LE(offset + 32);
		const size = zip.readUInt32LE(offset + 20);
		const local = zip.readUInt32LE(offset + 42);
		expect(zip.readUInt32LE(local)).toBe(0x04034b50);
		const dataStart =
			local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
		entries.push({
			name: zip.toString("utf8", offset + 46, offset + 46 + nameLength),
			method,
			dosTime: zip.readUInt16LE(offset + 12),
			dosDate: zip.readUInt16LE(offset + 14),
			crc: zip.readUInt32LE(offset + 16),
			unixMode: zip.readUInt32LE(offset + 38) >>> 16,
			data: zip.subarray(dataStart, dataStart + size),
		});
		offset += 46 + nameLength + extraLength + commentLength;
	}
	return entries;
};

describe("deployment artifact", () => {
	it("two builds give a byte-identical bundle and zip; the printed sha256-base64 is filebase64sha256 of the zip", () => {
		const first = buildAndPackage();
		const second = buildAndPackage();

		expect(first.bundle.equals(second.bundle)).toBe(true);
		expect(first.zip.equals(second.zip)).toBe(true);
		const sha = createHash("sha256").update(first.zip).digest("base64");
		expect(first.printedSha).toBe(sha);
		expect(second.printedSha).toBe(sha);
		expect(first.printedBytes).toBe(first.zip.byteLength);
		console.info(
			`ingress zip: sha256-base64=${sha} bytes=${first.zip.byteLength} (bundle ${first.bundle.byteLength} bytes)`,
		);

		const entries = readZip(first.zip);
		expect(entries.map((entry) => entry.name)).toEqual(["handler.mjs"]);
		const [entry] = entries;
		expect(entry?.method).toBe(0);
		expect(entry?.data.equals(first.bundle)).toBe(true);
		expect(entry?.crc).toBe(crc32(first.bundle));
		// 2000-01-01 00:00:00 (SOURCE_DATE_EPOCH 946684800) as an MS-DOS timestamp.
		expect(entry?.dosDate).toBe(((2000 - 1980) << 9) | (1 << 5) | 1);
		expect(entry?.dosTime).toBe(0);
		expect(entry?.unixMode).toBe(0o100644);

		// Everything is bundled: esbuild left only node built-ins external.
		const meta = JSON.parse(
			readFileSync(join(first.dir, "metafile-esm.json"), "utf8"),
		) as {
			outputs: Record<
				string,
				{ imports: { path: string; external?: boolean }[] }
			>;
		};
		const output = Object.entries(meta.outputs).find(([name]) =>
			name.endsWith("handler.mjs"),
		)?.[1];
		const external = (output?.imports ?? [])
			.filter((entry) => entry.external)
			.map((entry) => entry.path);
		expect(external.length).toBeGreaterThan(0);
		for (const specifier of external) {
			expect(isBuiltin(specifier), specifier).toBe(true);
		}
		expect(first.bundle.toString("utf8")).not.toContain("@vercel/oidc");
	}, 180_000);

	it("the bundled handler runs on plain Node against local fake AWS endpoints (egress blocked)", () => {
		const { dir } = buildAndPackage();
		const output = run(["scripts/smoke-bundle.mjs", "--dist", dir]);
		expect(output).toContain("smoke ok");
	}, 180_000);
});
