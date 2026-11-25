// `pnpm --filter cognito-triggers build`: esbuild bundle -> deterministic zip
// (dist/cognito-triggers.zip, consumed by infra/aws/foundation/cognito.tf).
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bundle, createDeterministicZip } from "./bundle";

const packageDir = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"..",
);
const zipPath = path.join(packageDir, "dist", "cognito-triggers.zip");

const zip = createDeterministicZip([
	{ name: "index.js", data: await bundle() },
]);
await mkdir(path.dirname(zipPath), { recursive: true });
await writeFile(zipPath, zip);
const sha256 = createHash("sha256").update(zip).digest("hex");
console.log(
	`apps/cognito-triggers/dist/cognito-triggers.zip ${zip.length} bytes sha256=${sha256}`,
);
