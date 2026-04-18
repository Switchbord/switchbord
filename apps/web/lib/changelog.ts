import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type ChangelogEntry = {
	slug: string;
	title: string;
	version: string;
	date: string;
	summary: string;
	body: string;
};

function parseFrontmatter(raw: string): {
	data: Record<string, string>;
	content: string;
} {
	const fmMatch = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
	if (!fmMatch) {
		return { data: {}, content: raw };
	}
	const [, fm, content] = fmMatch;
	const data: Record<string, string> = {};
	for (const line of fm.split("\n")) {
		const colonIdx = line.indexOf(":");
		if (colonIdx === -1) continue;
		const key = line.slice(0, colonIdx).trim();
		const val = line
			.slice(colonIdx + 1)
			.trim()
			.replace(/^["']|["']$/g, "");
		data[key] = val;
	}
	return { data, content: content.trim() };
}

/**
 * Convert minimal Markdown (headings, bold, lists, inline code, code blocks)
 * to HTML without any external dependencies.
 */
export function markdownToHtml(md: string): string {
	let html = "";
	const lines = md.split("\n");
	let inCodeBlock = false;
	let inOrderedList = false;
	let inUnorderedList = false;

	const closeLists = () => {
		if (inOrderedList) {
			html += "</ol>\n";
			inOrderedList = false;
		}
		if (inUnorderedList) {
			html += "</ul>\n";
			inUnorderedList = false;
		}
	};

	const inline = (s: string) =>
		s
			.replace(/`([^`]+)`/g, "<code>$1</code>")
			.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
			.replace(/\*([^*]+)\*/g, "<em>$1</em>")
			.replace(
				/\[([^\]]+)\]\(([^)]+)\)/g,
				'<a href="$2" class="text-emerald-700 underline underline-offset-2">$1</a>',
			);

	for (const line of lines) {
		if (line.startsWith("```")) {
			if (inCodeBlock) {
				html += "</code></pre>\n";
				inCodeBlock = false;
			} else {
				closeLists();
				const lang = line.slice(3).trim();
				html += `<pre class="overflow-x-auto rounded-md bg-zinc-100 px-4 py-3 text-sm font-mono my-4"><code${lang ? ` class="language-${lang}"` : ""}>`;
				inCodeBlock = true;
			}
			continue;
		}
		if (inCodeBlock) {
			html +=
				line
					.replace(/&/g, "&amp;")
					.replace(/</g, "&lt;")
					.replace(/>/g, "&gt;") + "\n";
			continue;
		}

		const h3 = line.match(/^### (.+)/);
		const h2 = line.match(/^## (.+)/);
		const h1 = line.match(/^# (.+)/);
		const ol = line.match(/^\d+\. (.+)/);
		const ul = line.match(/^[-*] (.+)/);

		if (h1) {
			closeLists();
			html += `<h1 class="text-2xl font-bold mt-8 mb-3 tracking-tight">${inline(h1[1])}</h1>\n`;
		} else if (h2) {
			closeLists();
			html += `<h2 class="text-xl font-semibold mt-8 mb-3 tracking-tight border-b border-border pb-2">${inline(h2[1])}</h2>\n`;
		} else if (h3) {
			closeLists();
			html += `<h3 class="text-base font-semibold mt-6 mb-2">${inline(h3[1])}</h3>\n`;
		} else if (ol) {
			if (!inOrderedList) {
				if (inUnorderedList) {
					html += "</ul>\n";
					inUnorderedList = false;
				}
				html += '<ol class="list-decimal pl-6 space-y-1 my-3 text-sm">\n';
				inOrderedList = true;
			}
			html += `<li>${inline(ol[1])}</li>\n`;
		} else if (ul) {
			if (!inUnorderedList) {
				if (inOrderedList) {
					html += "</ol>\n";
					inOrderedList = false;
				}
				html += '<ul class="list-disc pl-6 space-y-1 my-3 text-sm">\n';
				inUnorderedList = true;
			}
			html += `<li>${inline(ul[1])}</li>\n`;
		} else if (line.trim() === "") {
			closeLists();
			html += "<br />\n";
		} else {
			closeLists();
			html += `<p class="my-2 text-sm leading-relaxed text-foreground/90">${inline(line)}</p>\n`;
		}
	}

	closeLists();
	if (inCodeBlock) html += "</code></pre>\n";

	return html;
}

const CONTENT_DIR = join(process.cwd(), "content", "changelog");

export function getAllChangelog(): ChangelogEntry[] {
	const files = readdirSync(CONTENT_DIR).filter((f) => f.endsWith(".mdx"));
	const entries = files.map((file) => {
		const raw = readFileSync(join(CONTENT_DIR, file), "utf-8");
		const { data, content } = parseFrontmatter(raw);
		const slug = file.replace(/\.mdx$/, "");
		return {
			slug,
			title: data.title ?? slug,
			version: data.version ?? slug,
			date: data.date ?? "",
			summary: data.summary ?? "",
			body: content,
		} satisfies ChangelogEntry;
	});
	// Sort newest first (ISO date sort descending)
	return entries.sort((a, b) => b.date.localeCompare(a.date));
}

export function getChangelogBySlug(slug: string): ChangelogEntry | undefined {
	return getAllChangelog().find((e) => e.slug === slug);
}
