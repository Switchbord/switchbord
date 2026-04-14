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
	CloudIcon,
	CodeIcon,
	ContainerIcon,
	ExternalLinkIcon,
	GitForkIcon,
	InboxIcon,
	LayersIcon,
	LockIcon,
	MessageSquareIcon,
	RocketIcon,
	ServerIcon,
	StarIcon,
	WebhookIcon,
} from "lucide-react";
import Image from "next/image";

const features = [
	{
		icon: WebhookIcon,
		title: "Webhook-first architecture",
		description:
			"Receive and process WhatsApp webhooks with a durable, type-safe pipeline. No polling, no missed events.",
	},
	{
		icon: MessageSquareIcon,
		title: "Template management & sends",
		description:
			"Register, validate, and send WhatsApp message templates. Full lifecycle management with approval tracking.",
	},
	{
		icon: InboxIcon,
		title: "Operator inbox with realtime",
		description:
			"Live conversation view for your support team. Realtime updates via Supabase subscriptions.",
	},
	{
		icon: LayersIcon,
		title: "Durable outbox queue",
		description:
			"Guaranteed message delivery with a transactional outbox pattern. No messages lost, ever.",
	},
	{
		icon: LockIcon,
		title: "Workspace secrets vault",
		description:
			"Securely store API keys, tokens, and provider credentials per workspace. Encrypted at rest.",
	},
	{
		icon: CloudIcon,
		title: "Self-hosted or cloud",
		description:
			"Run on your own infrastructure with Docker, or use our managed cloud. Your data, your choice.",
	},
];

const techStack = [
	{ name: "Next.js", href: "https://nextjs.org" },
	{ name: "Supabase", href: "https://supabase.com" },
	{ name: "TypeScript", href: "https://www.typescriptlang.org" },
	{ name: "Tailwind CSS", href: "https://tailwindcss.com" },
	{ name: "shadcn/ui", href: "https://ui.shadcn.com" },
	{ name: "Turborepo", href: "https://turbo.build" },
];

const Page = () => (
	<div className="min-h-screen bg-background text-foreground">
		{/* Navigation */}
		<header className="border-b">
			<div className="mx-auto flex max-w-5xl items-center justify-between px-6 py-4">
				<div className="flex items-center">
					<Image
						src="/switchbord_wordmark_white.png"
						alt="Switchbord"
						width={160}
						height={32}
					/>
				</div>
				<nav className="flex items-center gap-4">
					<Button asChild variant="ghost" size="sm">
						<a href="https://docs.switchbord.ai">Docs</a>
					</Button>
					<Button asChild variant="ghost" size="sm">
						<a href="https://github.com/GBVAI/switchbord">GitHub</a>
					</Button>
					<Button asChild size="sm">
						<a href="https://app.switchbord.ai">Sign in</a>
					</Button>
				</nav>
			</div>
		</header>

		{/* Hero */}
		<section className="mx-auto max-w-5xl px-6 pt-24 pb-20">
			<div className="flex flex-col items-center text-center">
				<Badge variant="secondary" className="mb-6">
					Open Source WhatsApp Business Platform
				</Badge>

				<div className="mb-6 flex items-center gap-3">
					<Image
						src="/switchbord_icon_transparent.png"
						alt="Switchbord icon"
						width={48}
						height={48}
					/>
					<Image
						src="/switchbord_wordmark_white.png"
						alt="Switchbord"
						width={160}
						height={32}
					/>
				</div>

				<h1 className="max-w-3xl text-5xl font-bold tracking-tight sm:text-6xl">
					Own your WhatsApp conversations
				</h1>

				<p className="mt-6 max-w-2xl text-lg text-muted-foreground">
					The open-source alternative to respond.io and Charles. Self-host or
					use our cloud. Full control over your messaging infrastructure.
				</p>

				<div className="mt-10 flex flex-wrap items-center justify-center gap-4">
					<Button asChild size="lg">
						<a href="https://app.switchbord.ai">
							Get Started
							<ExternalLinkIcon />
						</a>
					</Button>
					<Button asChild size="lg" variant="outline">
						<a href="https://github.com/GBVAI/switchbord">
							<StarIcon />
							Star on GitHub
						</a>
					</Button>
				</div>

				{/* GitHub stars badge */}
				<div className="mt-8">
					<Image
						src="https://img.shields.io/github/stars/GBVAI/switchbord?style=social"
						alt="GitHub stars"
						height={20}
						width={120}
						unoptimized
					/>
				</div>
			</div>
		</section>

		{/* Features Grid */}
		<section className="border-t bg-muted/30">
			<div className="mx-auto max-w-5xl px-6 py-24">
				<div className="mb-12 text-center">
					<h2 className="text-3xl font-semibold tracking-tight">
						Everything you need for WhatsApp ops
					</h2>
					<p className="mt-3 text-muted-foreground">
						Built for teams that need reliability, control, and transparency.
					</p>
				</div>

				<div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
					{features.map((feature) => (
						<Card key={feature.title} className="border-border/50">
							<CardHeader>
								<feature.icon className="mb-1 size-5 text-muted-foreground" />
								<CardTitle className="text-base">{feature.title}</CardTitle>
							</CardHeader>
							<CardContent>
								<CardDescription>{feature.description}</CardDescription>
							</CardContent>
						</Card>
					))}
				</div>
			</div>
		</section>

		{/* Open Source Section */}
		<section className="border-t">
			<div className="mx-auto max-w-5xl px-6 py-24">
				<div className="mb-12 text-center">
					<Badge variant="outline" className="mb-4">
						<CodeIcon className="size-3" />
						Open Source
					</Badge>
					<h2 className="text-3xl font-semibold tracking-tight">
						Transparent by default
					</h2>
					<p className="mx-auto mt-3 max-w-2xl text-muted-foreground">
						Switchbord is licensed under AGPLv3. Read every line of code, audit
						the security, and deploy on your own terms.
					</p>
				</div>

				<div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
					<Card>
						<CardHeader>
							<CardTitle className="text-sm">AGPLv3 Licensed</CardTitle>
						</CardHeader>
						<CardContent>
							<CardDescription>
								Fully open source. Fork it, modify it, contribute back.
							</CardDescription>
						</CardContent>
					</Card>

					<Card>
						<CardHeader>
							<CardTitle className="text-sm">Self-host with Docker</CardTitle>
						</CardHeader>
						<CardContent>
							<CardDescription>
								One command to run the full stack on your infrastructure.
							</CardDescription>
						</CardContent>
					</Card>

					<Card>
						<CardHeader>
							<CardTitle className="text-sm">Deploy anywhere</CardTitle>
						</CardHeader>
						<CardContent>
							<CardDescription>
								Vercel + Railway + Supabase. Or bring your own cloud provider.
							</CardDescription>
						</CardContent>
					</Card>

					<Card>
						<CardHeader>
							<CardTitle className="text-sm">One-click deploy</CardTitle>
						</CardHeader>
						<CardContent>
							<CardDescription>
								Deploy buttons for Railway and Vercel. Up and running in
								minutes.
							</CardDescription>
						</CardContent>
					</Card>
				</div>

				<div className="mt-10 flex flex-wrap items-center justify-center gap-4">
					<Button asChild variant="outline" size="lg">
						<a href="https://github.com/GBVAI/switchbord">
							<GitForkIcon />
							View on GitHub
						</a>
					</Button>
					<Button asChild variant="outline" size="lg">
						<a href="https://docs.switchbord.ai/self-hosting">
							<ContainerIcon />
							Self-hosting guide
						</a>
					</Button>
					<Button asChild variant="outline" size="lg">
						<a href="https://railway.com/template/switchbord">
							<RocketIcon />
							Deploy to Railway
						</a>
					</Button>
					<Button asChild variant="outline" size="lg">
						<a href="https://vercel.com/new/clone?repository-url=https://github.com/GBVAI/switchbord">
							<ServerIcon />
							Deploy to Vercel
						</a>
					</Button>
				</div>
			</div>
		</section>

		{/* Tech Stack */}
		<section className="border-t bg-muted/30">
			<div className="mx-auto max-w-5xl px-6 py-24">
				<div className="text-center">
					<h2 className="text-3xl font-semibold tracking-tight">
						Built with modern tools
					</h2>
					<p className="mt-3 text-muted-foreground">
						A stack you already know and trust.
					</p>
				</div>

				<div className="mt-10 flex flex-wrap items-center justify-center gap-3">
					{techStack.map((tech) => (
						<Badge
							key={tech.name}
							variant="secondary"
							className="px-4 py-1.5 text-sm"
							asChild
						>
							<a href={tech.href}>{tech.name}</a>
						</Badge>
					))}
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
						href="https://github.com/GBVAI/switchbord"
						className="transition-colors hover:text-foreground"
					>
						GitHub
					</a>
					<a
						href="https://docs.switchbord.ai"
						className="transition-colors hover:text-foreground"
					>
						Docs
					</a>
					<a
						href="https://switchbord.ai/legal/privacy"
						className="transition-colors hover:text-foreground"
					>
						Privacy
					</a>
					<a
						href="https://switchbord.ai/legal/terms"
						className="transition-colors hover:text-foreground"
					>
						Terms
					</a>
				</nav>
			</div>
		</footer>
	</div>
);

export default Page;
