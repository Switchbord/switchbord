import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import { cn } from "@repo/design-system/lib/utils";
import {
	ArrowRightIcon,
	BookOpenIcon,
	ClockIcon,
	CloudIcon,
	CodeIcon,
	ContainerIcon,
	ExternalLinkIcon,
	GitForkIcon,
	InboxIcon,
	LockIcon,
	MessageSquareIcon,
	RocketIcon,
	ServerIcon,
	StarIcon,
	TerminalIcon,
	WebhookIcon,
	ZapIcon,
} from "lucide-react";
import type { Route } from "next";
import { JsonLd } from "@repo/seo/json-ld";
import type { Organization, WithContext } from "@repo/seo/json-ld";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { GitHubStarsBadge } from "@/components/github-stars";
import { LandingNav } from "@/components/landing-nav";
import { SocialProofStrip } from "@/components/social-proof-strip";
import { StickyCta } from "@/components/sticky-cta";

const features = [
	{
		icon: WebhookIcon,
		titleKey: "features.webhook.title",
		descriptionKey: "features.webhook.description",
	},
	{
		icon: MessageSquareIcon,
		titleKey: "features.templates.title",
		descriptionKey: "features.templates.description",
	},
	{
		icon: InboxIcon,
		titleKey: "features.inbox.title",
		descriptionKey: "features.inbox.description",
	},
	{
		icon: ClockIcon,
		titleKey: "features.outbox.title",
		descriptionKey: "features.outbox.description",
	},
	{
		icon: LockIcon,
		titleKey: "features.secrets.title",
		descriptionKey: "features.secrets.description",
	},
	{
		icon: CloudIcon,
		titleKey: "features.sovereignty.title",
		descriptionKey: "features.sovereignty.description",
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

const inboxContacts = [
	{ name: "Laura Bianchi", preview: "Ciao! Vorrei sapere di più…" },
	{ name: "Marco Rossi", preview: "Grazie mille, a presto!" },
	{ name: "Chiara Verdi", preview: "È ancora disponibile?" },
	{ name: "Giulia Neri", preview: "Perfetto, confermato." },
];

const HeroMockup = ({ t }: { t: (key: string) => string }) => (
	<div className="overflow-hidden rounded-xl border border-emerald-500/20 bg-white shadow-[0_24px_80px_-32px_rgba(16,185,129,0.35)]">
		<div className="flex h-8 items-center gap-2 border-b border-border bg-muted/40 px-3">
			<div className="size-2 rounded-full bg-destructive/60" />
			<div className="size-2 rounded-full bg-amber-400/80" />
			<div className="size-2 rounded-full bg-emerald-500/80" />
			<span className="ml-auto font-mono text-[11px] text-muted-foreground">
				app.switchbord.ai/inbox
			</span>
		</div>
		<div className="grid min-h-[360px] grid-cols-[200px_1fr]">
			{/* Inbox list panel */}
			<div className="space-y-1 border-r border-border bg-muted/20 p-2">
				{inboxContacts.map((contact, i) => (
					<div
						key={contact.name}
						className={cn(
							"flex items-center gap-2 rounded-md px-2 py-2 text-xs",
							i === 0 && "bg-background shadow-sm",
						)}
					>
						<div className="flex size-6 items-center justify-center rounded-full bg-emerald-200 text-[10px] font-medium text-emerald-900">
							{contact.name
								.split(" ")
								.map((n) => n[0])
								.join("")
								.slice(0, 2)}
						</div>
						<div className="min-w-0 flex-1">
							<div
								className={cn(
									"truncate",
									i === 0 ? "font-medium" : "text-muted-foreground",
								)}
							>
								{contact.name}
							</div>
							<div className="truncate text-[10px] text-muted-foreground">
								{contact.preview}
							</div>
						</div>
						{i === 0 && (
							<div className="size-1.5 rounded-full bg-emerald-500" />
						)}
					</div>
				))}
			</div>
			{/* Conversation panel */}
			<div className="flex flex-col">
				<div className="border-b border-border px-4 py-2 text-xs font-medium">
					Laura Bianchi
				</div>
				<div className="flex-1 space-y-2 p-4">
					<div className="max-w-[70%] rounded-2xl bg-muted/60 px-3 py-2 text-xs text-foreground/90">
						Ciao! Vorrei sapere il prezzo del tour.
					</div>
					<div className="ml-auto max-w-[70%] rounded-2xl border border-emerald-100 bg-emerald-50 px-3 py-2 text-xs">
						Ciao Laura! Il prezzo è €299 per persona. Vuoi prenotare?
					</div>
					<div className="max-w-[70%] rounded-2xl bg-muted/60 px-3 py-2 text-xs text-foreground/90">
						Sì, grazie! 🌟
					</div>
				</div>
				<div className="flex items-center gap-2 border-t border-border p-3">
					<div className="flex-1 rounded-md border border-border bg-background px-3 py-1.5 text-xs text-muted-foreground">
						{t("mockup.typeMessage")}
					</div>
					<div className="flex size-7 items-center justify-center rounded-md bg-emerald-600 text-white">
						→
					</div>
				</div>
			</div>
		</div>
	</div>
);

const PreviewCard = ({
	label,
	title,
	children,
}: {
	label: string;
	title: string;
	children: React.ReactNode;
}) => (
	<div className="overflow-hidden rounded-xl border border-border bg-card shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:border-emerald-500/40 hover:shadow-md">
		<div className="flex items-center justify-between border-b border-border bg-muted/30 px-4 py-2">
			<span className="text-xs font-medium">{title}</span>
			<span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
				{label}
			</span>
		</div>
		<div className="flex h-[240px] flex-col gap-2 p-4">{children}</div>
	</div>
);

const organizationJsonLd: WithContext<Organization> = {
	"@context": "https://schema.org",
	"@type": "Organization",
	name: "Switchbord",
	url: "https://switchbord.ai",
	logo: "https://switchbord.ai/switchbord_icon_transparent.png",
	description:
		"Open-source WhatsApp operations platform. Manage broadcasts, templates, and customer conversations.",
	sameAs: [
		"https://github.com/GBVAI/switchbord",
		"https://twitter.com/switchbord_ai",
	],
};

const Page = async () => {
	const t = await getTranslations("home");
	const footer = await getTranslations("footer");

	return (
		<div className="min-h-screen bg-background text-foreground">
			<JsonLd code={organizationJsonLd} />
			<LandingNav />

			{/* Hero */}
			<section
				id="hero"
				className="relative overflow-hidden border-b border-border"
			>
				<div className="pointer-events-none absolute inset-0 bg-mesh-emerald" />
				<div className="relative mx-auto max-w-6xl px-6 pt-20 pb-24">
					<div className="grid items-center gap-12 lg:grid-cols-12">
						<div className="lg:col-span-5">
							<Badge
								variant="secondary"
								className="mb-5 border border-emerald-500/20 bg-emerald-50 text-emerald-700"
							>
								{t("hero.badge")}
							</Badge>

							<h1 className="text-4xl font-bold tracking-tight sm:text-5xl lg:text-6xl">
								{t("hero.title")}{" "}
								<span className="text-emerald-600">
									{t("hero.titleHighlight")}
								</span>
							</h1>

							<p className="mt-5 max-w-xl text-lg text-muted-foreground">
								{t("hero.description")}
							</p>

							<div className="mt-8 flex flex-wrap items-center gap-3">
								<Button asChild size="lg">
									<a href="https://app.switchbord.ai/sign-up">
										{t("hero.primaryCta")}
										<ExternalLinkIcon />
									</a>
								</Button>
								<Button asChild size="lg" variant="outline">
									<a href="https://github.com/GBVAI/switchbord">
										<StarIcon />
										{t("hero.secondaryCta")}
									</a>
								</Button>
							</div>

							{/* Live GitHub stars badge */}
							<div className="mt-4">
								<GitHubStarsBadge variant="hero" />
							</div>

							<div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-muted-foreground">
								<span className="flex items-center gap-1.5">
									<span className="size-1.5 rounded-full bg-emerald-500" />
									{t("hero.bullets.license")}
								</span>
								<span className="flex items-center gap-1.5">
									<span className="size-1.5 rounded-full bg-emerald-500" />
									{t("hero.bullets.selfHost")}
								</span>
								<span className="flex items-center gap-1.5">
									<span className="size-1.5 rounded-full bg-emerald-500" />
									{t("hero.bullets.italianCloud")}
								</span>
							</div>
						</div>

						<div className="lg:col-span-7">
							<HeroMockup t={t} />
						</div>
					</div>
				</div>
			</section>

			{/* Social proof strip — open-source badge, live GitHub stars, tech logos */}
			<SocialProofStrip />

			{/* Features Grid */}
			<section className="border-b border-border">
				<div className="mx-auto max-w-6xl px-6 py-24">
					<div className="mb-12 text-center">
						<h2 className="text-3xl font-semibold tracking-tight">
							{t("featuresSection.title")}
						</h2>
						<p className="mt-3 text-muted-foreground">
							{t("featuresSection.description")}
						</p>
					</div>

					<div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
						{features.map((feature) => (
							<div
								key={feature.titleKey}
								className="group rounded-lg border border-border bg-card/80 p-5 transition-all duration-200 hover:-translate-y-0.5 hover:border-emerald-500/40 hover:shadow-md"
							>
								<div className="flex size-10 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700 transition-transform group-hover:scale-105">
									<feature.icon className="size-5" />
								</div>
								<h3 className="mt-4 text-base font-semibold">
									{t(feature.titleKey)}
								</h3>
								<p className="mt-2 text-sm text-muted-foreground">
									{t(feature.descriptionKey)}
								</p>
							</div>
						))}
					</div>
				</div>
			</section>

			{/* {t("preview.title")} */}
			<section className="border-b border-border bg-muted/20">
				<div className="mx-auto max-w-6xl px-6 py-24">
					<div className="mb-12 text-center">
						<h2 className="text-3xl font-semibold tracking-tight">
							{t("preview.title")}
						</h2>
						<p className="mt-3 text-muted-foreground">
							{t("preview.description")}
						</p>
					</div>

					<div className="grid gap-6 md:grid-cols-3">
						<PreviewCard
							label={t("preview.cards.inbox.label")}
							title={t("preview.cards.inbox.title")}
						>
							{inboxContacts.slice(0, 3).map((c, i) => (
								<div
									key={c.name}
									className={cn(
										"flex items-center gap-2 rounded-md px-2 py-2 text-xs",
										i === 0 && "bg-background shadow-sm",
									)}
								>
									<div className="flex size-6 items-center justify-center rounded-full bg-emerald-200 text-[10px] font-medium text-emerald-900">
										{c.name
											.split(" ")
											.map((n) => n[0])
											.join("")
											.slice(0, 2)}
									</div>
									<div className="min-w-0 flex-1">
										<div
											className={cn(
												"truncate",
												i === 0 ? "font-medium" : "text-muted-foreground",
											)}
										>
											{c.name}
										</div>
										<div className="truncate text-[10px] text-muted-foreground">
											{c.preview}
										</div>
									</div>
								</div>
							))}
						</PreviewCard>

						<PreviewCard
							label={t("preview.cards.broadcasts.label")}
							title={t("preview.cards.broadcasts.title")}
						>
							<div className="space-y-2">
								<div className="rounded-md border border-border bg-background px-3 py-2 text-xs">
									<div className="flex items-center justify-between">
										<span className="font-medium">
											{t("preview.cards.broadcasts.springPromo")}
										</span>
										<span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] text-emerald-700">
											{t("preview.cards.broadcasts.sent")}
										</span>
									</div>
									<div className="mt-1 text-[10px] text-muted-foreground">
										{t("preview.cards.broadcasts.springStats")}
									</div>
								</div>
								<div className="rounded-md border border-border bg-background px-3 py-2 text-xs">
									<div className="flex items-center justify-between">
										<span className="font-medium">
											{t("preview.cards.broadcasts.blackFriday")}
										</span>
										<span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] text-amber-700">
											{t("preview.cards.broadcasts.scheduled")}
										</span>
									</div>
									<div className="mt-1 text-[10px] text-muted-foreground">
										{t("preview.cards.broadcasts.blackFridayStats")}
									</div>
								</div>
								<div className="rounded-md border border-border bg-background px-3 py-2 text-xs">
									<div className="flex items-center justify-between">
										<span className="font-medium">
											{t("preview.cards.broadcasts.abandonedCart")}
										</span>
										<span className="rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">
											{t("preview.cards.broadcasts.draft")}
										</span>
									</div>
									<div className="mt-1 text-[10px] text-muted-foreground">
										{t("preview.cards.broadcasts.abandonedCartStats")}
									</div>
								</div>
							</div>
						</PreviewCard>

						<PreviewCard
							label={t("preview.cards.settings.label")}
							title={t("preview.cards.settings.title")}
						>
							<div className="space-y-2 text-xs">
								<div className="rounded-md border border-border bg-background px-3 py-2">
									<div className="font-medium">
										{t("preview.cards.settings.webhookUrl")}
									</div>
									<div className="mt-1 truncate font-mono text-[10px] text-muted-foreground">
										https://api.switchbord.ai/wh/…
									</div>
								</div>
								<div className="rounded-md border border-border bg-background px-3 py-2">
									<div className="flex items-center justify-between">
										<span className="font-medium">
											{t("preview.cards.settings.whatsappCloudApi")}
										</span>
										<span className="size-1.5 rounded-full bg-emerald-500" />
									</div>
									<div className="mt-1 text-[10px] text-muted-foreground">
										{t("preview.cards.settings.connected")}
									</div>
								</div>
								<div className="rounded-md border border-border bg-background px-3 py-2">
									<div className="flex items-center justify-between">
										<span className="font-medium">
											{t("preview.cards.settings.secretsVault")}
										</span>
										<span className="text-[10px] text-muted-foreground">
											{t("preview.cards.settings.keys")}
										</span>
									</div>
									<div className="mt-1 text-[10px] text-muted-foreground">
										{t("preview.cards.settings.encrypted")}
									</div>
								</div>
							</div>
						</PreviewCard>
					</div>
				</div>
			</section>

			{/* Docs entry strip */}
			<section className="border-b border-border bg-muted/20">
				<div className="mx-auto max-w-6xl px-6 py-20">
					<div className="mb-10 text-center">
						<h2 className="text-3xl font-semibold tracking-tight">
							{t("docs.title")}
						</h2>
						<p className="mt-3 text-muted-foreground">
							{t("docs.description")}
						</p>
					</div>

					<div className="grid gap-6 sm:grid-cols-3">
						<a
							href="https://docs.switchbord.ai/quickstart"
							className="group flex flex-col rounded-xl border border-border bg-card/80 p-6 transition-all duration-200 hover:-translate-y-0.5 hover:border-emerald-500/40 hover:shadow-md"
						>
							<div className="flex size-10 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700 transition-transform group-hover:scale-105">
								<ZapIcon className="size-5" />
							</div>
							<h3 className="mt-4 text-base font-semibold">
								{t("docs.quickstart.title")}
							</h3>
							<p className="mt-2 flex-1 text-sm text-muted-foreground">
								{t("docs.quickstart.description")}
							</p>
							<span className="mt-4 flex items-center gap-1 text-sm font-medium text-emerald-700 transition-gap group-hover:gap-2">
								{t("docs.quickstart.link")}{" "}
								<ArrowRightIcon className="size-3.5" />
							</span>
						</a>

						<a
							href="https://docs.switchbord.ai/api-reference/introduction"
							className="group flex flex-col rounded-xl border border-border bg-card/80 p-6 transition-all duration-200 hover:-translate-y-0.5 hover:border-emerald-500/40 hover:shadow-md"
						>
							<div className="flex size-10 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700 transition-transform group-hover:scale-105">
								<TerminalIcon className="size-5" />
							</div>
							<h3 className="mt-4 text-base font-semibold">
								{t("docs.api.title")}
							</h3>
							<p className="mt-2 flex-1 text-sm text-muted-foreground">
								{t("docs.api.description")}
							</p>
							<span className="mt-4 flex items-center gap-1 text-sm font-medium text-emerald-700 transition-gap group-hover:gap-2">
								{t("docs.api.link")} <ArrowRightIcon className="size-3.5" />
							</span>
						</a>

						<a
							href="https://docs.switchbord.ai/development"
							className="group flex flex-col rounded-xl border border-border bg-card/80 p-6 transition-all duration-200 hover:-translate-y-0.5 hover:border-emerald-500/40 hover:shadow-md"
						>
							<div className="flex size-10 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700 transition-transform group-hover:scale-105">
								<BookOpenIcon className="size-5" />
							</div>
							<h3 className="mt-4 text-base font-semibold">
								{t("docs.selfHosting.title")}
							</h3>
							<p className="mt-2 flex-1 text-sm text-muted-foreground">
								{t("docs.selfHosting.description")}
							</p>
							<span className="mt-4 flex items-center gap-1 text-sm font-medium text-emerald-700 transition-gap group-hover:gap-2">
								{t("docs.selfHosting.link")}{" "}
								<ArrowRightIcon className="size-3.5" />
							</span>
						</a>
					</div>
				</div>
			</section>

			{/* {t("openSource.badge")} Section */}
			<section className="border-b border-border">
				<div className="mx-auto max-w-6xl px-6 py-24">
					<div className="mb-12 text-center">
						<Badge variant="outline" className="mb-4">
							<CodeIcon className="size-3" />
							{t("openSource.badge")}
						</Badge>
						<h2 className="text-3xl font-semibold tracking-tight">
							{t("openSource.title")}
						</h2>
						<p className="mx-auto mt-3 max-w-2xl text-muted-foreground">
							{t("openSource.description")}
						</p>
					</div>

					<div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
						{["license", "docker", "deployAnywhere", "oneClick"].map((item) => (
							<div
								key={item}
								className="rounded-lg border border-border bg-card/80 p-5 transition-all duration-200 hover:-translate-y-0.5 hover:border-emerald-500/40 hover:shadow-md"
							>
								<h3 className="text-sm font-semibold">
									{t(`openSource.cards.${item}.title`)}
								</h3>
								<p className="mt-2 text-sm text-muted-foreground">
									{t(`openSource.cards.${item}.description`)}
								</p>
							</div>
						))}
					</div>

					<div className="mt-10 flex flex-wrap items-center justify-center gap-4">
						<Button asChild variant="outline" size="lg">
							<a href="https://github.com/GBVAI/switchbord">
								<GitForkIcon />
								{t("openSource.buttons.github")}
							</a>
						</Button>
						<Button asChild variant="outline" size="lg">
							<a href="https://docs.switchbord.ai/quickstart">
								<ContainerIcon />
								{t("openSource.buttons.selfHosting")}
							</a>
						</Button>
						<Button asChild variant="outline" size="lg">
							<a href="https://railway.com/template/switchbord">
								<RocketIcon />
								{t("openSource.buttons.railway")}
							</a>
						</Button>
						<Button asChild variant="outline" size="lg">
							<a href="https://vercel.com/new/clone?repository-url=https://github.com/GBVAI/switchbord">
								<ServerIcon />
								{t("openSource.buttons.vercel")}
							</a>
						</Button>
					</div>
				</div>
			</section>

			{/* Tech Stack */}
			<section className="border-b border-border bg-muted/30">
				<div className="mx-auto max-w-6xl px-6 py-24">
					<div className="text-center">
						<h2 className="text-3xl font-semibold tracking-tight">
							{t("tech.title")}
						</h2>
						<p className="mt-3 text-muted-foreground">
							{t("tech.description")}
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
			<footer className="border-t border-border bg-card/30">
				<div className="mx-auto max-w-6xl px-6 py-14">
					<div className="grid gap-10 md:grid-cols-[1.4fr_repeat(4,1fr)]">
						{/* Col 1 — Wordmark + tagline + social */}
						<div>
							<div className="flex items-center gap-2">
								<span className="text-base font-semibold tracking-tight">
									switchbord
								</span>
							</div>
							<p className="mt-3 max-w-xs text-sm text-muted-foreground">
								{footer("tagline")}
							</p>
							<div className="mt-5 flex items-center gap-3">
								<a
									href="https://github.com/GBVAI/switchbord"
									aria-label="GitHub"
									className="text-muted-foreground transition-colors hover:text-foreground"
								>
									<svg
										role="img"
										aria-label="GitHub"
										viewBox="0 0 24 24"
										className="size-5"
										fill="currentColor"
									>
										<path d="M12 .5C5.73.5.5 5.73.5 12c0 5.08 3.29 9.39 7.86 10.92.58.1.79-.25.79-.56v-2c-3.2.7-3.87-1.38-3.87-1.38-.52-1.33-1.28-1.68-1.28-1.68-1.05-.72.08-.71.08-.71 1.16.08 1.77 1.2 1.77 1.2 1.03 1.77 2.7 1.26 3.36.97.1-.75.4-1.26.73-1.55-2.55-.29-5.23-1.28-5.23-5.7 0-1.26.45-2.29 1.2-3.1-.12-.3-.52-1.49.12-3.11 0 0 .97-.31 3.2 1.18a11.05 11.05 0 0 1 5.82 0c2.22-1.49 3.2-1.18 3.2-1.18.64 1.62.24 2.81.12 3.11.75.81 1.2 1.84 1.2 3.1 0 4.43-2.69 5.41-5.25 5.69.41.36.78 1.06.78 2.14v3.18c0 .31.21.67.8.55A11.5 11.5 0 0 0 23.5 12C23.5 5.73 18.27.5 12 .5z" />
									</svg>
								</a>
								<a
									href="https://twitter.com/switchbordai"
									aria-label="Twitter"
									className="text-muted-foreground transition-colors hover:text-foreground"
								>
									<svg
										role="img"
										aria-label="Twitter"
										viewBox="0 0 24 24"
										className="size-5"
										fill="currentColor"
									>
										<path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
									</svg>
								</a>
							</div>
							{/* Live stars badge */}
							<div className="mt-3">
								<GitHubStarsBadge variant="footer" />
							</div>
						</div>

						{/* Col 2 — Product */}
						<div>
							<h4 className="mb-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
								{footer("columns.product.title")}
							</h4>
							<ul className="space-y-2 text-sm">
								<li>
									<a
										href="https://app.switchbord.ai/inbox"
										className="text-muted-foreground transition-colors hover:text-foreground"
									>
										{footer("columns.product.inbox")}
									</a>
								</li>
								<li>
									<a
										href="https://app.switchbord.ai/templates"
										className="text-muted-foreground transition-colors hover:text-foreground"
									>
										{footer("columns.product.templates")}
									</a>
								</li>
								<li>
									<a
										href="https://app.switchbord.ai/campaigns"
										className="text-muted-foreground transition-colors hover:text-foreground"
									>
										{footer("columns.product.broadcasts")}
									</a>
								</li>
								<li>
									<a
										href="https://app.switchbord.ai/campaigns"
										className="text-muted-foreground transition-colors hover:text-foreground"
									>
										{footer("columns.product.campaigns")}
									</a>
								</li>
								<li>
									<a
										href="https://app.switchbord.ai/journeys"
										className="text-muted-foreground transition-colors hover:text-foreground"
									>
										{footer("columns.product.journeyEditor")}
									</a>
								</li>
								<li>
									<Link
										href={"/pricing" as Route}
										className="text-muted-foreground transition-colors hover:text-foreground"
									>
										{footer("columns.product.pricing")}
									</Link>
								</li>
							</ul>
						</div>

						{/* Col 3 — Developers */}
						<div>
							<h4 className="mb-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
								{footer("columns.developers.title")}
							</h4>
							<ul className="space-y-2 text-sm">
								<li>
									<a
										href="https://docs.switchbord.ai"
										className="text-muted-foreground transition-colors hover:text-foreground"
									>
										{footer("columns.developers.docs")}
									</a>
								</li>
								<li>
									<a
										href="https://docs.switchbord.ai/api-reference/introduction"
										className="text-muted-foreground transition-colors hover:text-foreground"
									>
										{footer("columns.developers.apiReference")}
									</a>
								</li>
								<li>
									<a
										href="https://docs.switchbord.ai/development"
										className="text-muted-foreground transition-colors hover:text-foreground"
									>
										{footer("columns.developers.selfHosting")}
									</a>
								</li>
								<li>
									<a
										href="https://github.com/GBVAI/switchbord"
										className="text-muted-foreground transition-colors hover:text-foreground"
									>
										GitHub
									</a>
								</li>
							</ul>
						</div>
						{/* Col 4 — Company */}
						<div>
							<h4 className="mb-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
								{footer("columns.company.title")}
							</h4>
							<ul className="space-y-2 text-sm">
								<li>
									<Link
										href="https://github.com/GBVAI/switchbord"
										className="text-muted-foreground transition-colors hover:text-foreground"
									>
										{footer("columns.company.about")}
									</Link>
								</li>
								<li>
									<Link
										href={"/customers" as Route}
										className="text-muted-foreground transition-colors hover:text-foreground"
									>
										{footer("columns.company.customers")}
									</Link>
								</li>
								<li>
									<Link
										href={"/changelog" as Route}
										className="text-muted-foreground transition-colors hover:text-foreground"
									>
										{footer("columns.company.changelog")}
									</Link>
								</li>
								<li>
									<Link
										href={"/security" as Route}
										className="text-muted-foreground transition-colors hover:text-foreground"
									>
										{footer("columns.company.security")}
									</Link>
								</li>
								<li>
									<a
										href="https://github.com/GBVAI/switchbord"
										className="text-muted-foreground transition-colors hover:text-foreground"
									>
										{footer("columns.company.openSource")}
									</a>
								</li>
							</ul>
						</div>

						{/* Col 5 — Compare */}
						<div>
							<h4 className="mb-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
								{footer("columns.compare.title")}
							</h4>
							<ul className="space-y-2 text-sm">
								<li>
									<Link
										href={"/compare/respond-io" as Route}
										className="text-muted-foreground transition-colors hover:text-foreground"
									>
										{footer("columns.compare.respondIo")}
									</Link>
								</li>
								<li>
									<Link
										href={"/compare/charles" as Route}
										className="text-muted-foreground transition-colors hover:text-foreground"
									>
										{footer("columns.compare.charles")}
									</Link>
								</li>
								{/* vs Sinch and vs Superchat comparison pages planned — see BORD-185 follow-ups */}
							</ul>
						</div>
					</div>

					<div className="mt-10 flex flex-col items-start justify-between gap-3 border-t border-border pt-6 text-xs text-muted-foreground sm:flex-row sm:items-center">
						<span>
							© {new Date().getFullYear()} Switchbord · {footer("license")}
						</span>
						<span>{footer("madeIn")}</span>
					</div>
				</div>
			</footer>

			<StickyCta />
		</div>
	);
};

export default Page;
