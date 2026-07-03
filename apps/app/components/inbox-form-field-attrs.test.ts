import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const inboxFormFieldFiles = [
	"operator-sidebar.tsx",
	"message-search.tsx",
	"inbox-workspace.tsx",
	"inbox-mobile-layout.tsx",
];

const formFieldTagPattern =
	/<(?:input|Input|Textarea|SidebarInput)\b[\s\S]*?\/>/g;

describe("inbox form field autofill hygiene", () => {
	it("gives every inbox form field a stable id or name", () => {
		const violations = inboxFormFieldFiles.flatMap((fileName) => {
			const source = readFileSync(join(__dirname, fileName), "utf8");

			return Array.from(source.matchAll(formFieldTagPattern)).flatMap(
				(match) => {
					const tag = match[0];
					if (/\s(?:id|name)=/.test(tag)) {
						return [];
					}

					const line = source.slice(0, match.index).split("\n").length;
					return [`${fileName}:${line}`];
				},
			);
		});

		expect(violations).toEqual([]);
	});

	it("keeps mobile inbox search on the server-backed MessageSearch path", () => {
		const source = readFileSync(
			join(__dirname, "inbox-mobile-layout.tsx"),
			"utf8",
		);

		expect(source).toContain("<MessageSearch");
		expect(source).not.toContain("inbox-mobile-conversation-filter");
		expect(source).not.toContain("setQuery");
	});
});
