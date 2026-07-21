import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import { createMetadata } from "@repo/seo/metadata";
import {
	ExternalLinkIcon,
	HeadphonesIcon,
	MegaphoneIcon,
	SettingsIcon,
} from "lucide-react";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { LandingNav } from "@/components/landing-nav";

export const generateMetadata = async (): Promise<Metadata> => {
	const t = await getTranslations("solutions.metadata");

	return createMetadata({
		title: t("title"),
		description: t("description"),
		pathname: "/solutions",
	});
};

const solutions = [
	{
		id: "support",
		icon: HeadphonesIcon,
		bullets: ["sharedInbox", "assignment", "richMedia", "margaret", "history"],
		ctaHref: "/#features",
	},
	{
		id: "salesMarketing",
		icon: MegaphoneIcon,
		bullets: ["segments", "templates", "queue", "tracking", "commerce"],
		ctaHref: "/#features",
	},
	{
		id: "operations",
		icon: SettingsIcon,
		bullets: ["webhooks", "outbox", "health", "access", "retention"],
		ctaHref: "/#features",
	},
] as const;

const SolutionsPage = async () => {
	const t = await getTranslations("solutions");

	return (
		<div className="min-h-screen bg-background text-foreground">
			<LandingNav />

			{/* Hero */}
			<section className="mx-auto max-w-5xl px-6 pt-24 pb-20">
				<div className="flex flex-col items-center text-center">
					<Badge variant="secondary" className="mb-6">
						{t("hero.badge")}
					</Badge>

					<h1 className="font-display max-w-3xl text-5xl tracking-tight sm:text-6xl">
						{t("hero.title")}
					</h1>

					<p className="mt-6 max-w-2xl text-lg text-muted-foreground">
						{t("hero.description")}
					</p>

					<div className="mt-10 flex flex-wrap items-center justify-center gap-4">
						<Button asChild size="lg">
							<a href="https://app.switchbord.ai/sign-up">
								{t("hero.primaryCta")}
								<ExternalLinkIcon />
							</a>
						</Button>
						<Button asChild size="lg" variant="outline">
							<a href="https://docs.switchbord.ai">{t("hero.secondaryCta")}</a>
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
								key={solution.id}
								className="border-border/50 flex flex-col"
							>
								<CardHeader>
									<div className="flex items-center justify-between mb-2">
										<solution.icon className="size-6 text-muted-foreground" />
										<Badge variant="outline" className="text-xs">
											{t(`cards.${solution.id}.tag`)}
										</Badge>
									</div>
									<CardTitle className="text-xl">
										{t(`cards.${solution.id}.title`)}
									</CardTitle>
								</CardHeader>
								<CardContent className="flex flex-col flex-1 gap-5">
									<CardDescription className="text-sm leading-relaxed">
										{t(`cards.${solution.id}.description`)}
									</CardDescription>
									<ul className="space-y-1.5">
										{solution.bullets.map((bullet) => (
											<li
												key={bullet}
												className="flex items-start gap-2 text-sm text-muted-foreground"
											>
												<span className="mt-0.5 text-emerald-500">✓</span>
												{t(`cards.${solution.id}.bullets.${bullet}`)}
											</li>
										))}
									</ul>
									<div className="mt-auto pt-2">
										<Button asChild variant="outline" size="sm">
											<a href={solution.ctaHref}>
												{t(`cards.${solution.id}.cta`)}
											</a>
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
					<h2 className="font-display text-3xl tracking-tight">
						{t("cta.title")}
					</h2>
					<p className="mt-3 text-muted-foreground">{t("cta.description")}</p>
					<div className="mt-8 flex flex-wrap items-center justify-center gap-4">
						<Button asChild size="lg">
							<a href="https://app.switchbord.ai/sign-up">
								{t("cta.primaryCta")}
								<ExternalLinkIcon />
							</a>
						</Button>
						<Button asChild size="lg" variant="outline">
							<a href="/">{t("cta.secondaryCta")}</a>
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
							{t("footer.home")}
						</a>
						<a
							href="/product"
							className="transition-colors hover:text-foreground"
						>
							{t("footer.product")}
						</a>
						<a
							href="https://docs.switchbord.ai"
							className="transition-colors hover:text-foreground"
						>
							{t("footer.docs")}
						</a>
					</nav>
				</div>
			</footer>
		</div>
	);
};

export default SolutionsPage;
