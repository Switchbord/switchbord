import { createMetadata } from "@repo/seo/metadata";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { LandingNav } from "@/components/landing-nav";

type CaseStudy = {
	slug: string;
	logo: string;
	bodySections: readonly {
		id: string;
		type: "paragraph" | "list";
		items?: readonly string[];
	}[];
};

const caseStudies: CaseStudy[] = [
	{
		slug: "gbvai",
		logo: "/switchbord_icon_transparent.png",
		bodySections: [
			{ id: "intro", type: "paragraph" },
			{ id: "challenge", type: "paragraph" },
			{ id: "solution", type: "paragraph" },
			{
				id: "results",
				type: "list",
				items: ["visibility", "templates", "responseTime", "auditTrail"],
			},
		],
	},
];

function getCaseStudy(slug: string): CaseStudy | undefined {
	return caseStudies.find((s) => s.slug === slug);
}

export function generateStaticParams() {
	return caseStudies.map((s) => ({ slug: s.slug }));
}

type Props = {
	params: Promise<{ slug: string }>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
	const { slug } = await params;
	const study = getCaseStudy(slug);
	if (!study) return {};

	const t = await getTranslations("customers");
	return createMetadata({
		title: t("story.metadataTitle", {
			title: t(`stories.${study.slug}.title`),
		}),
		description: t("story.metadataDescription", {
			company: t(`stories.${study.slug}.company`),
			result: t(`stories.${study.slug}.result`),
		}),
		pathname: `/customers/${study.slug}`,
	});
}

const CustomerStoryPage = async ({ params }: Props) => {
	const { slug } = await params;
	const study = getCaseStudy(slug);
	if (!study) notFound();

	const t = await getTranslations("customers");

	return (
		<div className="min-h-screen bg-background text-foreground">
			<LandingNav />

			<main className="mx-auto max-w-3xl px-6 py-16">
				<div className="mb-10">
					<Link
						href={"/customers" as Route}
						className="inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
					>
						<svg
							viewBox="0 0 16 16"
							fill="currentColor"
							className="size-3.5"
							aria-hidden="true"
						>
							<path
								fillRule="evenodd"
								d="M14 8a.75.75 0 0 1-.75.75H4.56l2.22 2.22a.75.75 0 1 1-1.06 1.06l-3.5-3.5a.75.75 0 0 1 0-1.06l3.5-3.5a.75.75 0 0 1 1.06 1.06L4.56 7.25H13.25A.75.75 0 0 1 14 8Z"
								clipRule="evenodd"
							/>
						</svg>
						{t("story.allStories")}
					</Link>
				</div>

				<div className="mb-10 border-b border-border pb-10">
					<div className="flex items-center gap-4">
						<div className="flex size-14 items-center justify-center rounded-xl border border-border bg-muted/40">
							{/* biome-ignore lint/performance/noImgElement: intentional, no Next.js Image in marketing pages */}
							<img
								src={study.logo}
								alt={t(`stories.${study.slug}.company`)}
								width={36}
								height={36}
								className="size-9 object-contain"
							/>
						</div>
						<div>
							<h1 className="text-2xl font-bold tracking-tight">
								{t(`stories.${study.slug}.company`)}
							</h1>
							<p className="text-sm text-muted-foreground">
								{t(`stories.${study.slug}.industry`)}
							</p>
						</div>
					</div>

					<h2 className="mt-6 text-3xl font-bold tracking-tight leading-snug">
						{t(`stories.${study.slug}.title`)}
					</h2>
				</div>

				<div className="mb-12 grid grid-cols-3 gap-4 rounded-xl border border-border bg-muted/20 p-5">
					<div>
						<p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
							{t("story.industry")}
						</p>
						<p className="mt-1 text-sm font-medium">
							{t(`stories.${study.slug}.industry`)}
						</p>
					</div>
					<div>
						<p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
							{t("story.teamSize")}
						</p>
						<p className="mt-1 text-sm font-medium">
							{t(`stories.${study.slug}.teamSize`)}
						</p>
					</div>
					<div>
						<p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
							{t("story.keyResult")}
						</p>
						<p className="mt-1 text-sm font-medium text-emerald-700">
							{t(`stories.${study.slug}.result`)}
						</p>
					</div>
				</div>

				<article className="prose-like">
					{study.bodySections.map((section) => (
						<section key={section.id}>
							<h2>{t(`stories.${study.slug}.body.${section.id}.heading`)}</h2>
							{section.type === "paragraph" ? (
								<p>{t(`stories.${study.slug}.body.${section.id}.text`)}</p>
							) : (
								<ul>
									{section.items?.map((item) => (
										<li key={item}>
											{t(
												`stories.${study.slug}.body.${section.id}.items.${item}`,
											)}
										</li>
									))}
								</ul>
							)}
						</section>
					))}
				</article>

				<div className="mt-16 rounded-xl border border-emerald-500/20 bg-emerald-50 px-6 py-8 text-center">
					<p className="text-base font-semibold text-emerald-900">
						{t("story.cta.title")}
					</p>
					<p className="mt-2 text-sm text-muted-foreground">
						{t("story.cta.description")}
					</p>
					<div className="mt-4 flex flex-wrap items-center justify-center gap-3">
						<a
							href="https://app.switchbord.ai/sign-up"
							className="inline-flex items-center gap-2 rounded-lg bg-emerald-700 px-5 py-2 text-sm font-medium text-white transition-colors hover:bg-emerald-800"
						>
							{t("story.cta.primary")}
						</a>
						<a
							href="mailto:hello@switchbord.ai"
							className="inline-flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-white px-5 py-2 text-sm font-medium text-emerald-700 transition-colors hover:bg-emerald-50"
						>
							{t("story.cta.secondary")}
						</a>
					</div>
				</div>

				<div className="mt-10 border-t border-border pt-8">
					<Link
						href={"/customers" as Route}
						className="inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
					>
						<svg
							viewBox="0 0 16 16"
							fill="currentColor"
							className="size-3.5"
							aria-hidden="true"
						>
							<path
								fillRule="evenodd"
								d="M14 8a.75.75 0 0 1-.75.75H4.56l2.22 2.22a.75.75 0 1 1-1.06 1.06l-3.5-3.5a.75.75 0 0 1 0-1.06l3.5-3.5a.75.75 0 0 1 1.06 1.06L4.56 7.25H13.25A.75.75 0 0 1 14 8Z"
								clipRule="evenodd"
							/>
						</svg>
						{t("story.allStories")}
					</Link>
				</div>
			</main>
		</div>
	);
};

export default CustomerStoryPage;
