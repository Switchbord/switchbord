import { ArrowRightIcon } from "lucide-react";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { LandingNav } from "@/components/landing-nav";

export const metadata: Metadata = {
	title: "Customers · Switchbord",
	description:
		"See how teams use Switchbord to own their WhatsApp operations — real stories, real results.",
};

const caseStudies = [
	{
		slug: "gbvai",
		logo: "/switchbord_icon_transparent.png",
		company: "GBVAI",
		industry: "Technology",
		teamSize: "5–15",
		result: "100% message delivery visibility",
		excerpt:
			"Migrated all internal WhatsApp workflows from Charles to Switchbord — becoming our own first alpha customer with full delivery status and audit trail.",
	},
];

const CustomersPage = () => (
	<div className="min-h-screen bg-background text-foreground">
		<LandingNav />

		<main className="mx-auto max-w-6xl px-6 py-20">
			{/* Header */}
			<div className="mb-14 max-w-2xl">
				<span className="inline-flex items-center rounded-full border border-emerald-500/20 bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700">
					Customer stories
				</span>
				<h1 className="mt-4 text-4xl font-bold tracking-tight">
					Teams that trust Switchbord
				</h1>
				<p className="mt-4 text-lg text-muted-foreground">
					From small startups to growing ops teams — see how customers use
					Switchbord to get full control over their WhatsApp messaging.
				</p>
			</div>

			{/* Case study grid */}
			<div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
				{caseStudies.map((study) => (
					<Link
						key={study.slug}
						href={`/customers/${study.slug}` as Route}
						className="group flex flex-col rounded-xl border border-border bg-card/80 p-6 transition-all duration-200 hover:-translate-y-0.5 hover:border-emerald-500/40 hover:shadow-md"
					>
						{/* Logo */}
						<div className="mb-5 flex size-12 items-center justify-center rounded-lg border border-border bg-muted/40">
							{/* biome-ignore lint/performance/noImgElement: intentional, no Next.js Image in marketing pages */}
							<img
								src={study.logo}
								alt={study.company}
								width={32}
								height={32}
								className="size-8 object-contain"
							/>
						</div>

						{/* Company + industry */}
						<div className="mb-1 flex flex-wrap items-center gap-2">
							<span className="text-base font-semibold">{study.company}</span>
							<span className="rounded-full bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600">
								{study.industry}
							</span>
						</div>

						{/* Team size */}
						<p className="text-xs text-muted-foreground">
							Team size: {study.teamSize}
						</p>

						{/* Excerpt */}
						<p className="mt-3 flex-1 text-sm text-muted-foreground line-clamp-3">
							{study.excerpt}
						</p>

						{/* Result highlight */}
						<div className="mt-4 rounded-md border border-emerald-500/20 bg-emerald-50 px-3 py-2">
							<p className="text-xs font-medium text-emerald-700">
								Result: {study.result}
							</p>
						</div>

						{/* CTA */}
						<span className="mt-4 inline-flex items-center gap-1 text-sm font-medium text-emerald-700 transition-all group-hover:gap-1.5">
							Read story <ArrowRightIcon className="size-3.5" />
						</span>
					</Link>
				))}

				{/* Placeholder — your company? */}
				<a
					href="mailto:hello@switchbord.ai?subject=Customer%20story"
					className="group flex flex-col items-center justify-center rounded-xl border border-dashed border-border bg-card/40 p-6 text-center transition-all duration-200 hover:-translate-y-0.5 hover:border-emerald-500/40 hover:shadow-md"
				>
					<div className="flex size-12 items-center justify-center rounded-lg border border-dashed border-border bg-muted/30 text-muted-foreground">
						<svg
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							strokeWidth={1.5}
							className="size-5"
							aria-hidden="true"
						>
							<path
								strokeLinecap="round"
								strokeLinejoin="round"
								d="M12 4.5v15m7.5-7.5h-15"
							/>
						</svg>
					</div>
					<p className="mt-4 text-sm font-medium text-muted-foreground">
						Your company?
					</p>
					<p className="mt-1 text-xs text-muted-foreground">
						Share your story with the community
					</p>
					<span className="mt-4 inline-flex items-center gap-1 text-sm font-medium text-emerald-700 opacity-0 transition-all group-hover:opacity-100">
						Get in touch <ArrowRightIcon className="size-3.5" />
					</span>
				</a>
			</div>

			{/* Bottom CTA */}
			<div className="mt-20 rounded-2xl border border-emerald-500/20 bg-emerald-50 px-8 py-10 text-center">
				<h2 className="text-2xl font-semibold tracking-tight text-emerald-900">
					Become a customer story
				</h2>
				<p className="mx-auto mt-3 max-w-lg text-muted-foreground">
					Using Switchbord and getting results? We'd love to feature your team.
					Reach out and let's write it together.
				</p>
				<a
					href="mailto:hello@switchbord.ai?subject=Customer%20story%20submission"
					className="mt-6 inline-flex items-center gap-2 rounded-lg bg-emerald-700 px-6 py-2.5 text-sm font-medium text-white transition-colors hover:bg-emerald-800"
				>
					hello@switchbord.ai
					<ArrowRightIcon className="size-4" />
				</a>
			</div>
		</main>

		<footer className="mt-16 border-t border-border bg-card/30">
			<div className="mx-auto max-w-6xl px-6 py-8 text-center text-xs text-muted-foreground">
				<Link href="/" className="transition-colors hover:text-foreground">
					switchbord.ai
				</Link>
				<span className="mx-2">·</span>
				<Link
					href={"/changelog" as Route}
					className="transition-colors hover:text-foreground"
				>
					Changelog
				</Link>
				<span className="mx-2">·</span>
				<a
					href="https://github.com/GBVAI/switchbord"
					className="transition-colors hover:text-foreground"
				>
					GitHub
				</a>
			</div>
		</footer>
	</div>
);

export default CustomersPage;
