import { NextResponse } from "next/server";
import { getAllChangelog } from "@/lib/changelog";

const SITE_URL = "https://switchbord.ai";

function escapeXml(str: string): string {
	return str
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&apos;");
}

function toRfc822(isoDate: string): string {
	return new Date(isoDate).toUTCString();
}

export async function GET() {
	const entries = getAllChangelog();

	const items = entries
		.map(
			(e) => `
  <item>
    <title>${escapeXml(e.title)}</title>
    <link>${SITE_URL}/changelog/${e.slug}</link>
    <guid isPermaLink="true">${SITE_URL}/changelog/${e.slug}</guid>
    <description>${escapeXml(e.summary)}</description>
    <pubDate>${toRfc822(e.date)}</pubDate>
  </item>`,
		)
		.join("");

	const lastBuildDate =
		entries.length > 0 ? toRfc822(entries[0].date) : new Date().toUTCString();

	const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>Switchbord Changelog</title>
    <link>${SITE_URL}/changelog</link>
    <description>Release notes for every Switchbord version.</description>
    <language>en</language>
    <lastBuildDate>${lastBuildDate}</lastBuildDate>
    <atom:link href="${SITE_URL}/changelog/feed.xml" rel="self" type="application/rss+xml" />${items}
  </channel>
</rss>`;

	return new NextResponse(xml, {
		headers: {
			"Content-Type": "application/rss+xml; charset=utf-8",
			"Cache-Control": "s-maxage=3600, stale-while-revalidate",
		},
	});
}
