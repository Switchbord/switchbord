// esbuild bundle + deterministic zip of the Lambda (build.ts and the tests).
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build, type Plugin } from "esbuild";

const packageDir = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"..",
);
const repoRoot = path.resolve(packageDir, "../..");

// `*.html?raw` (supabase/templates) → text modules, named by repo-relative
// path so no absolute path of the checkout reaches the bundle.
const rawText: Plugin = {
	name: "raw-text",
	setup(context) {
		context.onResolve({ filter: /\?raw$/ }, (args) => {
			const file = path.resolve(args.resolveDir, args.path.slice(0, -4));
			const relative = path.relative(repoRoot, file).split(path.sep).join("/");
			return { path: relative, namespace: "raw-text", pluginData: file };
		});
		context.onLoad({ filter: /.*/, namespace: "raw-text" }, async (args) => ({
			contents: await readFile(args.pluginData as string, "utf8"),
			loader: "text",
		}));
	},
};

/**
 * CommonJS for nodejs22.x. `import()` is lowered to `require()` so the AWS SDK
 * resolves from the runtime's NODE_PATH (/var/runtime/node_modules); ESM
 * resolution does not read NODE_PATH.
 */
export const bundle = async (): Promise<Uint8Array> => {
	const result = await build({
		absWorkingDir: packageDir,
		entryPoints: ["src/index.ts"],
		outfile: "dist/index.js",
		bundle: true,
		write: false,
		platform: "node",
		target: "node22",
		format: "cjs",
		supported: { "dynamic-import": false },
		external: ["@aws-sdk/*"],
		plugins: [rawText],
		charset: "utf8",
		legalComments: "none",
		logLevel: "warning",
	});
	return result.outputFiles[0].contents;
};

export interface ZipEntry {
	name: string;
	data: Uint8Array;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, index) => {
	let value = index;
	for (let bit = 0; bit < 8; bit += 1) {
		value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
	}
	return value >>> 0;
});

export const crc32 = (data: Uint8Array): number => {
	let crc = 0xffffffff;
	for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
	return (crc ^ 0xffffffff) >>> 0;
};

const DOS_TIME = 0; // 00:00:00
const DOS_DATE = (1 << 5) | 1; // 1980-01-01, the earliest zip date
const FILE_MODE = 0o100644; // regular file, rw-r--r--

/**
 * Stored (uncompressed) entries in name order with a fixed timestamp and mode:
 * the same input gives the same bytes on every machine and Node version.
 */
export const createDeterministicZip = (entries: ZipEntry[]): Buffer => {
	// Code-unit order (locale-independent).
	const sorted = [...entries].sort((a, b) =>
		a.name === b.name ? 0 : a.name < b.name ? -1 : 1,
	);
	const parts: Buffer[] = [];
	const directory: Buffer[] = [];
	let offset = 0;
	for (const { name, data } of sorted) {
		const fileName = Buffer.from(name, "utf8");
		const crc = crc32(data);
		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4); // version needed: 2.0 (flags, method 0 = stored)
		local.writeUInt16LE(DOS_TIME, 10);
		local.writeUInt16LE(DOS_DATE, 12);
		local.writeUInt32LE(crc, 14);
		local.writeUInt32LE(data.length, 18);
		local.writeUInt32LE(data.length, 22);
		local.writeUInt16LE(fileName.length, 26);
		const central = Buffer.alloc(46);
		central.writeUInt32LE(0x02014b50, 0);
		central.writeUInt16LE(0x031e, 4); // made by: Unix (mode bits apply), zip 3.0
		central.writeUInt16LE(20, 6);
		central.writeUInt16LE(DOS_TIME, 12);
		central.writeUInt16LE(DOS_DATE, 14);
		central.writeUInt32LE(crc, 16);
		central.writeUInt32LE(data.length, 20);
		central.writeUInt32LE(data.length, 24);
		central.writeUInt16LE(fileName.length, 28);
		central.writeUInt32LE((FILE_MODE << 16) >>> 0, 38);
		central.writeUInt32LE(offset, 42);
		parts.push(local, fileName, Buffer.from(data));
		directory.push(central, fileName);
		offset += local.length + fileName.length + data.length;
	}
	const centralDirectory = Buffer.concat(directory);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(sorted.length, 8);
	end.writeUInt16LE(sorted.length, 10);
	end.writeUInt32LE(centralDirectory.length, 12);
	end.writeUInt32LE(offset, 16);
	return Buffer.concat([...parts, centralDirectory, end]);
};
