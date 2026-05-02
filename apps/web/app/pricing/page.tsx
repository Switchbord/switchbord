import {
	Accordion,
	AccordionContent,
	AccordionItem,
	AccordionTrigger,
} from "@repo/design-system/components/ui/accordion";
import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import { cn } from "@repo/design-system/lib/utils";
import type { FAQPage, WithContext } from "@repo/seo/json-ld";
import { JsonLd } from "@repo/seo/json-ld";
import { createMetadata } from "@repo/seo/metadata";
import {
	ArrowRightIcon,
	BuildingIcon,
	CheckIcon,
	CloudIcon,
	ExternalLinkIcon,
	ServerIcon,
	XIcon,
} from "lucide-react";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { LandingNav } from "@/components/landing-nav";

export const generateMetadata = async (): Promise<Metadata> => {
	const t = await getTranslations("pricing.metadata");

	return createMetadata({
		title: t("title"),
		description: t("description"),
		pathname: "/pricing",
	});
};

const tiers = [
	{
		id: "community",
		icon: ServerIcon,
		cta: {
			href: "https://app.switchbord.ai/sign-up",
			external: true,
			variant: "outline" as const,
		},
		highlight: false,
		features: ["messages", "core", "support", "infra", "openSource", "docker"],
	},
	{
		id: "cloud",
		icon: CloudIcon,
		cta: {
			href: "mailto:hello@switchbord.ai",
			external: false,
			variant: "default" as const,
		},
		highlight: true,
		features: ["community", "managed", "eu", "email", "backups", "uptime"],
	},
	{
		id: "enterprise",
		icon: BuildingIcon,
		cta: {
			href: "mailto:hello@switchbord.ai",
			external: false,
			variant: "outline" as const,
		},
		highlight: false,
		features: [
			"cloud",
			"sso",
			"sla",
			"dedicated",
			"onboarding",
			"integrations",
		],
	},
] as const;

type FeatureValue = boolean | "yourChoice";
type FeatureRow = {
	category: string;
	name: string;
	community: FeatureValue;
	cloud: FeatureValue;
	enterprise: FeatureValue;
};

const comparisonFeatures: FeatureRow[] = [
	{
		category: "platform",
		name: "contacts",
		community: true,
		cloud: true,
		enterprise: true,
	},
	{
		category: "platform",
		name: "messages",
		community: true,
		cloud: true,
		enterprise: true,
	},
	{
		category: "platform",
		name: "whatsapp",
		community: true,
		cloud: true,
		enterprise: true,
	},
	{
		category: "platform",
		name: "templates",
		community: true,
		cloud: true,
		enterprise: true,
	},
	{
		category: "platform",
		name: "broadcasts",
		community: true,
		cloud: true,
		enterprise: true,
	},
	{
		category: "platform",
		name: "journeys",
		community: true,
		cloud: true,
		enterprise: true,
	},
	{
		category: "platform",
		name: "inbox",
		community: true,
		cloud: true,
		enterprise: true,
	},
	{
		category: "developer",
		name: "restApi",
		community: true,
		cloud: true,
		enterprise: true,
	},
	{
		category: "developer",
		name: "webhooks",
		community: true,
		cloud: true,
		enterprise: true,
	},
	{
		category: "developer",
		name: "selfHost",
		community: true,
		cloud: false,
		enterprise: false,
	},
	{
		category: "complianceHosting",
		name: "euResidency",
		community: "yourChoice",
		cloud: true,
		enterprise: true,
	},
	{
		category: "complianceHosting",
		name: "backups",
		community: false,
		cloud: true,
		enterprise: true,
	},
	{
		category: "complianceHosting",
		name: "sso",
		community: false,
		cloud: false,
		enterprise: true,
	},
	{
		category: "complianceHosting",
		name: "sla",
		community: false,
		cloud: false,
		enterprise: true,
	},
	{
		category: "support",
		name: "community",
		community: true,
		cloud: true,
		enterprise: true,
	},
	{
		category: "support",
		name: "email",
		community: false,
		cloud: true,
		enterprise: true,
	},
	{
		category: "support",
		name: "priority",
		community: false,
		cloud: false,
		enterprise: true,
	},
	{
		category: "support",
		name: "onboarding",
		community: false,
		cloud: false,
		enterprise: true,
	},
];

const faqItems = [
	"selfHost",
	"gdpr",
	"cloudPricing",
	"seats",
	"api",
	"source",
] as const;

const faqPageJsonLd: WithContext<FAQPage> = {
	"@context": "https://schema.org" as const,
	"@type": "FAQPage" as const,
	mainEntity: [
		{
			"@type": "Question" as const,
			name: "Can I really self-host for free?",
			acceptedAnswer: {
				"@type": "Answer" as const,
				text: "Yes. Switchbord is AGPLv3 open source. Clone the repo, run `docker compose up`, and you have the full platform running on your own servers at no cost. The Community plan has no artificial limits on messages or contacts.",
			},
		},
		{
			"@type": "Question" as const,
			name: "Is Switchbord GDPR-compliant?",
			acceptedAnswer: {
				"@type": "Answer" as const,
				text: "The Cloud and Enterprise plans host all data exclusively in EU data centres, making GDPR compliance straightforward. With the Community (self-hosted) plan, you choose where your data lives — full control is in your hands.",
			},
		},
		{
			"@type": "Question" as const,
			name: "How does the pricing model work for the Cloud plan?",
			acceptedAnswer: {
				"@type": "Answer" as const,
				text: "The Cloud plan is currently in alpha at $49 per workspace per month. This flat fee covers managed hosting, backups, and email support. We will announce pricing changes with at least 60 days notice. Contact us to lock in your alpha rate.",
			},
		},
		{
			"@type": "Question" as const,
			name: "How many team seats are included?",
			acceptedAnswer: {
				"@type": "Answer" as const,
				text: "All plans are priced per workspace, not per seat. Invite as many team members as you need without worrying about per-user fees.",
			},
		},
		{
			"@type": "Question" as const,
			name: "Do I get full API access?",
			acceptedAnswer: {
				"@type": "Answer" as const,
				text: "Yes, every plan includes the full REST API and webhook capabilities. There are no feature-gated API tiers. Build whatever integrations you need without hitting artificial walls.",
			},
		},
		{
			"@type": "Question" as const,
			name: "Is the source code really open?",
			acceptedAnswer: {
				"@type": "Answer" as const,
				text: "Absolutely. The entire Switchbord codebase is on GitHub under the AGPLv3 licence. You can read every line, open issues, submit pull requests, and even fork the project. Transparent by default.",
			},
		},
	],
};

function CheckCell({
	value,
	t,
}: {
	value: FeatureValue;
	t: (key: string) => string;
}) {
	if (typeof value === "string") {
		return (
			<span className="text-xs font-medium text-muted-foreground">
				{t(`comparison.values.${value}`)}
			</span>
		);
	}
	if (value) {
		return (
			<span className="inline-flex items-center justify-center">
				<CheckIcon className="size-4 text-emerald-600" strokeWidth={2.5} />
			</span>
		);
	}
	return (
		<span className="inline-flex items-center justify-center">
			<XIcon className="size-4 text-muted-foreground/40" strokeWidth={2} />
		</span>
	);
}

function groupByCategory(rows: FeatureRow[]) {
	const map = new Map<string, FeatureRow[]>();
	for (const row of rows) {
		const list = map.get(row.category) ?? [];
		list.push(row);
		map.set(row.category, list);
	}
	return map;
}

const PricingPage = async () => {
	const t = await getTranslations("pricing");
	const grouped = groupByCategory(comparisonFeatures);

	return (
		<div className="min-h-screen bg-background text-foreground">
			<JsonLd code={faqPageJsonLd} />
			<LandingNav />

			{/* Hero */}
			<section className="relative overflow-hidden border-b border-border">
				<div className="pointer-events-none absolute inset-0 bg-mesh-emerald" />
				<div className="relative mx-auto max-w-6xl px-6 pt-20 pb-16 text-center">
					<Badge
						variant="secondary"
						className="mb-5 border border-emerald-500/20 bg-emerald-50 text-emerald-700"
					>
						{t("hero.badge")}
					</Badge>
					<h1 className="text-4xl font-bold tracking-tight sm:text-5xl">
						{t("hero.title")}
					</h1>
					<p className="mx-auto mt-5 max-w-xl text-lg text-muted-foreground">
						{t("hero.description")}
					</p>
				</div>
			</section>

			{/* Tier cards */}
			<section className="border-b border-border">
				<div className="mx-auto max-w-6xl px-6 py-20">
					<div className="grid gap-6 lg:grid-cols-3">
						{tiers.map((tier) => {
							const Icon = tier.icon;
							return (
								<div
									key={tier.id}
									className={cn(
										"relative flex flex-col rounded-xl border bg-card p-8 shadow-sm transition-all duration-200",
										tier.highlight
											? "border-emerald-500 ring-2 ring-emerald-500/20 shadow-md"
											: "border-border hover:border-emerald-500/40 hover:shadow-md",
									)}
								>
									{tier.highlight && (
										<div className="absolute -top-3 left-1/2 -translate-x-1/2">
											<span className="inline-flex items-center rounded-full bg-emerald-600 px-3 py-0.5 text-xs font-semibold text-white shadow">
												{t(`tiers.${tier.id}.badge`)}
											</span>
										</div>
									)}

									<div className="flex items-center gap-3">
										<div className="flex size-10 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700">
											<Icon className="size-5" />
										</div>
										<h2 className="text-lg font-semibold">
											{t(`tiers.${tier.id}.name`)}
										</h2>
									</div>

									<div className="mt-5">
										<span className="text-4xl font-bold tracking-tight">
											{t(`tiers.${tier.id}.price`)}
										</span>
										<span className="ml-1.5 text-sm text-muted-foreground">
											{t(`tiers.${tier.id}.priceNote`)}
										</span>
									</div>

									<p className="mt-3 text-sm text-muted-foreground">
										{t(`tiers.${tier.id}.description`)}
									</p>

									<div className="my-6 border-t border-border" />

									<ul className="flex-1 space-y-2.5">
										{tier.features.map((feat) => (
											<li
												key={feat}
												className="flex items-center gap-2.5 text-sm"
											>
												<CheckIcon
													className="size-4 shrink-0 text-emerald-600"
													strokeWidth={2.5}
												/>
												{t(`tiers.${tier.id}.features.${feat}`)}
											</li>
										))}
									</ul>

									<div className="mt-8">
										{tier.cta.external ? (
											<Button
												asChild
												variant={tier.cta.variant}
												className={cn(
													"w-full",
													tier.highlight &&
														"bg-emerald-600 text-white hover:bg-emerald-700",
												)}
											>
												<a href={tier.cta.href}>
													{t(`tiers.${tier.id}.cta`)}
													<ExternalLinkIcon className="ml-1.5 size-3.5" />
												</a>
											</Button>
										) : (
											<Button
												asChild
												variant={tier.cta.variant}
												className={cn(
													"w-full",
													tier.highlight &&
														"bg-emerald-600 text-white hover:bg-emerald-700",
												)}
											>
												<a href={tier.cta.href}>
													{t(`tiers.${tier.id}.cta`)}
													<ArrowRightIcon className="ml-1.5 size-3.5" />
												</a>
											</Button>
										)}
									</div>
								</div>
							);
						})}
					</div>
				</div>
			</section>

			{/* Feature comparison table */}
			<section className="border-b border-border bg-muted/20">
				<div className="mx-auto max-w-6xl px-6 py-20">
					<div className="mb-12 text-center">
						<h2 className="text-3xl font-semibold tracking-tight">
							{t("comparison.title")}
						</h2>
						<p className="mt-3 text-muted-foreground">
							{t("comparison.description")}
						</p>
					</div>

					<div className="overflow-x-auto rounded-xl border border-border bg-card shadow-sm">
						<table className="w-full min-w-[600px] text-sm">
							<thead>
								<tr className="border-b border-border bg-muted/30">
									<th className="px-6 py-4 text-left font-medium text-muted-foreground w-1/2">
										{t("comparison.featureHeader")}
									</th>
									{tiers.map((tier) => (
										<th
											key={tier.id}
											className={cn(
												"px-4 py-4 text-center font-semibold",
												tier.highlight && "text-emerald-700",
											)}
										>
											{t(`tiers.${tier.id}.name`)}
										</th>
									))}
								</tr>
							</thead>
							<tbody>
								{Array.from(grouped.entries()).map(([category, rows]) => (
									<>
										<tr
											key={`cat-${category}`}
											className="border-b border-border bg-muted/10"
										>
											<td
												colSpan={4}
												className="px-6 py-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground"
											>
												{t(`comparison.categories.${category}`)}
											</td>
										</tr>
										{rows.map((row) => (
											<tr
												key={row.name}
												className="border-b border-border last:border-b-0 transition-colors hover:bg-muted/20"
											>
												<td className="px-6 py-3.5 font-medium">
													{t(`comparison.features.${row.name}`)}
												</td>
												{(["community", "cloud", "enterprise"] as const).map(
													(plan) => (
														<td key={plan} className="px-4 py-3.5 text-center">
															<CheckCell value={row[plan]} t={t} />
														</td>
													),
												)}
											</tr>
										))}
									</>
								))}
							</tbody>
						</table>
					</div>
				</div>
			</section>

			{/* FAQ */}
			<section className="border-b border-border">
				<div className="mx-auto max-w-3xl px-6 py-20">
					<div className="mb-12 text-center">
						<h2 className="text-3xl font-semibold tracking-tight">
							{t("faq.title")}
						</h2>
						<p className="mt-3 text-muted-foreground">{t("faq.description")}</p>
					</div>

					<Accordion
						type="single"
						collapsible
						className="divide-y divide-border rounded-xl border border-border bg-card px-6 shadow-sm"
					>
						{faqItems.map((item, i) => (
							<AccordionItem
								key={item}
								value={`faq-${i}`}
								className="border-b-0"
							>
								<AccordionTrigger className="text-base font-medium hover:no-underline py-5">
									{t(`faq.items.${item}.question`)}
								</AccordionTrigger>
								<AccordionContent className="text-muted-foreground pb-5">
									{t(`faq.items.${item}.answer`)}
								</AccordionContent>
							</AccordionItem>
						))}
					</Accordion>
				</div>
			</section>

			{/* CTA Footer */}
			<section className="bg-muted/20">
				<div className="mx-auto max-w-6xl px-6 py-24 text-center">
					<h2 className="text-3xl font-semibold tracking-tight">
						{t("cta.title")}
					</h2>
					<p className="mx-auto mt-4 max-w-xl text-muted-foreground">
						{t("cta.description")}
					</p>

					<div className="mt-8 flex flex-wrap items-center justify-center gap-4">
						<Button asChild size="lg">
							<a href="https://app.switchbord.ai">
								{t("cta.primaryCta")}
								<ExternalLinkIcon className="ml-1.5 size-4" />
							</a>
						</Button>
						<Button asChild size="lg" variant="outline">
							<a href="mailto:hello@switchbord.ai">
								{t("cta.secondaryCta")}
								<ArrowRightIcon className="ml-1.5 size-4" />
							</a>
						</Button>
					</div>
				</div>
			</section>

			<footer className="border-t border-border">
				<div className="mx-auto max-w-6xl px-6 py-6 text-center text-xs text-muted-foreground">
					{t("footer.copyright", { year: new Date().getFullYear() })}
				</div>
			</footer>
		</div>
	);
};

export default PricingPage;
