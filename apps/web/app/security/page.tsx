import type { Metadata } from "next";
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
import Link from "next/link";
import type { Route } from "next";
import { LandingNav } from "@/components/landing-nav";
import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";

export const metadata: Metadata = {
	title: "Security | Switchbord",
	description:
		"Enterprise-grade security built into every layer of Switchbord. Open source, EU data residency, AES-256 encryption, GDPR compliance, and more.",
};

const trustCards = [
	{
		icon: ShieldCheckIcon,
		title: "Open Source (AGPLv3)",
		description:
			"Every line of code is public and auditable. No black boxes, no hidden logic. Licensed under AGPLv3 — fork it, inspect it, contribute back.",
		href: "https://github.com/GBVAI/switchbord",
		linkLabel: "View on GitHub",
	},
	{
		icon: LockIcon,
		title: "Encryption in Transit & at Rest",
		description:
			"All data in transit is protected with TLS 1.3. Data at rest is encrypted with AES-256. Your messages and credentials are never stored in plain text.",
		href: null,
		linkLabel: null,
	},
	{
		icon: GlobeIcon,
		title: "EU Data Residency",
		description:
			"Our cloud is hosted in Italy via the Supabase EU region. Your data stays within European borders at all times — no cross-Atlantic transfers.",
		href: null,
		linkLabel: null,
	},
	{
		icon: FileCheckIcon,
		title: "GDPR Compliance",
		description:
			"Built-in consent management, an immutable opt-out ledger, and configurable data retention controls. Designed for compliance from day one.",
		href: null,
		linkLabel: null,
	},
	{
		icon: UsersIcon,
		title: "Workspace Isolation",
		description:
			"Full multi-tenant isolation enforced at the database level. Each workspace operates in its own silo — no data ever leaks across tenants.",
		href: null,
		linkLabel: null,
	},
	{
		icon: KeyRoundIcon,
		title: "Secrets Vault",
		description:
			"WhatsApp Cloud API tokens and AI provider credentials are stored exclusively in an encrypted Supabase Vault — never in plain columns or logs.",
		href: null,
		linkLabel: null,
	},
];

const SecurityPage = () => (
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
						Security &amp; Trust
					</Badge>

					<h1 className="text-4xl font-bold tracking-tight sm:text-5xl lg:text-6xl">
						Security at Switchbord
					</h1>

					<p className="mt-5 text-lg text-muted-foreground">
						Enterprise-grade security isn't an add-on — it's built into every
						layer of the platform. From open-source transparency and end-to-end
						encryption to EU-only data residency and GDPR controls, you stay in
						full control of your data.
					</p>

					<div className="mt-8 flex flex-wrap items-center justify-center gap-3">
						<Button asChild size="lg">
							<a href="https://docs.switchbord.ai">
								<BookOpenIcon />
								Read the docs
							</a>
						</Button>
						<Button asChild size="lg" variant="outline">
							<a href="mailto:security@switchbord.ai">
								<MailIcon />
								Contact security team
							</a>
						</Button>
					</div>

					<div className="mt-8 flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-xs text-muted-foreground">
						<span className="flex items-center gap-1.5">
							<span className="size-1.5 rounded-full bg-emerald-500" />
							AGPLv3 licensed
						</span>
						<span className="flex items-center gap-1.5">
							<span className="size-1.5 rounded-full bg-emerald-500" />
							EU-hosted (Italy)
						</span>
						<span className="flex items-center gap-1.5">
							<span className="size-1.5 rounded-full bg-emerald-500" />
							GDPR-ready
						</span>
						<span className="flex items-center gap-1.5">
							<span className="size-1.5 rounded-full bg-emerald-500" />
							AES-256 + TLS 1.3
						</span>
					</div>
				</div>
			</div>
		</section>

		{/* Trust Signal Cards */}
		<section className="border-b border-border">
			<div className="mx-auto max-w-6xl px-6 py-24">
				<div className="mb-12 text-center">
					<h2 className="text-3xl font-semibold tracking-tight">
						Security fundamentals
					</h2>
					<p className="mt-3 text-muted-foreground">
						Six pillars that keep your data — and your customers' data — safe.
					</p>
				</div>

				<div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
					{trustCards.map((card) => (
						<div
							key={card.title}
							className="group flex flex-col rounded-lg border border-border bg-card/80 p-5 transition-all duration-200 hover:-translate-y-0.5 hover:border-emerald-500/40 hover:shadow-md"
						>
							<div className="flex size-10 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700 transition-transform group-hover:scale-105">
								<card.icon className="size-5" />
							</div>
							<h3 className="mt-4 text-base font-semibold">{card.title}</h3>
							<p className="mt-2 flex-1 text-sm text-muted-foreground">
								{card.description}
							</p>
							{card.href && card.linkLabel && (
								<a
									href={card.href}
									className="mt-4 flex items-center gap-1 text-sm font-medium text-emerald-700 transition-all group-hover:gap-2"
									target="_blank"
									rel="noopener noreferrer"
								>
									{card.linkLabel}{" "}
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
							Audit &amp; Monitoring
						</Badge>
						<h2 className="text-3xl font-semibold tracking-tight">
							Tamper-evident audit trails
						</h2>
						<p className="mt-4 text-muted-foreground">
							Every significant action in Switchbord — consent changes, message
							sends, credential updates, and workspace configuration edits — is
							written to an append-only audit log.
						</p>
						<p className="mt-3 text-muted-foreground">
							Logs are structured, timestamped, and tied to authenticated
							identities. This means you always know who did what, and when —
							making compliance reviews and incident investigations
							straightforward.
						</p>
						<div className="mt-6">
							<a
								href="https://docs.switchbord.ai"
								className="inline-flex items-center gap-1.5 text-sm font-medium text-emerald-700 hover:gap-2.5 transition-all"
							>
								Read audit log documentation
								<ArrowRightIcon className="size-3.5" />
							</a>
						</div>
					</div>

					<div className="space-y-3">
						{[
							{
								icon: ScrollTextIcon,
								label: "Append-only logs",
								detail: "Every action is recorded and cannot be modified or deleted.",
							},
							{
								icon: DatabaseIcon,
								label: "Structured + timestamped",
								detail:
									"JSON-formatted entries with actor identity, resource, and timestamp.",
							},
							{
								icon: ShieldCheckIcon,
								label: "Identity-linked",
								detail:
									"All entries are tied to an authenticated workspace member or system actor.",
							},
							{
								icon: BookOpenIcon,
								label: "Compliance-ready export",
								detail:
									"Filter and export logs for regulatory reviews and incident reports.",
							},
						].map((item) => (
							<div
								key={item.label}
								className="flex items-start gap-3 rounded-lg border border-border bg-card/80 p-4"
							>
								<div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-emerald-50 text-emerald-700">
									<item.icon className="size-4" />
								</div>
								<div>
									<p className="text-sm font-medium">{item.label}</p>
									<p className="mt-0.5 text-xs text-muted-foreground">
										{item.detail}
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
						Responsible Disclosure
					</Badge>
					<h2 className="text-3xl font-semibold tracking-tight">
						Found a vulnerability?
					</h2>
					<p className="mt-4 text-muted-foreground">
						We take security reports seriously. If you've discovered a potential
						vulnerability in Switchbord — whether in the open-source code or the
						hosted platform — please reach out to us privately before public
						disclosure. We'll investigate promptly and coordinate a fix.
					</p>
					<p className="mt-3 text-muted-foreground">
						We don't operate a formal bug bounty programme yet, but we deeply
						appreciate responsible researchers and will acknowledge your
						contribution publicly if you'd like.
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
						Please include a clear description, reproduction steps, and any
						relevant environment details.
					</p>
				</div>
			</div>
		</section>

		{/* CTA */}
		<section className="border-b border-border bg-muted/20">
			<div className="mx-auto max-w-6xl px-6 py-24">
				<div className="mx-auto max-w-2xl text-center">
					<h2 className="text-3xl font-semibold tracking-tight">
						Want to dig deeper?
					</h2>
					<p className="mt-4 text-muted-foreground">
						Browse the technical documentation for full details on encryption,
						data handling, and self-hosting security — or get in touch with the
						team directly.
					</p>
					<div className="mt-8 flex flex-wrap items-center justify-center gap-3">
						<Button asChild size="lg">
							<a href="https://docs.switchbord.ai">
								<BookOpenIcon />
								Read our docs
							</a>
						</Button>
						<Button asChild size="lg" variant="outline">
							<a href="mailto:security@switchbord.ai">
								<MailIcon />
								Contact us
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
					{/* Col 1 — Wordmark + tagline */}
					<div>
						<div className="flex items-center gap-2">
							<span className="text-base font-semibold tracking-tight">
								switchbord
							</span>
						</div>
						<p className="mt-3 max-w-xs text-sm text-muted-foreground">
							The open-source WhatsApp operations platform. Self-host or run on
							our GDPR-compliant EU cloud.
						</p>
					</div>

					{/* Col 2 — Product */}
					<div>
						<h4 className="mb-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
							Product
						</h4>
						<ul className="space-y-2 text-sm">
							<li>
								<a
									href="https://app.switchbord.ai/inbox"
									className="text-muted-foreground transition-colors hover:text-foreground"
								>
									Inbox
								</a>
							</li>
							<li>
								<a
									href="https://app.switchbord.ai/templates"
									className="text-muted-foreground transition-colors hover:text-foreground"
								>
									Templates
								</a>
							</li>
							<li>
								<a
									href="https://app.switchbord.ai/broadcasts"
									className="text-muted-foreground transition-colors hover:text-foreground"
								>
									Broadcasts
								</a>
							</li>
						</ul>
					</div>

					{/* Col 3 — Developers */}
					<div>
						<h4 className="mb-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
							Developers
						</h4>
						<ul className="space-y-2 text-sm">
							<li>
								<a
									href="https://docs.switchbord.ai"
									className="text-muted-foreground transition-colors hover:text-foreground"
								>
									Docs
								</a>
							</li>
							<li>
								<a
									href="https://docs.switchbord.ai/api"
									className="text-muted-foreground transition-colors hover:text-foreground"
								>
									API Reference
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
							Company
						</h4>
						<ul className="space-y-2 text-sm">
							<li>
								<Link
									href={"/" as Route}
									className="text-muted-foreground transition-colors hover:text-foreground"
								>
									Home
								</Link>
							</li>
							<li>
								<Link
									href={"/changelog" as Route}
									className="text-muted-foreground transition-colors hover:text-foreground"
								>
									Changelog
								</Link>
							</li>
							<li>
								<Link
									href={"/security" as Route}
									className="font-medium text-emerald-700 transition-colors hover:text-emerald-800"
								>
									Security
								</Link>
							</li>
							<li>
								<Link
									href={"/legal/privacy" as Route}
									className="text-muted-foreground transition-colors hover:text-foreground"
								>
									Privacy Policy
								</Link>
							</li>
						</ul>
					</div>
				</div>

				<div className="mt-10 flex flex-col items-start justify-between gap-3 border-t border-border pt-6 text-xs text-muted-foreground sm:flex-row sm:items-center">
					<span>
						© {new Date().getFullYear()} Switchbord · AGPLv3 licensed
					</span>
					<span>Made with care in Italy 🇮🇹</span>
				</div>
			</div>
		</footer>
	</div>
);

export default SecurityPage;
