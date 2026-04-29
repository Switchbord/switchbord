#!/usr/bin/env node
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const roots = ["apps/app/messages", "apps/web/messages"];

const flatten = (value, prefix = "") => {
	if (value && typeof value === "object" && !Array.isArray(value)) {
		return Object.entries(value).flatMap(([key, child]) =>
			flatten(child, prefix ? `${prefix}.${key}` : key),
		);
	}
	return [prefix];
};

let failed = false;

for (const root of roots) {
	const enPath = join(root, "en.json");
	const sourceKeys = new Set(flatten(JSON.parse(readFileSync(enPath, "utf8"))));
	const files = readdirSync(root)
		.filter((file) => file.endsWith(".json"))
		.sort();

	for (const file of files) {
		const keys = new Set(
			flatten(JSON.parse(readFileSync(join(root, file), "utf8"))),
		);
		const missing = [...sourceKeys].filter((key) => !keys.has(key));
		const extra = [...keys].filter((key) => !sourceKeys.has(key));

		if (missing.length || extra.length) {
			failed = true;
			console.error(`${root}/${file} is out of sync with en.json`);
			if (missing.length) console.error(`  missing: ${missing.join(", ")}`);
			if (extra.length) console.error(`  extra: ${extra.join(", ")}`);
		}
	}
}

if (failed) {
	process.exit(1);
}

console.log("i18n message key parity OK");
