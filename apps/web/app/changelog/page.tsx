import type { Metadata, Route } from "next";
import { createMetadata } from "@repo/seo/metadata";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { LandingNav } from "@/components/landing-nav";
import { getAllChangelog } from "@/lib/changelog";

export const generateMetadata = async (): Promise<Metadata> => {
	const t = await getTranslations("changelog.metadata");

	return createMetadata({
		title: t("title"),
		description: t("description"),
		pathname: "/changelog",
	});
};

function formatDate(iso: string, locale: string): string {
	const d = new Date(iso);
	return d.toLocaleDateString(locale, {
		day: "numeric",
		month: "long",
		year: "numeric",
	});
}

const ChangelogPage = async () => {
	const entries = getAllChangelog();
	const t = await getTranslations("changelog");
	const locale = await getLocale();

	return (
		<div className="min-h-screen bg-background text-foreground">
			<LandingNav />

			<main className="mx-auto max-w-3xl px-6 py-16">
				<div className="mb-12">
					<div className="mb-3 flex items-center gap-2">
						<span className="inline-flex items-center rounded-full border border-emerald-500/20 bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700">
							{t("badge")}
						</span>
						<a
							href="/changelog/feed.xml"
							className="inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
							title={t("rssTitle")}
						>
							<svg
								viewBox="0 0 20 20"
								fill="currentColor"
								className="size-3.5"
								aria-hidden="true"
							>
								<path d="M3.75 3a.75.75 0 0 0 0 1.5A11.75 11.75 0 0 1 15.5 16.25a.75.75 0 0 0 1.5 0A13.25 13.25 0 0 0 3.75 3ZM3.75 7.5a.75.75 0 0 0 0 1.5A7.25 7.25 0 0 1 11 16.25a.75.75 0 0 0 1.5 0A8.75 8.75 0 0 0 3.75 7.5ZM5 13.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0Z" />
							</svg>
							RSS
						</a>
					</div>
					<h1 className="text-3xl font-bold tracking-tight">{t("title")}</h1>
					<p className="mt-2 text-muted-foreground">{t("description")}</p>
				</div>

				<div className="space-y-4">
					{entries.map((entry) => (
						<Link
							key={entry.slug}
							href={`/changelog/${entry.slug}` as Route}
							className="group block rounded-xl border border-border bg-card/80 p-6 transition-all duration-200 hover:-translate-y-0.5 hover:border-emerald-500/30 hover:shadow-md"
						>
							<div className="flex flex-wrap items-center gap-2">
								<span className="inline-flex items-center rounded-full bg-zinc-100 px-2.5 py-0.5 font-mono text-xs font-medium text-zinc-700">
									{entry.version}
								</span>
								{entry.date && (
									<time
										dateTime={entry.date}
										className="text-xs text-muted-foreground"
									>
										{formatDate(entry.date, locale)}
									</time>
								)}
							</div>

							<h2 className="mt-3 text-lg font-semibold tracking-tight transition-colors group-hover:text-emerald-700">
								{entry.title}
							</h2>

							{entry.summary && (
								<p className="mt-1.5 text-sm text-muted-foreground line-clamp-2">
									{entry.summary}
								</p>
							)}

							<span className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-emerald-600 group-hover:gap-1.5 transition-all">
								{t("readReleaseNotes")}
								<svg
									viewBox="0 0 16 16"
									fill="currentColor"
									className="size-3"
									aria-hidden="true"
								>
									<path
										fillRule="evenodd"
										d="M2 8a.75.75 0 0 1 .75-.75h8.69L9.22 5.03a.75.75 0 1 1 1.06-1.06l3.5 3.5a.75.75 0 0 1 0 1.06l-3.5 3.5a.75.75 0 1 1-1.06-1.06l2.22-2.22H2.75A.75.75 0 0 1 2 8Z"
										clipRule="evenodd"
									/>
								</svg>
							</span>
						</Link>
					))}
				</div>
			</main>

			<footer className="border-t border-border bg-card/30">
				<div className="mx-auto max-w-3xl px-6 py-8 text-center text-xs text-muted-foreground">
					<a
						href="/changelog/feed.xml"
						className="transition-colors hover:text-foreground"
					>
						{t("footer.rss")}
					</a>
					<span className="mx-2">·</span>
					<a
						href="https://github.com/GBVAI/switchbord/releases"
						className="transition-colors hover:text-foreground"
					>
						{t("footer.githubReleases")}
					</a>
					<span className="mx-2">·</span>
					<a href="/" className="transition-colors hover:text-foreground">
						switchbord.ai
					</a>
				</div>
			</footer>
		</div>
	);
};

export default ChangelogPage;
