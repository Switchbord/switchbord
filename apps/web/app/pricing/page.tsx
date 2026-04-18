import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import {
	Accordion,
	AccordionContent,
	AccordionItem,
	AccordionTrigger,
} from "@repo/design-system/components/ui/accordion";
import { cn } from "@repo/design-system/lib/utils";
import {
	CheckIcon,
	XIcon,
	ArrowRightIcon,
	ExternalLinkIcon,
	ServerIcon,
	CloudIcon,
	BuildingIcon,
} from "lucide-react";
import { LandingNav } from "@/components/landing-nav";

// ------------------------------------------------------------------
// Data
// ------------------------------------------------------------------

const tiers = [
	{
		id: "community",
		name: "Community",
		badge: null,
		price: "Free",
		priceNote: "Forever",
		description: "Self-host on your own infrastructure. AGPLv3 open source.",
		icon: ServerIcon,
		cta: {
			label: "Get started free",
			href: "https://app.switchbord.ai/sign-up",
			external: true,
			variant: "outline" as const,
		},
		highlight: false,
		features: [
			"Unlimited messages",
			"All core features",
			"Community support",
			"Bring your own infra",
			"AGPLv3 open source",
			"Docker self-host",
		],
	},
	{
		id: "cloud",
		name: "Cloud",
		badge: "Most Popular",
		price: "$49",
		priceNote: "/ mo per workspace · alpha pricing",
		description:
			"Managed hosting on EU infrastructure. Zero-ops, production-ready.",
		icon: CloudIcon,
		cta: {
			label: "Contact us",
			href: "mailto:hello@switchbord.ai",
			external: false,
			variant: "default" as const,
		},
		highlight: true,
		features: [
			"Everything in Community",
			"Managed hosting",
			"EU data residency",
			"Email support",
			"Auto-backups",
			"Uptime monitoring",
		],
	},
	{
		id: "enterprise",
		name: "Enterprise",
		badge: null,
		price: "Custom",
		priceNote: "Contact sales",
		description:
			"Dedicated infrastructure, SLA, and white-glove onboarding for large teams.",
		icon: BuildingIcon,
		cta: {
			label: "Talk to sales",
			href: "mailto:hello@switchbord.ai",
			external: false,
			variant: "outline" as const,
		},
		highlight: false,
		features: [
			"Everything in Cloud",
			"SSO / SAML",
			"SLA guarantee",
			"Dedicated infra",
			"Onboarding support",
			"Custom integrations",
		],
	},
] as const;

// Feature comparison table — rows = features, cols = community | cloud | enterprise
type FeatureRow = {
	category: string;
	name: string;
	community: boolean | string;
	cloud: boolean | string;
	enterprise: boolean | string;
};

const comparisonFeatures: FeatureRow[] = [
	// Platform
	{
		category: "Platform",
		name: "Unlimited contacts",
		community: true,
		cloud: true,
		enterprise: true,
	},
	{
		category: "Platform",
		name: "Unlimited messages",
		community: true,
		cloud: true,
		enterprise: true,
	},
	{
		category: "Platform",
		name: "WhatsApp Business API",
		community: true,
		cloud: true,
		enterprise: true,
	},
	{
		category: "Platform",
		name: "Template management",
		community: true,
		cloud: true,
		enterprise: true,
	},
	{
		category: "Platform",
		name: "Broadcasts",
		community: true,
		cloud: true,
		enterprise: true,
	},
	{
		category: "Platform",
		name: "Journeys (automation builder)",
		community: true,
		cloud: true,
		enterprise: true,
	},
	{
		category: "Platform",
		name: "Inbox (shared team view)",
		community: true,
		cloud: true,
		enterprise: true,
	},
	// Developer
	{
		category: "Developer",
		name: "REST API",
		community: true,
		cloud: true,
		enterprise: true,
	},
	{
		category: "Developer",
		name: "Webhooks",
		community: true,
		cloud: true,
		enterprise: true,
	},
	{
		category: "Developer",
		name: "Self-host option",
		community: true,
		cloud: false,
		enterprise: false,
	},
	// Compliance & hosting
	{
		category: "Compliance & Hosting",
		name: "EU data residency",
		community: "Your choice",
		cloud: true,
		enterprise: true,
	},
	{
		category: "Compliance & Hosting",
		name: "Auto-backups",
		community: false,
		cloud: true,
		enterprise: true,
	},
	{
		category: "Compliance & Hosting",
		name: "SSO / SAML",
		community: false,
		cloud: false,
		enterprise: true,
	},
	{
		category: "Compliance & Hosting",
		name: "SLA guarantee",
		community: false,
		cloud: false,
		enterprise: true,
	},
	// Support
	{
		category: "Support",
		name: "Community support",
		community: true,
		cloud: true,
		enterprise: true,
	},
	{
		category: "Support",
		name: "Email support",
		community: false,
		cloud: true,
		enterprise: true,
	},
	{
		category: "Support",
		name: "Priority support",
		community: false,
		cloud: false,
		enterprise: true,
	},
	{
		category: "Support",
		name: "Onboarding support",
		community: false,
		cloud: false,
		enterprise: true,
	},
];

const faqItems = [
	{
		q: "Can I really self-host for free?",
		a: "Yes. Switchbord is AGPLv3 open source. Clone the repo, run `docker compose up`, and you have the full platform running on your own servers at no cost. The Community plan has no artificial limits on messages or contacts.",
	},
	{
		q: "Is Switchbord GDPR-compliant?",
		a: "The Cloud and Enterprise plans host all data exclusively in EU data centres, making GDPR compliance straightforward. With the Community (self-hosted) plan, you choose where your data lives — full control is in your hands.",
	},
	{
		q: "How does the pricing model work for the Cloud plan?",
		a: "The Cloud plan is currently in alpha at $49 per workspace per month. This flat fee covers managed hosting, backups, and email support. We will announce pricing changes with at least 60 days notice. Contact us to lock in your alpha rate.",
	},
	{
		q: "How many team seats are included?",
		a: "All plans are priced per workspace, not per seat. Invite as many team members as you need without worrying about per-user fees.",
	},
	{
		q: "Do I get full API access?",
		a: "Yes, every plan includes the full REST API and webhook capabilities. There are no feature-gated API tiers. Build whatever integrations you need without hitting artificial walls.",
	},
	{
		q: "Is the source code really open?",
		a: "Absolutely. The entire Switchbord codebase is on GitHub under the AGPLv3 licence. You can read every line, open issues, submit pull requests, and even fork the project. Transparent by default.",
	},
];

// ------------------------------------------------------------------
// Sub-components
// ------------------------------------------------------------------

function CheckCell({ value }: { value: boolean | string }) {
	if (typeof value === "string") {
		return (
			<span className="text-xs font-medium text-muted-foreground">{value}</span>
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

// Group comparison features by category
function groupByCategory(rows: FeatureRow[]) {
	const map = new Map<string, FeatureRow[]>();
	for (const row of rows) {
		const list = map.get(row.category) ?? [];
		list.push(row);
		map.set(row.category, list);
	}
	return map;
}

// ------------------------------------------------------------------
// Page
// ------------------------------------------------------------------

const PricingPage = () => {
	const grouped = groupByCategory(comparisonFeatures);

	return (
		<div className="min-h-screen bg-background text-foreground">
			<LandingNav />

			{/* Hero */}
			<section className="relative overflow-hidden border-b border-border">
				<div className="pointer-events-none absolute inset-0 bg-mesh-emerald" />
				<div className="relative mx-auto max-w-6xl px-6 pt-20 pb-16 text-center">
					<Badge
						variant="secondary"
						className="mb-5 border border-emerald-500/20 bg-emerald-50 text-emerald-700"
					>
						Simple, transparent pricing
					</Badge>
					<h1 className="text-4xl font-bold tracking-tight sm:text-5xl">
						Pick your plan
					</h1>
					<p className="mx-auto mt-5 max-w-xl text-lg text-muted-foreground">
						Start free by self-hosting, or let us handle the infrastructure.
						Every plan includes the full feature set — no artificial limits.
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
									{/* Most popular badge */}
									{tier.badge && (
										<div className="absolute -top-3 left-1/2 -translate-x-1/2">
											<span className="inline-flex items-center rounded-full bg-emerald-600 px-3 py-0.5 text-xs font-semibold text-white shadow">
												{tier.badge}
											</span>
										</div>
									)}

									{/* Icon + name */}
									<div className="flex items-center gap-3">
										<div className="flex size-10 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700">
											<Icon className="size-5" />
										</div>
										<h2 className="text-lg font-semibold">{tier.name}</h2>
									</div>

									{/* Price */}
									<div className="mt-5">
										<span className="text-4xl font-bold tracking-tight">
											{tier.price}
										</span>
										<span className="ml-1.5 text-sm text-muted-foreground">
											{tier.priceNote}
										</span>
									</div>

									{/* Description */}
									<p className="mt-3 text-sm text-muted-foreground">
										{tier.description}
									</p>

									{/* Divider */}
									<div className="my-6 border-t border-border" />

									{/* Feature list */}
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
												{feat}
											</li>
										))}
									</ul>

									{/* CTA */}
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
												<a href={tier.cta.href as string}>
													{tier.cta.label}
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
												<a href={tier.cta.href as string}>
													{tier.cta.label}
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
							Compare plans
						</h2>
						<p className="mt-3 text-muted-foreground">
							Every feature, side by side. No hidden limitations.
						</p>
					</div>

					<div className="overflow-x-auto rounded-xl border border-border bg-card shadow-sm">
						<table className="w-full min-w-[600px] text-sm">
							<thead>
								<tr className="border-b border-border bg-muted/30">
									<th className="px-6 py-4 text-left font-medium text-muted-foreground w-1/2">
										Feature
									</th>
									{tiers.map((t) => (
										<th
											key={t.id}
											className={cn(
												"px-4 py-4 text-center font-semibold",
												t.highlight && "text-emerald-700",
											)}
										>
											{t.name}
										</th>
									))}
								</tr>
							</thead>
							<tbody>
								{Array.from(grouped.entries()).map(([category, rows]) => (
									<>
										{/* Category header row */}
										<tr
											key={`cat-${category}`}
											className="border-b border-border bg-muted/10"
										>
											<td
												colSpan={4}
												className="px-6 py-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground"
											>
												{category}
											</td>
										</tr>
										{/* Feature rows */}
										{rows.map((row) => (
											<tr
												key={row.name}
												className="border-b border-border last:border-b-0 transition-colors hover:bg-muted/20"
											>
												<td className="px-6 py-3.5 font-medium">{row.name}</td>
												<td className="px-4 py-3.5 text-center">
													<CheckCell value={row.community} />
												</td>
												<td className="px-4 py-3.5 text-center">
													<CheckCell value={row.cloud} />
												</td>
												<td className="px-4 py-3.5 text-center">
													<CheckCell value={row.enterprise} />
												</td>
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
							Frequently asked questions
						</h2>
						<p className="mt-3 text-muted-foreground">
							Everything you need to know before you choose a plan.
						</p>
					</div>

					<Accordion
						type="single"
						collapsible
						className="divide-y divide-border rounded-xl border border-border bg-card px-6 shadow-sm"
					>
						{faqItems.map((item, i) => (
							<AccordionItem
								key={item.q}
								value={`faq-${i}`}
								className="border-b-0"
							>
								<AccordionTrigger className="text-base font-medium hover:no-underline py-5">
									{item.q}
								</AccordionTrigger>
								<AccordionContent className="text-muted-foreground pb-5">
									{item.a}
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
						Ready to own your WhatsApp ops?
					</h2>
					<p className="mx-auto mt-4 max-w-xl text-muted-foreground">
						Start free today with the self-hosted Community plan, or reach out
						and we will get you set up on Cloud.
					</p>

					<div className="mt-8 flex flex-wrap items-center justify-center gap-4">
						<Button asChild size="lg">
							<a href="https://app.switchbord.ai">
								Get started free
								<ExternalLinkIcon className="ml-1.5 size-4" />
							</a>
						</Button>
						<Button asChild size="lg" variant="outline">
							<a href="mailto:hello@switchbord.ai">
								Talk to us
								<ArrowRightIcon className="ml-1.5 size-4" />
							</a>
						</Button>
					</div>
				</div>
			</section>

			{/* Minimal footer note */}
			<footer className="border-t border-border">
				<div className="mx-auto max-w-6xl px-6 py-6 text-center text-xs text-muted-foreground">
					© {new Date().getFullYear()} Switchbord · Prices shown in USD · VAT
					may apply
				</div>
			</footer>
		</div>
	);
};

export default PricingPage;
