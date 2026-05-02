import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import {
	ArrowRightIcon,
	BookOpenIcon,
	DatabaseIcon,
	FileCheckIcon,
	GlobeIcon,
	KeyRoundIcon,
	LockIcon,
	MailIcon,
	ScrollTextIcon,
	ShieldCheckIcon,
	ShieldIcon,
	UsersIcon,
} from "lucide-react";
import type { Metadata, Route } from "next";
import { createMetadata } from "@repo/seo/metadata";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { LandingNav } from "@/components/landing-nav";

export const generateMetadata = async (): Promise<Metadata> => {
	const t = await getTranslations("security.metadata");

	return createMetadata({
		title: t("title"),
		description: t("description"),
		pathname: "/security",
	});
};

const trustCards = [
	{
		id: "openSource",
		icon: ShieldCheckIcon,
		href: "https://github.com/GBVAI/switchbord",
		hasLink: true,
	},
	{ id: "encryption", icon: LockIcon, href: null, hasLink: false },
	{ id: "euResidency", icon: GlobeIcon, href: null, hasLink: false },
	{ id: "gdpr", icon: FileCheckIcon, href: null, hasLink: false },
	{ id: "isolation", icon: UsersIcon, href: null, hasLink: false },
	{ id: "vault", icon: KeyRoundIcon, href: null, hasLink: false },
] as const;

const auditItems = [
	{ id: "appendOnly", icon: ScrollTextIcon },
	{ id: "structured", icon: DatabaseIcon },
	{ id: "identity", icon: ShieldCheckIcon },
	{ id: "export", icon: BookOpenIcon },
] as const;

const SecurityPage = async () => {
	const t = await getTranslations("security");

	return (
		<div className="min-h-screen bg-background text-foreground">
			<LandingNav />

			{/* Hero */}
			<section
				id="hero"
				className="relative overflow-hidden border-b border-border"
			>
				<div className="pointer-events-none absolute inset-0 bg-mesh-emerald" />
				<div className="relative mx-auto max-w-6xl px-6 pt-20 pb-24">
					<div className="mx-auto max-w-3xl text-center">
						<Badge
							variant="secondary"
							className="mb-5 border border-emerald-500/20 bg-emerald-50 text-emerald-700"
						>
							<ShieldIcon className="size-3" />
							{t("hero.badge")}
						</Badge>

						<h1 className="text-4xl font-bold tracking-tight sm:text-5xl lg:text-6xl">
							{t("hero.title")}
						</h1>

						<p className="mt-5 text-lg text-muted-foreground">
							{t("hero.description")}
						</p>

						<div className="mt-8 flex flex-wrap items-center justify-center gap-3">
							<Button asChild size="lg">
								<a href="https://docs.switchbord.ai">
									<BookOpenIcon />
									{t("hero.docsCta")}
								</a>
							</Button>
							<Button asChild size="lg" variant="outline">
								<a href="mailto:security@switchbord.ai">
									<MailIcon />
									{t("hero.contactCta")}
								</a>
							</Button>
						</div>

						<div className="mt-8 flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-xs text-muted-foreground">
							{["agpl", "euHosted", "gdprReady", "encryption"].map((item) => (
								<span key={item} className="flex items-center gap-1.5">
									<span className="size-1.5 rounded-full bg-emerald-500" />
									{t(`hero.bullets.${item}`)}
								</span>
							))}
						</div>
					</div>
				</div>
			</section>

			{/* Trust Signal Cards */}
			<section className="border-b border-border">
				<div className="mx-auto max-w-6xl px-6 py-24">
					<div className="mb-12 text-center">
						<h2 className="text-3xl font-semibold tracking-tight">
							{t("fundamentals.title")}
						</h2>
						<p className="mt-3 text-muted-foreground">
							{t("fundamentals.description")}
						</p>
					</div>

					<div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
						{trustCards.map((card) => (
							<div
								key={card.id}
								className="group flex flex-col rounded-lg border border-border bg-card/80 p-5 transition-all duration-200 hover:-translate-y-0.5 hover:border-emerald-500/40 hover:shadow-md"
							>
								<div className="flex size-10 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700 transition-transform group-hover:scale-105">
									<card.icon className="size-5" />
								</div>
								<h3 className="mt-4 text-base font-semibold">
									{t(`trustCards.${card.id}.title`)}
								</h3>
								<p className="mt-2 flex-1 text-sm text-muted-foreground">
									{t(`trustCards.${card.id}.description`)}
								</p>
								{card.href && card.hasLink && (
									<a
										href={card.href}
										className="mt-4 flex items-center gap-1 text-sm font-medium text-emerald-700 transition-all group-hover:gap-2"
										target="_blank"
										rel="noopener noreferrer"
									>
										{t(`trustCards.${card.id}.linkLabel`)}{" "}
										<ArrowRightIcon className="size-3.5" />
									</a>
								)}
							</div>
						))}
					</div>
				</div>
			</section>

			{/* Audit & Monitoring */}
			<section className="border-b border-border bg-muted/20">
				<div className="mx-auto max-w-6xl px-6 py-24">
					<div className="grid items-center gap-12 lg:grid-cols-2">
						<div>
							<Badge variant="outline" className="mb-4">
								<ScrollTextIcon className="size-3" />
								{t("audit.badge")}
							</Badge>
							<h2 className="text-3xl font-semibold tracking-tight">
								{t("audit.title")}
							</h2>
							<p className="mt-4 text-muted-foreground">{t("audit.body1")}</p>
							<p className="mt-3 text-muted-foreground">{t("audit.body2")}</p>
							<div className="mt-6">
								<a
									href="https://docs.switchbord.ai"
									className="inline-flex items-center gap-1.5 text-sm font-medium text-emerald-700 hover:gap-2.5 transition-all"
								>
									{t("audit.link")}
									<ArrowRightIcon className="size-3.5" />
								</a>
							</div>
						</div>

						<div className="space-y-3">
							{auditItems.map((item) => (
								<div
									key={item.id}
									className="flex items-start gap-3 rounded-lg border border-border bg-card/80 p-4"
								>
									<div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-emerald-50 text-emerald-700">
										<item.icon className="size-4" />
									</div>
									<div>
										<p className="text-sm font-medium">
											{t(`audit.items.${item.id}.label`)}
										</p>
										<p className="mt-0.5 text-xs text-muted-foreground">
											{t(`audit.items.${item.id}.detail`)}
										</p>
									</div>
								</div>
							))}
						</div>
					</div>
				</div>
			</section>

			{/* Responsible Disclosure */}
			<section className="border-b border-border">
				<div className="mx-auto max-w-6xl px-6 py-24">
					<div className="mx-auto max-w-2xl text-center">
						<Badge variant="outline" className="mb-4">
							<ShieldIcon className="size-3" />
							{t("disclosure.badge")}
						</Badge>
						<h2 className="text-3xl font-semibold tracking-tight">
							{t("disclosure.title")}
						</h2>
						<p className="mt-4 text-muted-foreground">
							{t("disclosure.body1")}
						</p>
						<p className="mt-3 text-muted-foreground">
							{t("disclosure.body2")}
						</p>
						<div className="mt-8">
							<a
								href="mailto:security@switchbord.ai"
								className="inline-flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-50 px-5 py-3 text-sm font-medium text-emerald-800 transition-colors hover:bg-emerald-100"
							>
								<MailIcon className="size-4" />
								security@switchbord.ai
							</a>
						</div>
						<p className="mt-4 text-xs text-muted-foreground">
							{t("disclosure.note")}
						</p>
					</div>
				</div>
			</section>

			{/* CTA */}
			<section className="border-b border-border bg-muted/20">
				<div className="mx-auto max-w-6xl px-6 py-24">
					<div className="mx-auto max-w-2xl text-center">
						<h2 className="text-3xl font-semibold tracking-tight">
							{t("cta.title")}
						</h2>
						<p className="mt-4 text-muted-foreground">{t("cta.description")}</p>
						<div className="mt-8 flex flex-wrap items-center justify-center gap-3">
							<Button asChild size="lg">
								<a href="https://docs.switchbord.ai">
									<BookOpenIcon />
									{t("cta.docsCta")}
								</a>
							</Button>
							<Button asChild size="lg" variant="outline">
								<a href="mailto:security@switchbord.ai">
									<MailIcon />
									{t("cta.contactCta")}
								</a>
							</Button>
						</div>
					</div>
				</div>
			</section>

			{/* Footer */}
			<footer className="border-t border-border bg-card/30">
				<div className="mx-auto max-w-6xl px-6 py-14">
					<div className="grid gap-10 md:grid-cols-[1.4fr_repeat(3,1fr)]">
						<div>
							<div className="flex items-center gap-2">
								<span className="text-base font-semibold tracking-tight">
									switchbord
								</span>
							</div>
							<p className="mt-3 max-w-xs text-sm text-muted-foreground">
								{t("footer.tagline")}
							</p>
						</div>

						<div>
							<h4 className="mb-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
								{t("footer.product.title")}
							</h4>
							<ul className="space-y-2 text-sm">
								<li>
									<a
										href="https://app.switchbord.ai/inbox"
										className="text-muted-foreground transition-colors hover:text-foreground"
									>
										{t("footer.product.inbox")}
									</a>
								</li>
								<li>
									<a
										href="https://app.switchbord.ai/templates"
										className="text-muted-foreground transition-colors hover:text-foreground"
									>
										{t("footer.product.templates")}
									</a>
								</li>
								<li>
									<a
										href="https://app.switchbord.ai/campaigns"
										className="text-muted-foreground transition-colors hover:text-foreground"
									>
										{t("footer.product.broadcasts")}
									</a>
								</li>
							</ul>
						</div>

						<div>
							<h4 className="mb-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
								{t("footer.developers.title")}
							</h4>
							<ul className="space-y-2 text-sm">
								<li>
									<a
										href="https://docs.switchbord.ai"
										className="text-muted-foreground transition-colors hover:text-foreground"
									>
										{t("footer.developers.docs")}
									</a>
								</li>
								<li>
									<a
										href="https://docs.switchbord.ai/api-reference/introduction"
										className="text-muted-foreground transition-colors hover:text-foreground"
									>
										{t("footer.developers.apiReference")}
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

						<div>
							<h4 className="mb-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
								{t("footer.company.title")}
							</h4>
							<ul className="space-y-2 text-sm">
								<li>
									<Link
										href={"/" as Route}
										className="text-muted-foreground transition-colors hover:text-foreground"
									>
										{t("footer.company.home")}
									</Link>
								</li>
								<li>
									<Link
										href={"/changelog" as Route}
										className="text-muted-foreground transition-colors hover:text-foreground"
									>
										{t("footer.company.changelog")}
									</Link>
								</li>
								<li>
									<Link
										href={"/security" as Route}
										className="font-medium text-emerald-700 transition-colors hover:text-emerald-800"
									>
										{t("footer.company.security")}
									</Link>
								</li>
								<li>
									<Link
										href={"/legal/privacy" as Route}
										className="text-muted-foreground transition-colors hover:text-foreground"
									>
										{t("footer.company.privacy")}
									</Link>
								</li>
							</ul>
						</div>
					</div>

					<div className="mt-10 flex flex-col items-start justify-between gap-3 border-t border-border pt-6 text-xs text-muted-foreground sm:flex-row sm:items-center">
						<span>
							© {new Date().getFullYear()} Switchbord · AGPLv3 licensed
						</span>
						<span>{t("footer.madeIn")}</span>
					</div>
				</div>
			</footer>
		</div>
	);
};

export default SecurityPage;
