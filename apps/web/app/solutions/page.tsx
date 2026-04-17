import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import {
	ExternalLinkIcon,
	HeadphonesIcon,
	MegaphoneIcon,
	SettingsIcon,
} from "lucide-react";
import type { Metadata } from "next";
import { LandingNav } from "@/components/landing-nav";

export const metadata: Metadata = {
	title: "Solutions — Switchbord",
	description:
		"How teams use Switchbord for customer support, sales & marketing, and operations on WhatsApp.",
};

const solutions = [
	{
		icon: HeadphonesIcon,
		title: "Customer Support",
		tag: "Support teams",
		description:
			"Give your support team a shared WhatsApp inbox with real-time updates, agent assignment, and conversation history. Stop juggling personal numbers — every conversation is visible, assignable, and trackable.",
		bullets: [
			"Shared inbox — all agents see all conversations",
			"Assign conversations to agents or teams",
			"Rich media: images, docs, audio, video",
			"AI-assisted responses via Margaret",
			"Full message history, never lost",
		],
		cta: "See the Inbox",
		ctaHref: "/#features",
	},
	{
		icon: MegaphoneIcon,
		title: "Sales & Marketing",
		tag: "Marketing teams",
		description:
			"Reach your opted-in audience with targeted WhatsApp broadcasts. Build segments, schedule campaigns, and track delivery at scale — with throughput-safe dispatch that respects Meta's rate limits.",
		bullets: [
			"Segment contacts by behaviour and attributes",
			"Schedule and broadcast template messages",
			"Throughput-aware queue — no dropped sends",
			"Delivery tracking and failure observability",
			"Abandoned cart recovery, back-in-stock alerts",
		],
		cta: "See Broadcasts",
		ctaHref: "/#features",
	},
	{
		icon: SettingsIcon,
		title: "Operations",
		tag: "Ops & DevOps",
		description:
			"Keep a close eye on your WhatsApp infrastructure. The Operations view gives you a near-real-time stream of webhook events, outbox pressure, and audit activity — all in one place.",
		bullets: [
			"Live webhook ingress and processing stream",
			"Outbox queue pressure and dispatch status",
			"Provider credential and integration health",
			"API keys and workspace access management",
			"Data retention and GDPR policy controls",
		],
		cta: "See Operations",
		ctaHref: "/#features",
	},
];

const SolutionsPage = () => (
	<div className="min-h-screen bg-background text-foreground">
		<LandingNav />

		{/* Hero */}
		<section className="mx-auto max-w-5xl px-6 pt-24 pb-20">
			<div className="flex flex-col items-center text-center">
				<Badge variant="secondary" className="mb-6">
					Solutions
				</Badge>

				<h1 className="max-w-3xl text-5xl font-bold tracking-tight sm:text-6xl">
					Built for every team that touches WhatsApp
				</h1>

				<p className="mt-6 max-w-2xl text-lg text-muted-foreground">
					Whether you run support, run campaigns, or run the infrastructure —
					Switchbord has a workflow that fits.
				</p>

				<div className="mt-10 flex flex-wrap items-center justify-center gap-4">
					<Button asChild size="lg">
						<a href="https://app.switchbord.ai/sign-up">
							Start free
							<ExternalLinkIcon />
						</a>
					</Button>
					<Button asChild size="lg" variant="outline">
						<a href="https://docs.switchbord.ai">Read the docs</a>
					</Button>
				</div>
			</div>
		</section>

		{/* Solution Cards */}
		<section className="border-t bg-muted/30">
			<div className="mx-auto max-w-5xl px-6 py-24">
				<div className="grid gap-8 lg:grid-cols-3">
					{solutions.map((solution) => (
						<Card
							key={solution.title}
							className="border-border/50 flex flex-col"
						>
							<CardHeader>
								<div className="flex items-center justify-between mb-2">
									<solution.icon className="size-6 text-muted-foreground" />
									<Badge variant="outline" className="text-xs">
										{solution.tag}
									</Badge>
								</div>
								<CardTitle className="text-xl">{solution.title}</CardTitle>
							</CardHeader>
							<CardContent className="flex flex-col flex-1 gap-5">
								<CardDescription className="text-sm leading-relaxed">
									{solution.description}
								</CardDescription>
								<ul className="space-y-1.5">
									{solution.bullets.map((b) => (
										<li
											key={b}
											className="flex items-start gap-2 text-sm text-muted-foreground"
										>
											<span className="mt-0.5 text-emerald-500">✓</span>
											{b}
										</li>
									))}
								</ul>
								<div className="mt-auto pt-2">
									<Button asChild variant="outline" size="sm">
										<a href={solution.ctaHref}>{solution.cta}</a>
									</Button>
								</div>
							</CardContent>
						</Card>
					))}
				</div>
			</div>
		</section>

		{/* CTA */}
		<section className="border-t">
			<div className="mx-auto max-w-5xl px-6 py-24 text-center">
				<h2 className="text-3xl font-semibold tracking-tight">
					Start in minutes, scale without limits
				</h2>
				<p className="mt-3 text-muted-foreground">
					Self-host or use our cloud. Full control over your messaging data.
				</p>
				<div className="mt-8 flex flex-wrap items-center justify-center gap-4">
					<Button asChild size="lg">
						<a href="https://app.switchbord.ai/sign-up">
							Start free
							<ExternalLinkIcon />
						</a>
					</Button>
					<Button asChild size="lg" variant="outline">
						<a href="/">← Back to home</a>
					</Button>
				</div>
			</div>
		</section>

		{/* Footer */}
		<footer className="border-t">
			<div className="mx-auto flex max-w-5xl flex-col items-center gap-6 px-6 py-12 sm:flex-row sm:justify-between">
				<div className="flex items-center gap-2 text-sm text-muted-foreground">
					<span className="font-medium text-foreground">switchbord</span>
					<span>&middot;</span>
					<span>AGPLv3</span>
				</div>
				<nav className="flex items-center gap-6 text-sm text-muted-foreground">
					<a href="/" className="transition-colors hover:text-foreground">
						Home
					</a>
					<a
						href="/product"
						className="transition-colors hover:text-foreground"
					>
						Product
					</a>
					<a
						href="https://docs.switchbord.ai"
						className="transition-colors hover:text-foreground"
					>
						Docs
					</a>
				</nav>
			</div>
		</footer>
	</div>
);

export default SolutionsPage;
