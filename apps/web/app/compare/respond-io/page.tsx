import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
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
import type React from "react";
import { LandingNav } from "@/components/landing-nav";

export const metadata: Metadata = {
	title: "Switchbord vs respond.io — Feature Comparison",
	description:
		"Side-by-side feature comparison of Switchbord and respond.io. Open source, EU-hosted, developer-first WhatsApp operations vs. a closed-source SaaS platform.",
};

// ── Types ──────────────────────────────────────────────────────────────────

type CellValue = "yes" | "no" | "partial" | string;

interface FeatureRow {
	category: string;
	feature: string;
	switchbord: CellValue;
	respondIo: CellValue;
	/** highlight this row because Switchbord has a clear advantage */
	advantage?: boolean;
}

// ── Feature table data ─────────────────────────────────────────────────────
// Sources: planning/COMPETITIVE_FEATURE_MATRIX.md + planning/RESPOND_IO_FEATURE_CATALOGUE.md

const rows: FeatureRow[] = [
	// INBOX & MESSAGING
	{
		category: "Inbox",
		feature: "Team inbox (shared)",
		switchbord: "yes",
		respondIo: "yes",
	},
	{
		category: "Inbox",
		feature: "Conversation assignment",
		switchbord: "yes",
		respondIo: "yes",
	},
	{
		category: "Inbox",
		feature: "Open / resolved status",
		switchbord: "yes",
		respondIo: "yes",
	},
	{
		category: "Inbox",
		feature: "Internal notes",
		switchbord: "yes",
		respondIo: "yes",
	},
	{
		category: "Inbox",
		feature: "Contact tags & labels",
		switchbord: "yes",
		respondIo: "yes",
	},
	{
		category: "Inbox",
		feature: "Service window enforcement (24h)",
		switchbord: "yes",
		respondIo: "yes",
	},
	{
		category: "Inbox",
		feature: "Rich media messages (image / video / doc)",
		switchbord: "Partial — type defs; send in progress",
		respondIo: "yes",
	},
	{
		category: "Inbox",
		feature: "Interactive messages (buttons / lists)",
		switchbord: "Partial — schema exists; send in progress",
		respondIo: "yes",
	},
	{
		category: "Inbox",
		feature: "Mobile app (iOS / Android)",
		switchbord: "no",
		respondIo: "yes",
	},
	// TEMPLATES
	{
		category: "Templates",
		feature: "Template CRUD + Meta sync",
		switchbord: "yes",
		respondIo: "yes",
	},
	{
		category: "Templates",
		feature: "Template send validation",
		switchbord: "yes",
		respondIo: "yes",
	},
	{
		category: "Templates",
		feature: "Rich media templates (carousel / video)",
		switchbord: "no",
		respondIo: "In progress",
	},
	// BROADCASTS
	{
		category: "Broadcasts",
		feature: "Broadcast send (bulk templates)",
		switchbord: "Partial — schema + stub; engine in progress",
		respondIo: "Growth+ ($159/mo)",
	},
	{
		category: "Broadcasts",
		feature: "Audience segmentation",
		switchbord: "no",
		respondIo: "Growth+ ($159/mo)",
	},
	{
		category: "Broadcasts",
		feature: "Broadcast scheduling",
		switchbord: "no",
		respondIo: "Growth+ ($159/mo)",
	},
	{
		category: "Broadcasts",
		feature: "Broadcast delivery / read analytics",
		switchbord: "no",
		respondIo: "Growth+ ($159/mo)",
	},
	// AUTOMATION
	{
		category: "Automation",
		feature: "Journey / workflow builder (visual)",
		switchbord: "Partial — DB schema + stub",
		respondIo: "yes",
	},
	{
		category: "Automation",
		feature: "Auto-assignment / routing rules",
		switchbord: "no",
		respondIo: "yes",
	},
	{
		category: "Automation",
		feature: "AI chatbot / agent",
		switchbord: "no",
		respondIo: "yes",
	},
	{
		category: "Automation",
		feature: "AI reply suggestions",
		switchbord: "no",
		respondIo: "yes",
	},
	// WHATSAPP-SPECIFIC
	{
		category: "WhatsApp",
		feature: "WhatsApp Business API (Cloud API)",
		switchbord: "yes",
		respondIo: "yes",
	},
	{
		category: "WhatsApp",
		feature: "Click-to-chat links",
		switchbord: "no",
		respondIo: "Growth+ ($159/mo)",
	},
	{
		category: "WhatsApp",
		feature: "QR code generation",
		switchbord: "no",
		respondIo: "Growth+ ($159/mo)",
	},
	{
		category: "WhatsApp",
		feature: "WhatsApp Business Calling API (VoIP)",
		switchbord: "no",
		respondIo: "yes",
	},
	// API & DEVELOPER
	{
		category: "API & Developer",
		feature: "Outbound webhooks (Svix, push events)",
		switchbord: "yes",
		respondIo: "Advanced+ ($279/mo)",
		advantage: true,
	},
	{
		category: "API & Developer",
		feature: "Inbound webhooks (Meta)",
		switchbord: "yes",
		respondIo: "yes",
	},
	{
		category: "API & Developer",
		feature: "Webhook replay & retry",
		switchbord: "yes",
		respondIo: "Advanced+ ($279/mo)",
		advantage: true,
	},
	{
		category: "API & Developer",
		feature: "Public REST API",
		switchbord: "Partial — internal only; public API in progress",
		respondIo: "Growth+ ($159/mo)",
	},
	{
		category: "API & Developer",
		feature: "API key management",
		switchbord: "no",
		respondIo: "Growth+ ($159/mo)",
	},
	{
		category: "API & Developer",
		feature: "Developer documentation",
		switchbord: "yes",
		respondIo: "yes",
	},
	{
		category: "API & Developer",
		feature: "Zapier / Make connectors",
		switchbord: "no",
		respondIo: "Growth+ ($159/mo)",
	},
	{
		category: "API & Developer",
		feature: "CRM integrations (HubSpot / Salesforce)",
		switchbord: "no",
		respondIo: "Growth+ / Advanced+",
	},
	// WORKSPACE / TEAM
	{
		category: "Workspace",
		feature: "Role-based access control (6 roles)",
		switchbord: "yes",
		respondIo: "yes",
	},
	{
		category: "Workspace",
		feature: "Workspace invites",
		switchbord: "yes",
		respondIo: "yes",
	},
	{
		category: "Workspace",
		feature: "Audit logs",
		switchbord: "yes",
		respondIo: "yes",
	},
	{
		category: "Workspace",
		feature: "SSO / SAML",
		switchbord: "no",
		respondIo: "Advanced+ ($279/mo)",
	},
	{
		category: "Workspace",
		feature: "Multiple workspaces",
		switchbord: "no",
		respondIo: "Advanced+ ($279/mo)",
	},
	// HOSTING & COMPLIANCE
	{
		category: "Hosting & Compliance",
		feature: "Open source (AGPL-3.0)",
		switchbord: "yes",
		respondIo: "no",
		advantage: true,
	},
	{
		category: "Hosting & Compliance",
		feature: "Self-hosting (Docker)",
		switchbord: "yes",
		respondIo: "no",
		advantage: true,
	},
	{
		category: "Hosting & Compliance",
		feature: "EU data residency (Italian-hosted cloud)",
		switchbord: "yes",
		respondIo: "no",
		advantage: true,
	},
	{
		category: "Hosting & Compliance",
		feature: "GDPR compliance",
		switchbord: "yes",
		respondIo: "yes",
	},
	{
		category: "Hosting & Compliance",
		feature: "No per-seat pricing lock-in",
		switchbord: "yes",
		respondIo: "no",
		advantage: true,
	},
	// PRICING
	{
		category: "Pricing",
		feature: "Free / open-source tier",
		switchbord: "yes",
		respondIo: "no",
		advantage: true,
	},
	{
		category: "Pricing",
		feature: "Webhooks included from entry tier",
		switchbord: "yes",
		respondIo: "Advanced+ ($279/mo)",
		advantage: true,
	},
	{
		category: "Pricing",
		feature: "API access included from entry tier",
		switchbord: "Partial",
		respondIo: "Growth+ ($159/mo)",
	},
	{
		category: "Pricing",
		feature: "Monthly Active Contact (MAC) billing",
		switchbord: "no",
		respondIo: "yes",
	},
];

// ── Cell renderer ──────────────────────────────────────────────────────────

function Cell({
	value,
	isSwitchbord,
	advantage: _advantage,
}: {
	value: CellValue;
	isSwitchbord: boolean;
	advantage?: boolean;
}) {
	if (value === "yes") {
		return (
			<span className="inline-flex items-center gap-1 text-emerald-700 font-medium text-sm">
				<CheckIcon className="size-4 shrink-0" />
				Yes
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
	// Partial or descriptive text
	return (
		<span
			className={`text-sm ${isSwitchbord ? "text-amber-700" : "text-zinc-500"}`}
		>
			{value}
		</span>
	);
}

// ── Strength card ──────────────────────────────────────────────────────────

function StrengthCard({
	title,
	icon: Icon,
	items,
	variant,
}: {
	title: string;
	icon: React.ComponentType<{ className?: string }>;
	items: string[];
	variant: "switchbord" | "respondio" | "neutral";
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
				<h3 className="font-semibold text-base">{title}</h3>
			</div>
			<ul className="space-y-2">
				{items.map((item) => (
					<li
						key={item}
						className="flex items-start gap-2 text-sm text-muted-foreground"
					>
						<span className="mt-0.5 size-1.5 shrink-0 rounded-full bg-zinc-400" />
						{item}
					</li>
				))}
			</ul>
		</div>
	);
}

// ── Page ───────────────────────────────────────────────────────────────────

const Page = () => {
	// Group rows by category for the table
	const categories = [...new Set(rows.map((r) => r.category))];

	return (
		<div className="min-h-screen bg-background text-foreground">
			<LandingNav />

			{/* ── Hero ── */}
			<section className="relative overflow-hidden border-b border-border">
				<div className="pointer-events-none absolute inset-0 bg-mesh-emerald" />
				<div className="relative mx-auto max-w-4xl px-6 pt-16 pb-20 text-center">
					<Badge
						variant="secondary"
						className="mb-5 border border-emerald-500/20 bg-emerald-50 text-emerald-700"
					>
						Feature Comparison
					</Badge>
					<h1 className="text-4xl font-bold tracking-tight sm:text-5xl">
						Switchbord vs respond.io
					</h1>
					<p className="mt-4 text-lg text-muted-foreground max-w-2xl mx-auto">
						Open source, EU-hosted, developer-first.
					</p>
					<p className="mt-3 text-sm text-muted-foreground max-w-2xl mx-auto">
						This page is a factual, data-driven comparison based on publicly
						available information. respond.io is a well-established platform
						with a broader feature set; Switchbord takes a different approach —
						open source, self-hostable, and webhook-first.
					</p>
					<div className="mt-8 flex flex-wrap items-center justify-center gap-3">
						<Button asChild size="lg">
							<a href="https://app.switchbord.ai">
								Try Switchbord free
								<ExternalLinkIcon className="size-4" />
							</a>
						</Button>
						<Button asChild size="lg" variant="outline">
							<a href="https://github.com/GBVAI/switchbord">
								View source on GitHub
								<ArrowRightIcon className="size-4" />
							</a>
						</Button>
					</div>
				</div>
			</section>

			{/* ── Summary boxes ── */}
			<section className="border-b border-border bg-muted/20">
				<div className="mx-auto max-w-6xl px-6 py-16">
					<h2 className="text-2xl font-semibold tracking-tight text-center mb-10">
						How they compare at a glance
					</h2>
					<div className="grid gap-6 md:grid-cols-3">
						<StrengthCard
							title="Switchbord strengths"
							icon={CodeIcon}
							variant="switchbord"
							items={[
								"AGPL-3.0 open source — audit every line of code",
								"Self-host on your own infrastructure (Docker)",
								"EU data residency — Italian-hosted managed cloud",
								"Webhook-first architecture with Svix (replay & retry included)",
								"Developer docs and typed REST API",
								"No per-seat pricing — bring your whole team",
								"Transparent roadmap and public issue tracker",
							]}
						/>
						<StrengthCard
							title="respond.io strengths"
							icon={DollarSignIcon}
							variant="respondio"
							items={[
								"Mature omnichannel platform (14+ channels)",
								"10,000+ brands including Fortune 500 customers",
								"Built-in AI agents (chat + voice)",
								"Visual no-code workflow builder",
								"Native CRM integrations (HubSpot, Salesforce)",
								"Mobile apps (iOS and Android)",
								"WhatsApp BSP — direct Meta partnership",
								"24/7 customer support and onboarding program",
							]}
						/>
						<StrengthCard
							title="When to choose each"
							icon={ShieldCheckIcon}
							variant="neutral"
							items={[
								"Choose Switchbord if: data sovereignty matters, you want to self-host, your team is developer-led, or you need webhooks without paying $279/mo",
								"Choose respond.io if: you need an established omnichannel platform today, require native CRM/AI integrations out of the box, or want a mobile app for field agents",
							]}
						/>
					</div>
				</div>
			</section>

			{/* ── Feature comparison table ── */}
			<section className="border-b border-border">
				<div className="mx-auto max-w-6xl px-6 py-16">
					<h2 className="text-2xl font-semibold tracking-tight text-center mb-3">
						Feature-by-feature comparison
					</h2>
					<p className="text-center text-sm text-muted-foreground mb-10">
						Rows highlighted in green indicate a Switchbord advantage. Pricing
						tiers shown for respond.io are from their published plans (April
						2026).
					</p>

					<div className="overflow-x-auto rounded-xl border border-border shadow-sm">
						<table className="w-full text-sm">
							<thead>
								<tr className="border-b border-border bg-muted/40">
									<th className="px-4 py-3 text-left font-semibold text-xs uppercase tracking-wider text-muted-foreground w-[200px]">
										Category
									</th>
									<th className="px-4 py-3 text-left font-semibold text-xs uppercase tracking-wider text-muted-foreground">
										Feature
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
											{/* Category label — only render on first row of each group */}
											{idx === 0 ? (
												<td
													rowSpan={catRows.length}
													className="px-4 py-3 align-top font-medium text-xs uppercase tracking-wider text-muted-foreground border-r border-border bg-muted/20 whitespace-nowrap"
												>
													{category}
												</td>
											) : null}
											<td className="px-4 py-3 text-foreground/90">
												{row.feature}
											</td>
											<td className="px-4 py-3">
												<Cell
													value={row.switchbord}
													isSwitchbord
													advantage={row.advantage}
												/>
											</td>
											<td className="px-4 py-3">
												<Cell value={row.respondIo} isSwitchbord={false} />
											</td>
										</tr>
									));
								})}
							</tbody>
						</table>
					</div>

					{/* Legend */}
					<div className="mt-4 flex flex-wrap items-center gap-5 text-xs text-muted-foreground">
						<span className="flex items-center gap-1.5">
							<CheckIcon className="size-3.5 text-emerald-600" />
							Shipped and available
						</span>
						<span className="flex items-center gap-1.5">
							<MinusIcon className="size-3.5 text-zinc-400" />
							Not available
						</span>
						<span className="flex items-center gap-1.5">
							<span className="size-3 rounded-sm bg-emerald-50 border border-emerald-300" />
							Switchbord advantage
						</span>
						<span className="flex items-center gap-1.5">
							<span className="inline-block w-3 border-t border-dashed border-zinc-400" />
							Partial / in progress
						</span>
					</div>
				</div>
			</section>

			{/* ── Pricing context ── */}
			<section className="border-b border-border bg-muted/20">
				<div className="mx-auto max-w-4xl px-6 py-16">
					<h2 className="text-2xl font-semibold tracking-tight text-center mb-3">
						Pricing model differences
					</h2>
					<p className="text-center text-sm text-muted-foreground mb-10 max-w-2xl mx-auto">
						respond.io charges per Monthly Active Contact (MAC) plus per-seat
						fees, with key developer features gated behind higher tiers.
					</p>

					<div className="overflow-x-auto rounded-xl border border-border shadow-sm">
						<table className="w-full text-sm">
							<thead>
								<tr className="border-b border-border bg-muted/40">
									<th className="px-4 py-3 text-left font-semibold text-xs uppercase tracking-wider text-muted-foreground">
										Feature
									</th>
									<th className="px-4 py-3 text-left font-semibold">
										<span className="flex items-center gap-2">
											<span className="inline-block size-2 rounded-full bg-emerald-500" />
											Switchbord
										</span>
									</th>
									<th className="px-4 py-3 text-left font-semibold">
										<span className="flex items-center gap-2">
											<span className="inline-block size-2 rounded-full bg-zinc-400" />
											respond.io
										</span>
									</th>
								</tr>
							</thead>
							<tbody>
								{[
									{
										feature: "Entry price",
										sb: "Free (self-host or managed cloud)",
										rio: "$79/mo (Starter)",
									},
									{
										feature: "Outbound webhooks",
										sb: "Included",
										rio: "$279/mo (Advanced+)",
										advantage: true,
									},
									{
										feature: "REST API access",
										sb: "Included (in progress)",
										rio: "$159/mo (Growth+)",
										advantage: true,
									},
									{
										feature: "Broadcasts",
										sb: "Included (in progress)",
										rio: "$159/mo (Growth+)",
									},
									{
										feature: "Per-seat cost",
										sb: "None",
										rio: "$12–$24/mo per additional user",
										advantage: true,
									},
									{
										feature: "Pricing model",
										sb: "TBD — no MACs",
										rio: "MACs + per-user seats",
									},
									{
										feature: "Self-hosting",
										sb: "Free — Docker Compose",
										rio: "Not available",
										advantage: true,
									},
								].map((row) => (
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
											{row.feature}
										</td>
										<td className="px-4 py-3 text-emerald-700 font-medium text-sm">
											{row.sb}
										</td>
										<td className="px-4 py-3 text-zinc-500 text-sm">
											{row.rio}
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>

					<p className="mt-4 text-xs text-muted-foreground text-center">
						respond.io pricing sourced from their public website (April 2026).
						Switchbord pricing model is not yet finalised; self-hosting remains
						free.
					</p>
				</div>
			</section>

			{/* ── Honest assessment ── */}
			<section className="border-b border-border">
				<div className="mx-auto max-w-4xl px-6 py-16">
					<h2 className="text-2xl font-semibold tracking-tight text-center mb-10">
						An honest assessment
					</h2>
					<div className="grid gap-6 sm:grid-cols-2">
						<div className="rounded-xl border border-emerald-500/30 bg-emerald-50/40 p-6">
							<h3 className="font-semibold text-emerald-800 mb-3">
								Where Switchbord leads today
							</h3>
							<ul className="space-y-2 text-sm text-emerald-900/80">
								{[
									"Full source code available under AGPL-3.0 — no black boxes",
									"Self-host on any infrastructure; your data never leaves your environment",
									"EU-hosted managed cloud with data residency in Italy",
									"Webhooks with replay and retry are included on every plan, not gated at $279/mo",
									"No per-seat fees — your whole team can use the inbox",
									"Durable outbox queue with exponential back-off — messages are never silently dropped",
									"Role-based access with 6 distinct roles and full audit logging",
								].map((item) => (
									<li key={item} className="flex items-start gap-2">
										<CheckIcon className="mt-0.5 size-4 shrink-0 text-emerald-600" />
										{item}
									</li>
								))}
							</ul>
						</div>
						<div className="rounded-xl border border-zinc-200 bg-zinc-50/40 p-6">
							<h3 className="font-semibold text-zinc-700 mb-3">
								Where respond.io leads today
							</h3>
							<ul className="space-y-2 text-sm text-zinc-600">
								{[
									"8+ years in market with 10,000+ brands including Toyota, McDonald's, and Hertz",
									"14+ messaging channels (Instagram, Telegram, SMS, email, VoIP, and more)",
									"Fully shipped visual workflow builder and no-code automation",
									"Built-in AI agents for both chat and voice calls",
									"Native HubSpot and Salesforce integrations",
									"iOS and Android mobile apps for field teams",
									"24/7 human support and a structured onboarding program",
									"WhatsApp BSP status with no markup on Meta fees",
								].map((item) => (
									<li key={item} className="flex items-start gap-2">
										<CheckIcon className="mt-0.5 size-4 shrink-0 text-zinc-400" />
										{item}
									</li>
								))}
							</ul>
						</div>
					</div>
				</div>
			</section>

			{/* ── Developer callout ── */}
			<section className="border-b border-border bg-muted/20">
				<div className="mx-auto max-w-4xl px-6 py-16 text-center">
					<div className="flex justify-center mb-4">
						<div className="flex size-12 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
							<WebhookIcon className="size-6" />
						</div>
					</div>
					<h2 className="text-2xl font-semibold tracking-tight mb-3">
						Built for developers first
					</h2>
					<p className="text-muted-foreground max-w-xl mx-auto text-sm leading-relaxed">
						respond.io gates webhook delivery behind their $279/mo Advanced
						plan. Switchbord ships outbound webhooks with full Svix replay and
						retry on every tier — because developer integrations should not
						require an enterprise budget.
					</p>
					<div className="mt-8 flex flex-wrap justify-center gap-4">
						<a
							href="https://docs.switchbord.ai/operations/webhooks"
							className="group inline-flex items-center gap-2 rounded-lg border border-border bg-card px-5 py-3 text-sm font-medium transition-all hover:border-emerald-500/40 hover:shadow-sm"
						>
							<BookOpenIcon className="size-4 text-emerald-600" />
							Webhook docs
							<ArrowRightIcon className="size-3.5 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
						</a>
						<a
							href="https://docs.switchbord.ai/development"
							className="group inline-flex items-center gap-2 rounded-lg border border-border bg-card px-5 py-3 text-sm font-medium transition-all hover:border-emerald-500/40 hover:shadow-sm"
						>
							<ServerIcon className="size-4 text-emerald-600" />
							Self-hosting guide
							<ArrowRightIcon className="size-3.5 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
						</a>
					</div>
				</div>
			</section>

			{/* ── CTA ── */}
			<section className="relative overflow-hidden border-b border-border">
				<div className="pointer-events-none absolute inset-0 bg-mesh-emerald opacity-60" />
				<div className="relative mx-auto max-w-3xl px-6 py-20 text-center">
					<Badge
						variant="secondary"
						className="mb-5 border border-emerald-500/20 bg-emerald-50 text-emerald-700"
					>
						Get started today
					</Badge>
					<h2 className="text-3xl font-bold tracking-tight sm:text-4xl">
						Try Switchbord free
					</h2>
					<p className="mt-4 text-lg text-muted-foreground max-w-xl mx-auto">
						Self-host with Docker, or sign up for the EU-hosted managed cloud.
						No credit card required.
					</p>
					<div className="mt-8 flex flex-wrap items-center justify-center gap-4">
						<Button asChild size="lg">
							<a href="https://app.switchbord.ai">
								Start free
								<ExternalLinkIcon className="size-4" />
							</a>
						</Button>
						<Button asChild size="lg" variant="outline">
							<a href="https://docs.switchbord.ai/development">
								Self-host with Docker
								<ArrowRightIcon className="size-4" />
							</a>
						</Button>
					</div>
					<p className="mt-6 text-xs text-muted-foreground">
						Open source under AGPL-3.0.{" "}
						<a
							href="https://github.com/GBVAI/switchbord"
							className="underline underline-offset-2 hover:text-foreground"
						>
							View on GitHub
						</a>
						.
					</p>
				</div>
			</section>

			{/* ── Footer note ── */}
			<footer className="border-t border-border bg-muted/10">
				<div className="mx-auto max-w-6xl px-6 py-6 text-center text-xs text-muted-foreground">
					<p>
						Comparison data sourced from respond.io public website, pricing
						pages, and Switchbord internal feature matrix (April 2026). All
						trademarks belong to their respective owners. This page is not
						affiliated with or endorsed by respond.io. Respond.io features and
						pricing may have changed since publication.
					</p>
				</div>
			</footer>
		</div>
	);
};

export default Page;
