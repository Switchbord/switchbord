import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "dotenv";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const envFiles = [
	path.resolve(__dirname, "../.env.local"),
	path.resolve(__dirname, "../.env"),
	path.resolve(__dirname, "../../../packages/database/.env"),
];

for (const envFile of envFiles) {
	if (existsSync(envFile)) {
		config({
			override: false,
			path: envFile,
		});
	}
}
