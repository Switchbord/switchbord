#!/usr/bin/env node
import { readdirSync, readFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";

const root = resolve(process.cwd());

const files = [];
const walk = (dir) => {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (entry.name.startsWith(".")) continue;
		const full = join(dir, entry.name);
		if (entry.isDirectory()) {
			walk(full);
			continue;
		}
		if (extname(entry.name) === ".mdx") files.push(full);
	}
};

walk(root);

let missingTitle = 0;
let missingDescription = 0;
for (const file of files) {
	const content = readFileSync(file, "utf8");
	const hasTitle = /^title:\s*.+$/m.test(content);
	const hasDescription = /^description:\s*.+$/m.test(content);

	if (!hasTitle) {
		missingTitle += 1;
		console.error(`Missing title frontmatter: ${file}`);
	}
	if (!hasDescription) {
		missingDescription += 1;
		console.error(`Missing description frontmatter: ${file}`);
	}
}

if (missingTitle || missingDescription) {
	console.error(
		`SEO audit failed: ${missingTitle} files missing title, ${missingDescription} files missing description`,
	);
	process.exit(1);
}

console.log(`SEO audit passed for ${files.length} docs pages`);
