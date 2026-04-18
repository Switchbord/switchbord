import type { Metadata, Route } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { LandingNav } from "@/components/landing-nav";

// ---------------------------------------------------------------------------
// Case study data — inlined to avoid adding next-mdx-remote or similar deps.
// When more stories are added, extract to a lib/customers.ts module.
// ---------------------------------------------------------------------------

type CaseStudy = {
	slug: string;
	title: string;
	company: string;
	logo: string;
	industry: string;
	teamSize: string;
	result: string;
	// biome-ignore lint/suspicious/noExplicitAny: JSX type not available without Next.js tsconfig resolution
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	body: any;
};

const GbvaiBody = () => (
	<div className="prose-like">
		<h2>From Charles to Switchbord</h2>
		<p>
			GBVAI ran a proprietary WhatsApp automation tool called Charles for
			internal operations. As we built Switchbord, we migrated all our own
			WhatsApp workflows to the platform — making us our own first alpha
			customer.
		</p>

		<h3>The challenge</h3>
		<p>
			Charles provided basic send/receive but no visibility into delivery
			status, no template management, and no audit trail. Every failed message
			required manual investigation.
		</p>

		<h3>The solution</h3>
		<p>
			Switchbord's real-time delivery status tracking (
			<span className="font-mono text-sm">
				accepted → sent → delivered → read
			</span>
			), template studio, and audit trail gave us full visibility. The
			open-source codebase meant we could adapt it to our own needs.
		</p>

		<h3>Results</h3>
		<ul>
			<li>100% delivery status visibility (vs 0% with Charles)</li>
			<li>Template approval workflow cut approval time from days to hours</li>
			<li>Inbox team response time dropped from 4h to 45min</li>
			<li>Full GDPR-compliant audit trail for every message</li>
		</ul>
	</div>
);

const caseStudies: CaseStudy[] = [
	{
		slug: "gbvai",
		title: "GBVAI — Internal Migration from Charles",
		company: "GBVAI",
		logo: "/switchbord_icon_transparent.png",
		industry: "Technology",
		teamSize: "5–15",
		result: "100% message delivery visibility",
		body: <GbvaiBody />,
	},
];

function getCaseStudy(slug: string): CaseStudy | undefined {
	return caseStudies.find((s) => s.slug === slug);
}

// ---------------------------------------------------------------------------
// Static params
// ---------------------------------------------------------------------------

export function generateStaticParams() {
	return caseStudies.map((s) => ({ slug: s.slug }));
}

// ---------------------------------------------------------------------------
// Metadata
// ---------------------------------------------------------------------------

type Props = {
	params: Promise<{ slug: string }>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
	const { slug } = await params;
	const study = getCaseStudy(slug);
	if (!study) return {};
	return {
		title: `${study.title} · Switchbord Customers`,
		description: `${study.company} achieved ${study.result} after switching to Switchbord.`,
	};
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

const CustomerStoryPage = async ({ params }: Props) => {
	const { slug } = await params;
	const study = getCaseStudy(slug);
	if (!study) notFound();

	return (
		<div className="min-h-screen bg-background text-foreground">
			<LandingNav />

			<main className="mx-auto max-w-3xl px-6 py-16">
				{/* Back link */}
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
						All customer stories
					</Link>
				</div>

				{/* Hero */}
				<div className="mb-10 border-b border-border pb-10">
					<div className="flex items-center gap-4">
						<div className="flex size-14 items-center justify-center rounded-xl border border-border bg-muted/40">
							{/* biome-ignore lint/performance/noImgElement: intentional, no Next.js Image in marketing pages */}
							<img
								src={study.logo}
								alt={study.company}
								width={36}
								height={36}
								className="size-9 object-contain"
							/>
						</div>
						<div>
							<h1 className="text-2xl font-bold tracking-tight">
								{study.company}
							</h1>
							<p className="text-sm text-muted-foreground">{study.industry}</p>
						</div>
					</div>

					<h2 className="mt-6 text-3xl font-bold tracking-tight leading-snug">
						{study.title}
					</h2>
				</div>

				{/* Metadata bar */}
				<div className="mb-12 grid grid-cols-3 gap-4 rounded-xl border border-border bg-muted/20 p-5">
					<div>
						<p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
							Industry
						</p>
						<p className="mt-1 text-sm font-medium">{study.industry}</p>
					</div>
					<div>
						<p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
							Team size
						</p>
						<p className="mt-1 text-sm font-medium">{study.teamSize}</p>
					</div>
					<div>
						<p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
							Key result
						</p>
						<p className="mt-1 text-sm font-medium text-emerald-700">
							{study.result}
						</p>
					</div>
				</div>

				{/* Article body */}
				<article>{study.body}</article>

				{/* Bottom CTA */}
				<div className="mt-16 rounded-xl border border-emerald-500/20 bg-emerald-50 px-6 py-8 text-center">
					<p className="text-base font-semibold text-emerald-900">
						Want results like these?
					</p>
					<p className="mt-2 text-sm text-muted-foreground">
						Start for free or get in touch — we'll help you migrate.
					</p>
					<div className="mt-4 flex flex-wrap items-center justify-center gap-3">
						<a
							href="https://app.switchbord.ai/sign-up"
							className="inline-flex items-center gap-2 rounded-lg bg-emerald-700 px-5 py-2 text-sm font-medium text-white transition-colors hover:bg-emerald-800"
						>
							Get started free
						</a>
						<a
							href="mailto:hello@switchbord.ai"
							className="inline-flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-white px-5 py-2 text-sm font-medium text-emerald-700 transition-colors hover:bg-emerald-50"
						>
							Talk to us
						</a>
					</div>
				</div>

				{/* Back link (bottom) */}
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
						All customer stories
					</Link>
				</div>
			</main>
		</div>
	);
};

export default CustomerStoryPage;
