import { Button } from "@repo/design-system/components/ui/button";
import { cn } from "@repo/design-system/lib/utils";
import type { Organization, WithContext } from "@repo/seo/json-ld";
import { JsonLd } from "@repo/seo/json-ld";
import {
	ArrowRightIcon,
	BookOpenIcon,
	ClockIcon,
	CloudIcon,
	ContainerIcon,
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
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { FooterMotd } from "@/components/footer-motd";
import { GitHubStarsBadge } from "@/components/github-stars";
import { LandingNav } from "@/components/landing-nav";
import { MockupLiveThread } from "@/components/mockup-live-thread";
import { SignalField } from "@/components/signal-field";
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

/* Editorial eyebrow label. */
const Eyebrow = ({
	children,
	dark = false,
}: {
	children: React.ReactNode;
	dark?: boolean;
}) => (
	<p className={cn("eyebrow", dark && "text-emerald-200/60")}>{children}</p>
);

const HeroMockup = ({ t }: { t: (key: string) => string }) => (
	<div className="overflow-hidden rounded-xl border border-emerald-500/20 bg-white shadow-[0_24px_80px_-32px_rgba(16,185,129,0.35)]">
		<div className="flex h-8 items-center gap-2 border-b border-border bg-muted/40 px-3">
			<div className="size-2 rounded-full bg-destructive/60" />
			<div className="size-2 rounded-full bg-amber-400/80" />
			<div className="size-2 rounded-full bg-emerald-500/80" />
			<span className="ml-auto font-terminal text-[13px] text-muted-foreground">
				app.switchbord.ai/inbox
			</span>
		</div>
		<div className="grid min-h-[380px] grid-cols-[200px_1fr]">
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
			{/* Conversation panel — plays the live loop */}
			<div className="flex flex-col">
				<div className="flex items-center justify-between border-b border-border px-4 py-2 text-xs font-medium">
					<span>Laura Bianchi</span>
					<span className="font-terminal text-[12px] text-muted-foreground">
						{t("mockup.live")}
					</span>
				</div>
				<div className="flex-1 space-y-2 p-4">
					<MockupLiveThread deliveredLabel={t("mockup.delivered")} />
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
			<span className="font-terminal text-[12px] uppercase tracking-wider text-muted-foreground">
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

			{/* ───────────────────────── Hero — the Signal Field itself ───────────────────────── */}
			<section id="hero" className="signal-ink relative overflow-hidden">
				{/* the artwork is the first thing you see */}
				<SignalField intensity={0.82} />
				<noscript>
					<div className="absolute inset-0 opacity-60">
						<SignalField staticFrame intensity={0.82} />
					</div>
				</noscript>
				<div className="scanline" aria-hidden="true" />

				{/* legibility: deepen the field behind the headline */}
				<div
					aria-hidden="true"
					className="pointer-events-none absolute inset-0"
					style={{
						background:
							"radial-gradient(58% 46% at 50% 40%, rgba(6,14,11,0.78) 0%, rgba(6,14,11,0.38) 48%, transparent 78%)",
					}}
				/>

				<div className="relative mx-auto max-w-6xl px-6 pb-32 pt-32 text-center sm:pt-40">
					<p className="eyebrow text-emerald-300/80">{t("hero.eyebrow")}</p>

					<h1 className="font-display mx-auto mt-6 max-w-3xl text-5xl leading-[1.03] text-emerald-50 sm:text-6xl lg:text-7xl">
						{t("hero.title")}{" "}
						<span className="italic text-emerald-300">
							{t("hero.titleHighlight")}
						</span>
					</h1>

					<p className="mx-auto mt-7 max-w-xl text-lg leading-relaxed text-emerald-100/70">
						{t("hero.description")}
					</p>

					<div className="mt-10 flex flex-wrap items-center justify-center gap-3">
						<Button
							asChild
							size="lg"
							className="bg-emerald-500 text-[#06110c] hover:bg-emerald-400"
						>
							<a href="https://app.switchbord.ai/sign-up">
								{t("hero.primaryCta")}
							</a>
						</Button>
						<Button
							asChild
							size="lg"
							variant="outline"
							className="border-emerald-500/40 bg-transparent text-emerald-200 hover:bg-emerald-500/10 hover:text-emerald-100"
						>
							<a href="https://github.com/GBVAI/switchbord">
								{/* GitHub mark */}
								<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
									<path d="M12 .5C5.73.5.5 5.73.5 12c0 5.08 3.29 9.39 7.86 10.92.58.1.79-.25.79-.56v-2c-3.2.7-3.87-1.38-3.87-1.38-.52-1.33-1.28-1.68-1.28-1.68-1.05-.72.08-.71.08-.71 1.16.08 1.77 1.2 1.77 1.2 1.03 1.77 2.7 1.26 3.36.97.1-.75.4-1.26.73-1.55-2.55-.29-5.23-1.28-5.23-5.7 0-1.26.45-2.29 1.2-3.1-.12-.3-.52-1.49.12-3.11 0 0 .97-.31 3.2 1.18a11.05 11.05 0 0 1 5.82 0c2.22-1.49 3.2-1.18 3.2-1.18.64 1.62.24 2.81.12 3.11.75.81 1.2 1.84 1.2 3.1 0 4.43-2.69 5.41-5.25 5.69.41.36.78 1.06.78 2.14v3.18c0 .31.21.67.8.55A11.5 11.5 0 0 0 23.5 12C23.5 5.73 18.27.5 12 .5z" />
								</svg>
								<StarIcon className="fill-amber-400 text-amber-400" />
								{t("hero.secondaryCta")}
							</a>
						</Button>
					</div>

					{/* terminal micro-bullets */}
					<div className="font-terminal mt-10 flex flex-wrap items-center justify-center gap-x-7 gap-y-2 text-[15px] text-emerald-300/60">
						<span>{t("hero.bullets.license")}</span>
						<span>{t("hero.bullets.selfHost")}</span>
						<span className="tick" aria-hidden="true">
							{t("hero.bullets.delivered")}
						</span>
					</div>
				</div>
			</section>

			{/* ───────────────────── Hero artifact — the living inbox, on paper ───────────────────── */}
			<section className="border-b border-border">
				<div className="mx-auto max-w-5xl px-6 py-24">
					<Eyebrow>{t("mockup.eyebrow")}</Eyebrow>
					<div className="mt-8">
						<HeroMockup t={t} />
					</div>
				</div>
			</section>

			<SocialProofStrip />

			{/* ───────────────────── Features (numbered) ───────────────────── */}
			<section className="border-b border-border">
				<div className="mx-auto max-w-5xl px-6 py-24">
					<Eyebrow>{t("featuresSection.eyebrow")}</Eyebrow>
					<h2 className="font-display mt-4 max-w-2xl text-4xl leading-tight sm:text-5xl">
						{t("featuresSection.title")}
					</h2>
					<p className="mt-4 max-w-xl text-muted-foreground">
						{t("featuresSection.description")}
					</p>

					<div className="mt-14">
						{features.map((feature, i) => (
							<div
								key={feature.titleKey}
								className="group grid grid-cols-[auto_1fr_auto] items-baseline gap-5 border-t border-border py-5 transition-colors last:border-b hover:bg-muted/30"
							>
								<span className="font-terminal w-9 text-[15px] text-muted-foreground/70">
									{String(i + 1).padStart(2, "0")}
								</span>
								<div>
									<h3 className="flex items-center gap-3 text-lg font-semibold tracking-tight">
										<feature.icon className="size-4 text-emerald-700" />
										{t(feature.titleKey)}
									</h3>
									<p className="mt-1.5 max-w-lg text-sm text-muted-foreground">
										{t(feature.descriptionKey)}
									</p>
								</div>
								<span
									className="tick text-lg opacity-0 transition-opacity duration-300 group-hover:opacity-100"
									aria-hidden="true"
								>
									✓✓
								</span>
							</div>
						))}
					</div>
				</div>
			</section>

			{/* ───────────────────── Product previews ───────────────────── */}
			<section className="border-b border-border bg-muted/20">
				<div className="mx-auto max-w-6xl px-6 py-24">
					<Eyebrow>{t("preview.eyebrow")}</Eyebrow>
					<h2 className="font-display mt-4 text-4xl leading-tight sm:text-5xl">
						{t("preview.title")}
					</h2>
					<p className="mt-4 max-w-xl text-muted-foreground">
						{t("preview.description")}
					</p>

					<div className="mt-14 grid gap-6 md:grid-cols-3">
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
									<div className="font-terminal mt-1 truncate text-[13px] text-muted-foreground">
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

			{/* ───────────────────── Docs entry ───────────────────── */}
			<section className="border-b border-border">
				<div className="mx-auto max-w-6xl px-6 py-24">
					<Eyebrow>{t("docs.eyebrow")}</Eyebrow>
					<h2 className="font-display mt-4 text-4xl leading-tight sm:text-5xl">
						{t("docs.title")}
					</h2>
					<p className="mt-4 max-w-xl text-muted-foreground">
						{t("docs.description")}
					</p>

					<div className="mt-14 grid gap-6 sm:grid-cols-3">
						{[
							{
								href: "https://docs.switchbord.ai/quickstart",
								icon: ZapIcon,
								title: t("docs.quickstart.title"),
								desc: t("docs.quickstart.description"),
								link: t("docs.quickstart.link"),
							},
							{
								href: "https://docs.switchbord.ai/api-reference/introduction",
								icon: TerminalIcon,
								title: t("docs.api.title"),
								desc: t("docs.api.description"),
								link: t("docs.api.link"),
							},
							{
								href: "https://docs.switchbord.ai/development",
								icon: BookOpenIcon,
								title: t("docs.selfHosting.title"),
								desc: t("docs.selfHosting.description"),
								link: t("docs.selfHosting.link"),
							},
						].map((d) => (
							<a
								key={d.title}
								href={d.href}
								className="group flex flex-col border-t border-border pt-6 transition-colors hover:border-emerald-500/50"
							>
								<d.icon className="size-5 text-emerald-700 transition-transform group-hover:-translate-y-0.5" />
								<h3 className="mt-4 text-base font-semibold">{d.title}</h3>
								<p className="mt-2 flex-1 text-sm text-muted-foreground">
									{d.desc}
								</p>
								<span className="mt-4 flex items-center gap-1 text-sm font-medium text-emerald-700 transition-gap group-hover:gap-2">
									{d.link} <ArrowRightIcon className="size-3.5" />
								</span>
							</a>
						))}
					</div>
				</div>
			</section>

			{/* ─────────────── SIGNAL SLAB — open source, in the dark ─────────────── */}
			<section className="signal-ink relative overflow-hidden">
				{/* ASCII field (client, idle-mounted) */}
				<SignalField />
				{/* no-JS / reduced-motion static frame */}
				<noscript>
					<div className="absolute inset-0 opacity-60">
						<SignalField staticFrame />
					</div>
				</noscript>
				<div className="scanline" aria-hidden="true" />

				<div className="relative mx-auto max-w-5xl px-6 py-32">
					{/* legibility scrim behind the copy block */}
					<div
						aria-hidden="true"
						className="pointer-events-none absolute left-1/2 top-0 h-[120%] w-[130%] -translate-x-1/2 -translate-y-[8%]"
						style={{
							background:
								"radial-gradient(60% 55% at 50% 42%, rgba(6,14,11,0.72) 0%, rgba(6,14,11,0.35) 45%, transparent 75%)",
						}}
					/>
					<p className="eyebrow relative text-emerald-300/80">
						{t("openSource.eyebrow")}
					</p>
					<h2 className="font-display relative mt-5 max-w-2xl text-5xl leading-[1.05] text-emerald-50 sm:text-6xl">
						{t("openSource.title")}
					</h2>
					<p className="relative mt-6 max-w-xl text-lg leading-relaxed text-emerald-100/75">
						{t("openSource.description")}
					</p>

					<div className="relative mt-14 grid gap-px overflow-hidden rounded-lg border border-emerald-500/25 bg-emerald-500/10 sm:grid-cols-2 lg:grid-cols-4">
						{["license", "docker", "deployAnywhere", "oneClick"].map((item) => (
							<div
								key={item}
								className="bg-[#0a0f0d]/80 p-5 backdrop-blur-sm transition-colors hover:bg-[#0d1512]/80"
							>
								<h3 className="font-terminal text-[15px] uppercase tracking-wider text-emerald-300">
									{t(`openSource.cards.${item}.title`)}
								</h3>
								<p className="mt-2 text-sm leading-relaxed text-emerald-100/60">
									{t(`openSource.cards.${item}.description`)}
								</p>
							</div>
						))}
					</div>

					<div className="relative mt-12 flex flex-wrap items-center gap-3">
						<Button
							asChild
							size="lg"
							className="bg-emerald-500 text-[#06110c] hover:bg-emerald-400"
						>
							<a href="https://github.com/GBVAI/switchbord">
								<GitForkIcon />
								{t("openSource.buttons.github")}
							</a>
						</Button>
						{[
							{
								href: "https://docs.switchbord.ai/quickstart",
								icon: ContainerIcon,
								label: t("openSource.buttons.selfHosting"),
							},
							{
								href: "https://railway.com/template/switchbord",
								icon: RocketIcon,
								label: t("openSource.buttons.railway"),
							},
							{
								href: "https://vercel.com/new/clone?repository-url=https://github.com/GBVAI/switchbord",
								icon: ServerIcon,
								label: t("openSource.buttons.vercel"),
							},
						].map((b) => (
							<Button
								key={b.label}
								asChild
								variant="outline"
								size="lg"
								className="border-emerald-500/30 bg-transparent text-emerald-200 hover:bg-emerald-500/10 hover:text-emerald-100"
							>
								<a href={b.href}>
									<b.icon />
									{b.label}
								</a>
							</Button>
						))}
					</div>

					<p className="font-terminal relative mt-10 text-[14px] text-emerald-300/70">
						{t("openSource.terminal")}
					</p>
				</div>
			</section>

			{/* ───────────────────── Tech stack ───────────────────── */}
			<section className="border-b border-border">
				<div className="mx-auto max-w-5xl px-6 py-20">
					<Eyebrow>{t("tech.eyebrow")}</Eyebrow>
					<div className="mt-6 flex flex-wrap items-baseline gap-x-8 gap-y-3">
						{techStack.map((tech) => (
							<a
								key={tech.name}
								href={tech.href}
								className="font-display text-2xl text-foreground/70 transition-colors hover:text-emerald-700"
							>
								{tech.name}
							</a>
						))}
					</div>
				</div>
			</section>

			{/* ───────────────────── Closing CTA — the paper finale ───────────────────── */}
			<section className="relative overflow-hidden border-b border-border">
				<div className="mx-auto max-w-4xl px-6 py-32 text-center">
					<h2 className="font-display text-5xl leading-[1.05] sm:text-6xl">
						{t("cta.title")}{" "}
						<span className="italic text-emerald-600">
							{t("cta.titleHighlight")}
						</span>
					</h2>
					<p className="mx-auto mt-6 max-w-lg text-lg text-muted-foreground">
						{t("cta.description")}
					</p>
					<div className="mt-10 flex flex-wrap items-center justify-center gap-3">
						<Button asChild size="lg">
							<a href="https://app.switchbord.ai/sign-up">{t("cta.primary")}</a>
						</Button>
						<Button asChild size="lg" variant="outline">
							<a href="https://docs.switchbord.ai/quickstart">
								{t("cta.secondary")}
							</a>
						</Button>
					</div>
					<p className="font-terminal mt-10 text-[14px] text-muted-foreground/70">
						{t("cta.terminal")}
					</p>
				</div>
			</section>

			{/* ───────────────────── Footer ───────────────────── */}
			<footer className="border-t border-border bg-card/30">
				<div className="mx-auto max-w-6xl px-6 py-14">
					<div className="grid gap-10 md:grid-cols-[1.4fr_repeat(4,1fr)]">
						<div>
							<span className="font-display text-xl tracking-tight">
								switchbord
							</span>
							<p className="mt-3 max-w-xs text-sm text-muted-foreground">
								{footer("tagline")}
							</p>
							<FooterMotd
								prompt={footer("motd.prompt")}
								response={footer("motd.response")}
							/>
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
							<div className="mt-3">
								<GitHubStarsBadge variant="footer" />
							</div>
						</div>

						{[
							{
								title: footer("columns.product.title"),
								links: [
									{
										label: footer("columns.product.inbox"),
										href: "https://app.switchbord.ai/inbox",
									},
									{
										label: footer("columns.product.templates"),
										href: "https://app.switchbord.ai/templates",
									},
									{
										label: footer("columns.product.broadcasts"),
										href: "https://app.switchbord.ai/campaigns",
									},
									{
										label: footer("columns.product.journeyEditor"),
										href: "https://app.switchbord.ai/journeys",
									},
									{
										label: footer("columns.product.pricing"),
										href: "/pricing",
										route: true,
									},
								],
							},
							{
								title: footer("columns.developers.title"),
								links: [
									{
										label: footer("columns.developers.docs"),
										href: "https://docs.switchbord.ai",
									},
									{
										label: footer("columns.developers.apiReference"),
										href: "https://docs.switchbord.ai/api-reference/introduction",
									},
									{
										label: footer("columns.developers.selfHosting"),
										href: "https://docs.switchbord.ai/development",
									},
									{
										label: "GitHub",
										href: "https://github.com/GBVAI/switchbord",
									},
								],
							},
							{
								title: footer("columns.company.title"),
								links: [
									{
										label: footer("columns.company.customers"),
										href: "/customers",
										route: true,
									},
									{
										label: footer("columns.company.changelog"),
										href: "/changelog",
										route: true,
									},
									{
										label: footer("columns.company.security"),
										href: "/security",
										route: true,
									},
									{
										label: footer("columns.company.openSource"),
										href: "https://github.com/GBVAI/switchbord",
									},
								],
							},
							{
								title: footer("columns.compare.title"),
								links: [
									{
										label: footer("columns.compare.respondIo"),
										href: "/compare/respond-io",
										route: true,
									},
									{
										label: footer("columns.compare.charles"),
										href: "/compare/charles",
										route: true,
									},
								],
							},
						].map((col) => (
							<div key={col.title}>
								<h4 className="mb-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
									{col.title}
								</h4>
								<ul className="space-y-2 text-sm">
									{col.links.map((l) => (
										<li key={l.label}>
											{l.route ? (
												<Link
													href={l.href as Route}
													className="text-muted-foreground transition-colors hover:text-foreground"
												>
													{l.label}
												</Link>
											) : (
												<a
													href={l.href}
													className="text-muted-foreground transition-colors hover:text-foreground"
												>
													{l.label}
												</a>
											)}
										</li>
									))}
								</ul>
							</div>
						))}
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
