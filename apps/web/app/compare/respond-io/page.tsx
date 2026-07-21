import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import type { BreadcrumbList, WithContext } from "@repo/seo/json-ld";
import { JsonLd } from "@repo/seo/json-ld";
import { createMetadata } from "@repo/seo/metadata";
import {
	ArrowRightIcon,
	BookOpenIcon,
	CheckIcon,
	CodeIcon,
	DollarSignIcon,
	ExternalLinkIcon,
	MinusIcon,
	ServerIcon,
	ShieldCheckIcon,
	WebhookIcon,
} from "lucide-react";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import type React from "react";
import { LandingNav } from "@/components/landing-nav";

export const generateMetadata = async (): Promise<Metadata> => {
	const t = await getTranslations("compare.respondIo.metadata");

	return createMetadata({
		title: t("title"),
		description: t("description"),
		pathname: "/compare/respond-io",
	});
};

type CellValue = "yes" | "no" | "partial" | string;

interface FeatureRow {
	category: string;
	feature: string;
	switchbord: CellValue;
	respondIo: CellValue;
	advantage?: boolean;
}

const rows: FeatureRow[] = [
	{
		category: "inbox",
		feature: "teamInbox",
		switchbord: "yes",
		respondIo: "yes",
		advantage: false,
	},
	{
		category: "inbox",
		feature: "assignment",
		switchbord: "yes",
		respondIo: "yes",
		advantage: false,
	},
	{
		category: "inbox",
		feature: "status",
		switchbord: "yes",
		respondIo: "yes",
		advantage: false,
	},
	{
		category: "inbox",
		feature: "notes",
		switchbord: "yes",
		respondIo: "yes",
		advantage: false,
	},
	{
		category: "inbox",
		feature: "tags",
		switchbord: "yes",
		respondIo: "yes",
		advantage: false,
	},
	{
		category: "inbox",
		feature: "serviceWindow",
		switchbord: "yes",
		respondIo: "yes",
		advantage: false,
	},
	{
		category: "inbox",
		feature: "richMedia",
		switchbord: "partialTypeDefs",
		respondIo: "yes",
		advantage: false,
	},
	{
		category: "inbox",
		feature: "interactive",
		switchbord: "partialSchema",
		respondIo: "yes",
		advantage: false,
	},
	{
		category: "inbox",
		feature: "mobileApp",
		switchbord: "no",
		respondIo: "yes",
		advantage: false,
	},
	{
		category: "templates",
		feature: "crud",
		switchbord: "yes",
		respondIo: "yes",
		advantage: false,
	},
	{
		category: "templates",
		feature: "validation",
		switchbord: "yes",
		respondIo: "yes",
		advantage: false,
	},
	{
		category: "templates",
		feature: "richMediaTemplates",
		switchbord: "no",
		respondIo: "inProgress",
		advantage: false,
	},
	{
		category: "broadcasts",
		feature: "bulkSend",
		switchbord: "partialEngine",
		respondIo: "growth",
		advantage: false,
	},
	{
		category: "broadcasts",
		feature: "segmentation",
		switchbord: "no",
		respondIo: "growth",
		advantage: false,
	},
	{
		category: "broadcasts",
		feature: "scheduling",
		switchbord: "no",
		respondIo: "growth",
		advantage: false,
	},
	{
		category: "broadcasts",
		feature: "analytics",
		switchbord: "no",
		respondIo: "growth",
		advantage: false,
	},
	{
		category: "automation",
		feature: "journeyBuilder",
		switchbord: "partialDb",
		respondIo: "yes",
		advantage: false,
	},
	{
		category: "automation",
		feature: "routingRules",
		switchbord: "no",
		respondIo: "yes",
		advantage: false,
	},
	{
		category: "automation",
		feature: "aiChatbot",
		switchbord: "no",
		respondIo: "yes",
		advantage: false,
	},
	{
		category: "automation",
		feature: "aiSuggestions",
		switchbord: "no",
		respondIo: "yes",
		advantage: false,
	},
	{
		category: "whatsapp",
		feature: "cloudApi",
		switchbord: "yes",
		respondIo: "yes",
		advantage: false,
	},
	{
		category: "whatsapp",
		feature: "clickToChat",
		switchbord: "no",
		respondIo: "growth",
		advantage: false,
	},
	{
		category: "whatsapp",
		feature: "qrCodes",
		switchbord: "no",
		respondIo: "growth",
		advantage: false,
	},
	{
		category: "whatsapp",
		feature: "callingApi",
		switchbord: "no",
		respondIo: "yes",
		advantage: false,
	},
	{
		category: "developer",
		feature: "outboundWebhooks",
		switchbord: "yes",
		respondIo: "advanced",
		advantage: true,
	},
	{
		category: "developer",
		feature: "inboundWebhooks",
		switchbord: "yes",
		respondIo: "yes",
		advantage: false,
	},
	{
		category: "developer",
		feature: "replayRetry",
		switchbord: "yes",
		respondIo: "advanced",
		advantage: true,
	},
	{
		category: "developer",
		feature: "publicApi",
		switchbord: "partialApi",
		respondIo: "growth",
		advantage: false,
	},
	{
		category: "developer",
		feature: "apiKeys",
		switchbord: "no",
		respondIo: "growth",
		advantage: false,
	},
	{
		category: "developer",
		feature: "docs",
		switchbord: "yes",
		respondIo: "yes",
		advantage: false,
	},
	{
		category: "developer",
		feature: "zapierMake",
		switchbord: "no",
		respondIo: "growth",
		advantage: false,
	},
	{
		category: "developer",
		feature: "crm",
		switchbord: "no",
		respondIo: "growthAdvanced",
		advantage: false,
	},
	{
		category: "workspace",
		feature: "rbac",
		switchbord: "yes",
		respondIo: "yes",
		advantage: false,
	},
	{
		category: "workspace",
		feature: "invites",
		switchbord: "yes",
		respondIo: "yes",
		advantage: false,
	},
	{
		category: "workspace",
		feature: "auditLogs",
		switchbord: "yes",
		respondIo: "yes",
		advantage: false,
	},
	{
		category: "workspace",
		feature: "sso",
		switchbord: "no",
		respondIo: "advanced",
		advantage: false,
	},
	{
		category: "workspace",
		feature: "multipleWorkspaces",
		switchbord: "no",
		respondIo: "advanced",
		advantage: false,
	},
	{
		category: "hosting",
		feature: "openSource",
		switchbord: "yes",
		respondIo: "no",
		advantage: true,
	},
	{
		category: "hosting",
		feature: "selfHosting",
		switchbord: "yes",
		respondIo: "no",
		advantage: true,
	},
	{
		category: "hosting",
		feature: "euResidency",
		switchbord: "yes",
		respondIo: "no",
		advantage: true,
	},
	{
		category: "hosting",
		feature: "gdpr",
		switchbord: "yes",
		respondIo: "yes",
		advantage: false,
	},
	{
		category: "hosting",
		feature: "noSeatLockIn",
		switchbord: "yes",
		respondIo: "no",
		advantage: true,
	},
	{
		category: "pricing",
		feature: "freeTier",
		switchbord: "yes",
		respondIo: "no",
		advantage: true,
	},
	{
		category: "pricing",
		feature: "webhooksEntry",
		switchbord: "yes",
		respondIo: "advanced",
		advantage: true,
	},
	{
		category: "pricing",
		feature: "apiEntry",
		switchbord: "partial",
		respondIo: "growth",
		advantage: false,
	},
	{
		category: "pricing",
		feature: "macBilling",
		switchbord: "no",
		respondIo: "yes",
		advantage: false,
	},
];

const pricingRows = [
	{
		feature: "entry",
		sb: "freeCloud",
		rio: "starter",
		advantage: false,
	},
	{
		feature: "outboundWebhooks",
		sb: "included",
		rio: "advanced",
		advantage: true,
	},
	{
		feature: "restApi",
		sb: "includedProgress",
		rio: "growth",
		advantage: true,
	},
	{
		feature: "broadcasts",
		sb: "includedProgress",
		rio: "growth",
		advantage: false,
	},
	{
		feature: "perSeat",
		sb: "none",
		rio: "seatCost",
		advantage: true,
	},
	{
		feature: "pricingModel",
		sb: "tbdNoMacs",
		rio: "macSeats",
		advantage: false,
	},
	{
		feature: "selfHosting",
		sb: "freeDocker",
		rio: "notAvailable",
		advantage: true,
	},
];

const strengthCards = [
	{
		id: "switchbord",
		icon: "CodeIcon",
		variant: "switchbord",
		items: [
			"openSource",
			"selfHost",
			"euResidency",
			"webhooks",
			"docs",
			"noSeats",
			"roadmap",
		],
	},
	{
		id: "respondio",
		icon: "DollarSignIcon",
		variant: "respondio",
		items: [
			"mature",
			"brands",
			"aiAgents",
			"workflow",
			"crm",
			"mobile",
			"bsp",
			"support",
		],
	},
	{
		id: "choose",
		icon: "ShieldCheckIcon",
		variant: "neutral",
		items: ["chooseSwitchbord", "chooseRespondio"],
	},
];

const honestCards = [
	{
		id: "switchbord",
		items: [
			"source",
			"selfHost",
			"euCloud",
			"webhooks",
			"noSeats",
			"outbox",
			"rbac",
		],
	},
	{
		id: "respondio",
		items: [
			"market",
			"channels",
			"workflow",
			"ai",
			"crm",
			"mobile",
			"support",
			"bsp",
		],
	},
];

const icons = {
	CodeIcon,
	DollarSignIcon,
	ShieldCheckIcon,
} as const;

function Cell({
	value,
	isSwitchbord,
	t,
}: {
	value: CellValue;
	isSwitchbord: boolean;
	t: Awaited<ReturnType<typeof getTranslations>>;
}) {
	if (value === "yes") {
		return (
			<span className="inline-flex items-center gap-1 text-emerald-700 font-medium text-sm">
				<CheckIcon className="size-4 shrink-0" />
				{t("values.yes")}
			</span>
		);
	}
	if (value === "no") {
		return (
			<span className="inline-flex items-center gap-1 text-zinc-400 text-sm">
				<MinusIcon className="size-4 shrink-0" />—
			</span>
		);
	}
	return (
		<span
			className={`text-sm ${isSwitchbord ? "text-amber-700" : "text-zinc-500"}`}
		>
			{t(`values.${value}`)}
		</span>
	);
}

function StrengthCard({
	id,
	icon: Icon,
	items,
	variant,
	t,
}: {
	id: string;
	icon: React.ComponentType<{ className?: string }>;
	items: string[];
	variant: "switchbord" | "respondio" | "neutral";
	t: Awaited<ReturnType<typeof getTranslations>>;
}) {
	const borderColor =
		variant === "switchbord"
			? "border-emerald-500/30"
			: variant === "respondio"
				? "border-zinc-300"
				: "border-zinc-200";
	const iconBg =
		variant === "switchbord"
			? "bg-emerald-50 text-emerald-700"
			: "bg-zinc-100 text-zinc-600";

	return (
		<div
			className={`rounded-xl border ${borderColor} bg-card p-6 shadow-sm flex flex-col gap-4`}
		>
			<div className="flex items-center gap-3">
				<div
					className={`flex size-9 items-center justify-center rounded-lg ${iconBg}`}
				>
					<Icon className="size-5" />
				</div>
				<h3 className="font-semibold text-base">
					{t(`summary.cards.${id}.title`)}
				</h3>
			</div>
			<ul className="space-y-2">
				{items.map((item) => (
					<li
						key={item}
						className="flex items-start gap-2 text-sm text-muted-foreground"
					>
						<span className="mt-0.5 size-1.5 shrink-0 rounded-full bg-zinc-400" />
						{t(`summary.cards.${id}.items.${item}`)}
					</li>
				))}
			</ul>
		</div>
	);
}

const breadcrumbJsonLd: WithContext<BreadcrumbList> = {
	"@context": "https://schema.org",
	"@type": "BreadcrumbList",
	itemListElement: [
		{
			"@type": "ListItem",
			position: 1,
			name: "Home",
			item: "https://switchbord.ai",
		},
		{
			"@type": "ListItem",
			position: 2,
			name: "Compare",
			item: "https://switchbord.ai/compare",
		},
		{
			"@type": "ListItem",
			position: 3,
			name: "Switchbord vs respond.io",
			item: "https://switchbord.ai/compare/respond-io",
		},
	],
};

const Page = async () => {
	const t = await getTranslations("compare.respondIo");
	const categories = [...new Set(rows.map((r) => r.category))];

	return (
		<div className="min-h-screen bg-background text-foreground">
			<JsonLd code={breadcrumbJsonLd} />
			<LandingNav />

			<section className="relative overflow-hidden border-b border-border">
				<div className="pointer-events-none absolute inset-0 bg-mesh-emerald" />
				<div className="relative mx-auto max-w-4xl px-6 pt-16 pb-20 text-center">
					<Badge
						variant="secondary"
						className="mb-5 border border-emerald-500/20 bg-emerald-50 text-emerald-700"
					>
						{t("hero.badge")}
					</Badge>
					<h1 className="font-display text-4xl tracking-tight sm:text-5xl">
						{t("hero.title")}
					</h1>
					<p className="mt-4 text-lg text-muted-foreground max-w-2xl mx-auto">
						{t("hero.subtitle")}
					</p>
					<p className="mt-3 text-sm text-muted-foreground max-w-2xl mx-auto">
						{t("hero.disclaimer")}
					</p>
					<div className="mt-8 flex flex-wrap items-center justify-center gap-3">
						<Button asChild size="lg">
							<a href="https://app.switchbord.ai">
								{t("hero.primaryCta")}
								<ExternalLinkIcon className="size-4" />
							</a>
						</Button>
						<Button asChild size="lg" variant="outline">
							<a href="https://github.com/GBVAI/switchbord">
								{t("hero.secondaryCta")}
								<ArrowRightIcon className="size-4" />
							</a>
						</Button>
					</div>
				</div>
			</section>

			<section className="border-b border-border bg-muted/20">
				<div className="mx-auto max-w-6xl px-6 py-16">
					<h2 className="font-display text-2xl tracking-tight text-center mb-10">
						{t("summary.title")}
					</h2>
					<div className="grid gap-6 md:grid-cols-3">
						{strengthCards.map((card) => (
							<StrengthCard
								key={card.id}
								id={card.id}
								icon={icons[card.icon as keyof typeof icons]}
								variant={card.variant as "switchbord" | "respondio" | "neutral"}
								items={card.items}
								t={t}
							/>
						))}
					</div>
				</div>
			</section>

			<section className="border-b border-border">
				<div className="mx-auto max-w-6xl px-6 py-16">
					<h2 className="font-display text-2xl tracking-tight text-center mb-3">
						{t("features.title")}
					</h2>
					<p className="text-center text-sm text-muted-foreground mb-10">
						{t("features.description")}
					</p>

					<div className="overflow-x-auto rounded-xl border border-border shadow-sm">
						<table className="w-full text-sm">
							<thead>
								<tr className="border-b border-border bg-muted/40">
									<th className="px-4 py-3 text-left font-semibold text-xs uppercase tracking-wider text-muted-foreground w-[200px]">
										{t("features.headers.category")}
									</th>
									<th className="px-4 py-3 text-left font-semibold text-xs uppercase tracking-wider text-muted-foreground">
										{t("features.headers.feature")}
									</th>
									<th className="px-4 py-3 text-left font-semibold w-[220px]">
										<span className="flex items-center gap-2">
											<span className="inline-block size-2 rounded-full bg-emerald-500" />
											Switchbord
										</span>
									</th>
									<th className="px-4 py-3 text-left font-semibold w-[220px]">
										<span className="flex items-center gap-2">
											<span className="inline-block size-2 rounded-full bg-zinc-400" />
											respond.io
										</span>
									</th>
								</tr>
							</thead>
							<tbody>
								{categories.map((category) => {
									const catRows = rows.filter((r) => r.category === category);
									return catRows.map((row, idx) => (
										<tr
											key={`${row.category}-${row.feature}`}
											className={[
												"border-b border-border last:border-0 transition-colors",
												row.advantage
													? "bg-emerald-50/60 hover:bg-emerald-50"
													: "hover:bg-muted/30",
											].join(" ")}
										>
											{idx === 0 ? (
												<td
													rowSpan={catRows.length}
													className="px-4 py-3 align-top font-medium text-xs uppercase tracking-wider text-muted-foreground border-r border-border bg-muted/20 whitespace-nowrap"
												>
													{t(`features.categories.${category}`)}
												</td>
											) : null}
											<td className="px-4 py-3 text-foreground/90">
												{t(`features.rows.${row.feature}`)}
											</td>
											<td className="px-4 py-3">
												<Cell value={row.switchbord} isSwitchbord t={t} />
											</td>
											<td className="px-4 py-3">
												<Cell
													value={row.respondIo}
													isSwitchbord={false}
													t={t}
												/>
											</td>
										</tr>
									));
								})}
							</tbody>
						</table>
					</div>

					<div className="mt-4 flex flex-wrap items-center gap-5 text-xs text-muted-foreground">
						<span className="flex items-center gap-1.5">
							<CheckIcon className="size-3.5 text-emerald-600" />
							{t("legend.shipped")}
						</span>
						<span className="flex items-center gap-1.5">
							<MinusIcon className="size-3.5 text-zinc-400" />
							{t("legend.notAvailable")}
						</span>
						<span className="flex items-center gap-1.5">
							<span className="size-3 rounded-sm bg-emerald-50 border border-emerald-300" />
							{t("legend.advantage")}
						</span>
						<span className="flex items-center gap-1.5">
							<span className="inline-block w-3 border-t border-dashed border-zinc-400" />
							{t("legend.partial")}
						</span>
					</div>
				</div>
			</section>

			<section className="border-b border-border bg-muted/20">
				<div className="mx-auto max-w-4xl px-6 py-16">
					<h2 className="font-display text-2xl tracking-tight text-center mb-3">
						{t("pricing.title")}
					</h2>
					<p className="text-center text-sm text-muted-foreground mb-10 max-w-2xl mx-auto">
						{t("pricing.description")}
					</p>

					<div className="overflow-x-auto rounded-xl border border-border shadow-sm">
						<table className="w-full text-sm">
							<thead>
								<tr className="border-b border-border bg-muted/40">
									<th className="px-4 py-3 text-left font-semibold text-xs uppercase tracking-wider text-muted-foreground">
										{t("features.headers.feature")}
									</th>
									<th className="px-4 py-3 text-left font-semibold">
										Switchbord
									</th>
									<th className="px-4 py-3 text-left font-semibold">
										respond.io
									</th>
								</tr>
							</thead>
							<tbody>
								{pricingRows.map((row) => (
									<tr
										key={row.feature}
										className={[
											"border-b border-border last:border-0 transition-colors",
											row.advantage
												? "bg-emerald-50/60 hover:bg-emerald-50"
												: "hover:bg-muted/30",
										].join(" ")}
									>
										<td className="px-4 py-3 font-medium text-foreground/90">
											{t(`pricing.rows.${row.feature}.feature`)}
										</td>
										<td className="px-4 py-3 text-emerald-700 font-medium text-sm">
											{t(`pricing.values.${row.sb}`)}
										</td>
										<td className="px-4 py-3 text-zinc-500 text-sm">
											{t(`pricing.values.${row.rio}`)}
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>

					<p className="mt-4 text-xs text-muted-foreground text-center">
						{t("pricing.note")}
					</p>
				</div>
			</section>

			<section className="border-b border-border">
				<div className="mx-auto max-w-4xl px-6 py-16">
					<h2 className="font-display text-2xl tracking-tight text-center mb-10">
						{t("honest.title")}
					</h2>
					<div className="grid gap-6 sm:grid-cols-2">
						{honestCards.map((card) => (
							<div
								key={card.id}
								className={
									card.id === "switchbord"
										? "rounded-xl border border-emerald-500/30 bg-emerald-50/40 p-6"
										: "rounded-xl border border-zinc-200 bg-zinc-50/40 p-6"
								}
							>
								<h3
									className={
										card.id === "switchbord"
											? "font-semibold text-emerald-800 mb-3"
											: "font-semibold text-zinc-700 mb-3"
									}
								>
									{t(`honest.cards.${card.id}.title`)}
								</h3>
								<ul
									className={
										card.id === "switchbord"
											? "space-y-2 text-sm text-emerald-900/80"
											: "space-y-2 text-sm text-zinc-600"
									}
								>
									{card.items.map((item) => (
										<li key={item} className="flex items-start gap-2">
											<CheckIcon
												className={
													card.id === "switchbord"
														? "mt-0.5 size-4 shrink-0 text-emerald-600"
														: "mt-0.5 size-4 shrink-0 text-zinc-400"
												}
											/>
											{t(`honest.cards.${card.id}.items.${item}`)}
										</li>
									))}
								</ul>
							</div>
						))}
					</div>
				</div>
			</section>

			<section className="border-b border-border bg-muted/20">
				<div className="mx-auto max-w-4xl px-6 py-16 text-center">
					<div className="flex justify-center mb-4">
						<div className="flex size-12 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
							<WebhookIcon className="size-6" />
						</div>
					</div>
					<h2 className="font-display text-2xl tracking-tight mb-3">
						{t("developer.title")}
					</h2>
					<p className="text-muted-foreground max-w-xl mx-auto text-sm leading-relaxed">
						{t("developer.description")}
					</p>
					<div className="mt-8 flex flex-wrap justify-center gap-4">
						<a
							href="https://docs.switchbord.ai/operations/webhooks"
							className="group inline-flex items-center gap-2 rounded-lg border border-border bg-card px-5 py-3 text-sm font-medium transition-all hover:border-emerald-500/40 hover:shadow-sm"
						>
							<BookOpenIcon className="size-4 text-emerald-600" />
							{t("developer.webhookDocs")}
							<ArrowRightIcon className="size-3.5 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
						</a>
						<a
							href="https://docs.switchbord.ai/development"
							className="group inline-flex items-center gap-2 rounded-lg border border-border bg-card px-5 py-3 text-sm font-medium transition-all hover:border-emerald-500/40 hover:shadow-sm"
						>
							<ServerIcon className="size-4 text-emerald-600" />
							{t("developer.selfHosting")}
							<ArrowRightIcon className="size-3.5 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
						</a>
					</div>
				</div>
			</section>

			<section className="relative overflow-hidden border-b border-border">
				<div className="pointer-events-none absolute inset-0 bg-mesh-emerald opacity-60" />
				<div className="relative mx-auto max-w-3xl px-6 py-20 text-center">
					<Badge
						variant="secondary"
						className="mb-5 border border-emerald-500/20 bg-emerald-50 text-emerald-700"
					>
						{t("cta.badge")}
					</Badge>
					<h2 className="font-display text-3xl tracking-tight sm:text-4xl">
						{t("cta.title")}
					</h2>
					<p className="mt-4 text-lg text-muted-foreground max-w-xl mx-auto">
						{t("cta.description")}
					</p>
					<div className="mt-8 flex flex-wrap items-center justify-center gap-4">
						<Button asChild size="lg">
							<a href="https://app.switchbord.ai">
								{t("cta.primary")}
								<ExternalLinkIcon className="size-4" />
							</a>
						</Button>
						<Button asChild size="lg" variant="outline">
							<a href="https://docs.switchbord.ai/development">
								{t("cta.secondary")}
								<ArrowRightIcon className="size-4" />
							</a>
						</Button>
					</div>
					<p className="mt-6 text-xs text-muted-foreground">
						{t("cta.openSource")}{" "}
						<a
							href="https://github.com/GBVAI/switchbord"
							className="underline underline-offset-2 hover:text-foreground"
						>
							{t("cta.github")}
						</a>
						.
					</p>
				</div>
			</section>

			<footer className="border-t border-border bg-muted/10">
				<div className="mx-auto max-w-6xl px-6 py-6 text-center text-xs text-muted-foreground">
					<p>{t("footer.note")}</p>
				</div>
			</footer>
		</div>
	);
};

export default Page;
