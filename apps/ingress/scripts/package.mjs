#!/usr/bin/env node
/**
 * Deterministic deployment zip for the ingress Lambda (ADR Q §3.4).
 *
 *   pnpm --filter ingress build && pnpm --filter ingress package
 *   node scripts/package.mjs [--dist <dir>]
 *
 * Writes <dist>/sb12-ingress.zip containing handler.mjs (Lambda handler
 * `handler.handler`) and prints:
 *   zip=<path>
 *   sha256-base64=<what Terraform's filebase64sha256() returns>
 *   bytes=<zip size>
 *
 * The archive is a pure function of the bundle bytes: entries sorted, STORED
 * (no deflate, so no dependency on the zlib build or CPU), fixed MS-DOS
 * timestamp from SOURCE_DATE_EPOCH (default 946684800 = 2000-01-01T00:00:00Z,
 * UTC), Unix mode 0644, no extra fields, no comments.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ZIP_NAME = "sb12-ingress.zip";
const ENTRIES = ["handler.mjs"];
const DEFAULT_SOURCE_DATE_EPOCH = 946_684_800;
const ZIP_VERSION = 20;
const MADE_BY_UNIX = (3 << 8) | ZIP_VERSION;
const FILE_MODE = 0o100644;
const MAX_ZIP32 = 0xffff_ffff;

const fail = (message) => {
	console.error(`package: ${message}`);
	process.exit(1);
};

const parseArgs = (argv) => {
	let dist = join(appDir, "dist");
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index];
		if (arg === "--dist" && argv[index + 1]) {
			dist = resolve(argv[index + 1]);
			index += 1;
		} else {
			fail(`unknown argument ${JSON.stringify(arg)} (usage: --dist <dir>)`);
		}
	}
	return { dist };
};

const sourceDateEpoch = () => {
	const raw = process.env.SOURCE_DATE_EPOCH?.trim();
	if (!raw) return DEFAULT_SOURCE_DATE_EPOCH;
	if (!/^\d{1,12}$/.test(raw)) fail("SOURCE_DATE_EPOCH must be whole seconds");
	return Number(raw);
};

/** MS-DOS date/time fields, computed in UTC so the zone never matters. */
const dosTimestamp = (epochSeconds) => {
	const date = new Date(epochSeconds * 1000);
	const year = date.getUTCFullYear();
	if (year < 1980 || year > 2107) {
		fail("SOURCE_DATE_EPOCH must fall in 1980-2107 (MS-DOS time range)");
	}
	return {
		time:
			(date.getUTCHours() << 11) |
			(date.getUTCMinutes() << 5) |
			Math.floor(date.getUTCSeconds() / 2),
		date:
			((year - 1980) << 9) |
			((date.getUTCMonth() + 1) << 5) |
			date.getUTCDate(),
	};
};

const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n += 1) {
		let c = n;
		for (let k = 0; k < 8; k += 1) {
			c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		}
		table[n] = c >>> 0;
	}
	return table;
})();

const crc32 = (bytes) => {
	let crc = 0xffffffff;
	for (let index = 0; index < bytes.length; index += 1) {
		crc = CRC_TABLE[(crc ^ bytes[index]) & 0xff] ^ (crc >>> 8);
	}
	return (crc ^ 0xffffffff) >>> 0;
};

/** A ZIP (APPNOTE 6.3) of STORED entries in the given order. */
const buildZip = (files, { time, date }) => {
	const chunks = [];
	const central = [];
	let offset = 0;
	for (const { name, data } of files) {
		const nameBytes = Buffer.from(name, "utf8");
		if (data.length > MAX_ZIP32 || offset > MAX_ZIP32)
			fail("zip64 is not supported");
		const crc = crc32(data);

		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(ZIP_VERSION, 4);
		local.writeUInt16LE(0, 6); // flags
		local.writeUInt16LE(0, 8); // method: stored
		local.writeUInt16LE(time, 10);
		local.writeUInt16LE(date, 12);
		local.writeUInt32LE(crc, 14);
		local.writeUInt32LE(data.length, 18);
		local.writeUInt32LE(data.length, 22);
		local.writeUInt16LE(nameBytes.length, 26);
		local.writeUInt16LE(0, 28); // extra length
		chunks.push(local, nameBytes, data);

		const header = Buffer.alloc(46);
		header.writeUInt32LE(0x02014b50, 0);
		header.writeUInt16LE(MADE_BY_UNIX, 4);
		header.writeUInt16LE(ZIP_VERSION, 6);
		header.writeUInt16LE(0, 8);
		header.writeUInt16LE(0, 10);
		header.writeUInt16LE(time, 12);
		header.writeUInt16LE(date, 14);
		header.writeUInt32LE(crc, 16);
		header.writeUInt32LE(data.length, 20);
		header.writeUInt32LE(data.length, 24);
		header.writeUInt16LE(nameBytes.length, 28);
		header.writeUInt16LE(0, 30); // extra length
		header.writeUInt16LE(0, 32); // comment length
		header.writeUInt16LE(0, 34); // disk number
		header.writeUInt16LE(0, 36); // internal attributes
		header.writeUInt32LE((FILE_MODE << 16) >>> 0, 38);
		header.writeUInt32LE(offset, 42);
		central.push(header, nameBytes);

		offset += local.length + nameBytes.length + data.length;
	}
	const directory = Buffer.concat(central);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(0, 4);
	end.writeUInt16LE(0, 6);
	end.writeUInt16LE(files.length, 8);
	end.writeUInt16LE(files.length, 10);
	end.writeUInt32LE(directory.length, 12);
	end.writeUInt32LE(offset, 16);
	end.writeUInt16LE(0, 20);
	return Buffer.concat([...chunks, directory, end]);
};

const main = () => {
	const { dist } = parseArgs(process.argv.slice(2));
	const epoch = sourceDateEpoch();
	const files = [...ENTRIES].sort().map((name) => {
		const path = join(dist, name);
		if (!existsSync(path)) {
			fail(`${path} is missing: run \`pnpm --filter ingress build\` first`);
		}
		return { name, data: readFileSync(path) };
	});
	const zip = buildZip(files, dosTimestamp(epoch));
	const zipPath = join(dist, ZIP_NAME);
	writeFileSync(zipPath, zip, { mode: 0o644 });
	console.log(`zip=${zipPath}`);
	console.log(
		`sha256-base64=${createHash("sha256").update(zip).digest("base64")}`,
	);
	console.log(`bytes=${zip.length}`);
	console.log(`source-date-epoch=${epoch}`);
};

main();
