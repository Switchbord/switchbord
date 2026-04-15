import type { Metadata } from "next";
import {
	BotIcon,
	ExternalLinkIcon,
	InboxIcon,
	SendHorizontalIcon,
} from "lucide-react";
import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import { LandingNav } from "@/components/landing-nav";

export const metadata: Metadata = {
	title: "Product — Switchbord",
	description:
		"Everything your team needs to manage WhatsApp at scale. Shared inbox, broadcast campaigns, and AI agents.",
};

const features = [
	{
		icon: InboxIcon,
		title: "Inbox",
		badge: "Live",
		description:
			"A multi-agent shared inbox built for WhatsApp support teams. Real-time conversation updates via Supabase subscriptions, operator assignment, status management, and rich media support — so every agent always has the full picture.",
		highlights: [
			"Real-time updates — no refresh needed",
			"Assignment and hand-off between agents",
			"Rich media: images, video, docs, audio",
			"Interactive messages: buttons and lists",
		],
	},
	{
		icon: SendHorizontalIcon,
		title: "Broadcasts",
		badge: "Live",
		description:
			"Send targeted WhatsApp template messages to contact segments. The broadcast engine is throughput-aware, respects Meta rate limits, and gives you queue-safe scheduling with full delivery observability.",
		highlights: [
			"Segment-based targeting",
			"Throughput-aware dispatch queue",
			"Delivery status and failure tracking",
			"Template lifecycle management",
		],
	},
	{
		icon: BotIcon,
		title: "AI Agents — Margaret",
		badge: "Beta",
		description:
			"Margaret is your workspace AI assistant. Powered by OpenAI, Anthropic, OpenRouter, or a self-hosted model of your choice, she can answer questions, draft replies, and act as a first-line responder — all with full workspace context.",
		highlights: [
			"Works with OpenAI, Anthropic, OpenRouter, Ollama, vLLM",
			"Bring your own API keys — stored encrypted per workspace",
			"Tool-use and multi-step agent execution",
			"Privacy settings to control AI data access",
		],
	},
];

const ProductPage = () => (
	<div className="min-h-screen bg-background text-foreground">
		<LandingNav />

		{/* Hero */}
		<section className="mx-auto max-w-5xl px-6 pt-24 pb-20">
			<div className="flex flex-col items-center text-center">
				<Badge variant="secondary" className="mb-6">
					Platform Overview
				</Badge>

				<h1 className="max-w-3xl text-5xl font-bold tracking-tight sm:text-6xl">
					Everything your team needs to manage WhatsApp at scale
				</h1>

				<p className="mt-6 max-w-2xl text-lg text-muted-foreground">
					Switchbord gives your team a shared inbox, powerful broadcast tools,
					and AI-assisted workflows — all running on infrastructure you control.
				</p>

				<div className="mt-10 flex flex-wrap items-center justify-center gap-4">
					<Button asChild size="lg">
						<a href="https://app.switchbord.ai/sign-up">
							Get started free
							<ExternalLinkIcon />
						</a>
					</Button>
					<Button asChild size="lg" variant="outline">
						<a href="https://docs.switchbord.ai">
							Read the docs
						</a>
					</Button>
				</div>
			</div>
		</section>

		{/* Feature Grid */}
		<section className="border-t bg-muted/30">
			<div className="mx-auto max-w-5xl px-6 py-24">
				<div className="mb-12 text-center">
					<h2 className="text-3xl font-semibold tracking-tight">
						Core features
					</h2>
					<p className="mt-3 text-muted-foreground">
						Three pillars that power every Switchbord workspace.
					</p>
				</div>

				<div className="grid gap-8 lg:grid-cols-3">
					{features.map((feature) => (
						<Card key={feature.title} className="border-border/50 flex flex-col">
							<CardHeader>
								<div className="flex items-center justify-between mb-2">
									<feature.icon className="size-6 text-muted-foreground" />
									<Badge variant="outline" className="text-xs">
										{feature.badge}
									</Badge>
								</div>
								<CardTitle className="text-xl">{feature.title}</CardTitle>
							</CardHeader>
							<CardContent className="flex flex-col flex-1 gap-4">
								<CardDescription className="text-sm leading-relaxed">
									{feature.description}
								</CardDescription>
								<ul className="mt-auto space-y-1.5">
									{feature.highlights.map((h) => (
										<li
											key={h}
											className="flex items-start gap-2 text-sm text-muted-foreground"
										>
											<span className="mt-0.5 text-emerald-500">✓</span>
											{h}
										</li>
									))}
								</ul>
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
					Ready to get started?
				</h2>
				<p className="mt-3 text-muted-foreground">
					Create your workspace in minutes. No credit card required.
				</p>
				<div className="mt-8 flex flex-wrap items-center justify-center gap-4">
					<Button asChild size="lg">
						<a href="https://app.switchbord.ai/sign-up">
							Get started free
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
					<a
						href="/"
						className="transition-colors hover:text-foreground"
					>
						Home
					</a>
					<a
						href="/solutions"
						className="transition-colors hover:text-foreground"
					>
						Solutions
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

export default ProductPage;
