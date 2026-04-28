"use client";

import { Button } from "@repo/design-system/components/ui/button";
import {
	NavigationMenu,
	NavigationMenuContent,
	NavigationMenuItem,
	NavigationMenuLink,
	NavigationMenuList,
	NavigationMenuTrigger,
} from "@repo/design-system/components/ui/navigation-menu";
import {
	ArrowRightLeft,
	BarChart3,
	BellRing,
	BookOpen,
	Bot,
	CalendarCheck,
	CalendarDays,
	ChartNetwork,
	Clock,
	FileText,
	FlaskConical,
	FolderTree,
	GitFork,
	HeartHandshake,
	History,
	Inbox,
	Library,
	MessageCircle,
	MessageSquare,
	MessagesSquare,
	PartyPopper,
	RefreshCw,
	SendHorizontal,
	ShieldCheck,
	ShoppingBag,
	ShoppingCart,
	Sparkles,
	Star,
	Tag,
	Target,
	TreeDeciduous,
	Users,
	Wand2,
	Webhook,
} from "lucide-react";
import { LanguagePicker } from "./language-picker";

type MenuFeature = {
	name: string;
	href: string;
	icon: React.ComponentType<{ className?: string }>;
	description: string;
};

type MenuColumn = {
	title: string;
	features: MenuFeature[];
};

const solutionsMenu: MenuColumn[] = [
	{
		title: "Acquisition",
		features: [
			{
				name: "Click-to-Message Ads",
				href: "/solutions#acquisition",
				icon: Target,
				description: "Turn ad clicks into WhatsApp conversations",
			},
			{
				name: "Subscriber Collection",
				href: "/solutions#acquisition",
				icon: Users,
				description: "Grow your opt-in audience on messaging channels",
			},
			{
				name: "Appointment Booking",
				href: "/solutions#acquisition",
				icon: CalendarCheck,
				description: "Let customers book directly in chat",
			},
			{
				name: "Lead Qualification",
				href: "/solutions#acquisition",
				icon: ShieldCheck,
				description: "Auto-qualify inbound leads via conversational flows",
			},
		],
	},
	{
		title: "Conversion",
		features: [
			{
				name: "Product Recommendations",
				href: "/solutions#conversion",
				icon: Sparkles,
				description: "Suggest products based on chat context",
			},
			{
				name: "Abandoned Cart Recovery",
				href: "/solutions#conversion",
				icon: ShoppingCart,
				description: "Recover carts with timely WhatsApp nudges",
			},
			{
				name: "Back-in-Stock Alerts",
				href: "/solutions#conversion",
				icon: BellRing,
				description: "Notify customers when products return",
			},
			{
				name: "FAQ Automation",
				href: "/solutions#conversion",
				icon: MessageCircle,
				description: "Answer common questions automatically",
			},
			{
				name: "Campaigns",
				href: "/solutions#conversion",
				icon: SendHorizontal,
				description: "Broadcast targeted messages to segments",
			},
		],
	},
	{
		title: "Retention",
		features: [
			{
				name: "Customer Service",
				href: "/solutions#retention",
				icon: Inbox,
				description: "Unified inbox for all support conversations",
			},
			{
				name: "Win-back",
				href: "/solutions#retention",
				icon: RefreshCw,
				description: "Re-engage inactive customers automatically",
			},
			{
				name: "Referrals",
				href: "/solutions#retention",
				icon: HeartHandshake,
				description: "Turn happy customers into advocates",
			},
			{
				name: "Special Occasions",
				href: "/solutions#retention",
				icon: PartyPopper,
				description: "Send birthday and anniversary messages",
			},
			{
				name: "Reviews",
				href: "/solutions#retention",
				icon: Star,
				description: "Request reviews at the right moment",
			},
			{
				name: "Transactional Updates",
				href: "/solutions#retention",
				icon: FileText,
				description: "Order confirmations, shipping, and receipts",
			},
		],
	},
];

const productMenu: MenuColumn[] = [
	{
		title: "Core",
		features: [
			{
				name: "Integrations",
				href: "/product#integrations",
				icon: ChartNetwork,
				description: "Connect your shop, CRM, and service desk",
			},
			{
				name: "Channels",
				href: "/product#channels",
				icon: MessagesSquare,
				description: "WhatsApp, Instagram, Messenger, and Webchat",
			},
			{
				name: "Automations",
				href: "/product#automations",
				icon: Wand2,
				description: "No-code journey builder with triggers and conditions",
			},
			{
				name: "Analytics",
				href: "/product#analytics",
				icon: BarChart3,
				description: "Revenue attribution and journey performance",
			},
			{
				name: "Audiences",
				href: "/product#audiences",
				icon: Users,
				description: "Segment contacts by behavior and attributes",
			},
			{
				name: "Campaigns",
				href: "/product#campaigns",
				icon: CalendarDays,
				description: "Schedule and broadcast to segments",
			},
			{
				name: "Inbox",
				href: "/product#inbox",
				icon: Inbox,
				description: "Shared team inbox with assignment and status",
			},
		],
	},
	{
		title: "Automations",
		features: [
			{
				name: "Conversation Trees",
				href: "/product#conversation-trees",
				icon: TreeDeciduous,
				description: "Drag-and-drop flow builder with branching",
			},
			{
				name: "Triggers",
				href: "/product#triggers",
				icon: Clock,
				description: "Event-based, time-based, and webhook triggers",
			},
			{
				name: "Conditions & Branching",
				href: "/product#conditions",
				icon: FolderTree,
				description: "Route conversations based on customer data",
			},
			{
				name: "Tags & Properties",
				href: "/product#tags",
				icon: Tag,
				description: "Segment and personalize with custom attributes",
			},
			{
				name: "A/B Testing",
				href: "/product#ab-testing",
				icon: FlaskConical,
				description: "Test messages and journeys with split nodes",
			},
			{
				name: "Personalisation",
				href: "/product#personalisation",
				icon: Sparkles,
				description: "Dynamic variables from contact and order data",
			},
			{
				name: "Waits & Delays",
				href: "/product#waits",
				icon: Clock,
				description: "Timed follow-ups and re-engagement sequences",
			},
		],
	},
	{
		title: "Platform",
		features: [
			{
				name: "Channels",
				href: "/product#channels",
				icon: MessageSquare,
				description: "WhatsApp Cloud API — fully managed",
			},
			{
				name: "Integrations",
				href: "/product#integrations",
				icon: ShoppingBag,
				description: "Shopify, WooCommerce, CRM connectors",
			},
			{
				name: "API & Webhooks",
				href: "/product#api",
				icon: Webhook,
				description: "REST API, webhooks, and developer tools",
			},
			{
				name: "Import & Export",
				href: "/product#import-export",
				icon: ArrowRightLeft,
				description: "Migrate contacts and templates easily",
			},
			{
				name: "Customer Profiles",
				href: "/product#profiles",
				icon: Users,
				description: "Unified view of every customer interaction",
			},
			{
				name: "Opt-in Management",
				href: "/product#opt-in",
				icon: ShieldCheck,
				description: "GDPR-compliant consent collection",
			},
			{
				name: "AI Agents",
				href: "/product#ai-agents",
				icon: Bot,
				description: "Configure AI agents for automated responses",
			},
		],
	},
];

function MegaMenuContent({ columns }: { columns: MenuColumn[] }) {
	return (
		<div className="grid w-[900px] grid-cols-3 gap-6 p-6">
			{columns.map((col) => (
				<div key={col.title} className="space-y-3">
					<h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
						{col.title}
					</h4>
					<div className="space-y-1">
						{col.features.map((f) => (
							<NavigationMenuLink key={f.name} asChild>
								<a
									href={f.href}
									className="flex items-start gap-3 rounded-md px-3 py-2 transition-colors hover:bg-accent"
								>
									<f.icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
									<div>
										<p className="text-sm font-medium leading-none">{f.name}</p>
										<p className="mt-1 text-xs text-muted-foreground line-clamp-2">
											{f.description}
										</p>
									</div>
								</a>
							</NavigationMenuLink>
						))}
					</div>
				</div>
			))}
		</div>
	);
}

const docsMenu: MenuColumn[] = [
	{
		title: "Resources",
		features: [
			{
				name: "Documentation",
				href: "https://docs.switchbord.ai",
				icon: BookOpen,
				description: "Guides, concepts, and technical documentation",
			},
			{
				name: "API Reference",
				href: "https://docs.switchbord.ai/api-reference/introduction",
				icon: Library,
				description: "Full REST API reference for developers",
			},
			{
				name: "Changelog",
				href: "/changelog",
				icon: History,
				description: "Latest updates and product improvements",
			},
			{
				name: "GitHub",
				href: "https://github.com/GBVAI/switchbord",
				icon: GitFork,
				description: "Source code, issues, and contributions",
			},
		],
	},
];

export function LandingNav() {
	return (
		<header className="border-b">
			<div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-4">
				{/* Logo */}
				<a href="/" className="flex items-center gap-2.5">
					{/* biome-ignore lint/performance/noImgElement: intentional, no Next.js Image in web app */}
					<img
						src="/switchbord_icon_transparent.png"
						alt="Switchbord"
						width={40}
						height={40}
					/>
					<span className="text-lg font-semibold tracking-tight">
						switchbord
					</span>
				</a>

				{/* Navigation */}
				<NavigationMenu className="hidden lg:flex">
					<NavigationMenuList>
						{/* Product */}
						<NavigationMenuItem>
							<NavigationMenuTrigger className="text-sm font-medium">
								Product
							</NavigationMenuTrigger>
							<NavigationMenuContent>
								<MegaMenuContent columns={productMenu} />
							</NavigationMenuContent>
						</NavigationMenuItem>

						{/* Solutions */}
						<NavigationMenuItem>
							<NavigationMenuTrigger className="text-sm font-medium">
								Solutions
							</NavigationMenuTrigger>
							<NavigationMenuContent>
								<MegaMenuContent columns={solutionsMenu} />
							</NavigationMenuContent>
						</NavigationMenuItem>

						{/* Simple links */}
						<NavigationMenuItem>
							<NavigationMenuLink
								href="/pricing"
								className="inline-flex h-9 items-center px-4 text-sm font-medium transition-colors hover:bg-accent hover:text-accent-foreground rounded-md"
							>
								Pricing
							</NavigationMenuLink>
						</NavigationMenuItem>

						{/* Docs */}
						<NavigationMenuItem>
							<NavigationMenuTrigger className="text-sm font-medium">
								Docs
							</NavigationMenuTrigger>
							<NavigationMenuContent>
								<div className="grid w-[400px] p-4">
									<div className="space-y-3">
										<h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
											Resources
										</h4>
										<div className="space-y-1">
											{docsMenu[0].features.map((f) => (
												<NavigationMenuLink key={f.name} asChild>
													<a
														href={f.href}
														className="flex items-start gap-3 rounded-md px-3 py-2 transition-colors hover:bg-accent"
													>
														<f.icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
														<div>
															<p className="text-sm font-medium leading-none">
																{f.name}
															</p>
															<p className="mt-1 text-xs text-muted-foreground line-clamp-2">
																{f.description}
															</p>
														</div>
													</a>
												</NavigationMenuLink>
											))}
										</div>
									</div>
								</div>
							</NavigationMenuContent>
						</NavigationMenuItem>
					</NavigationMenuList>
				</NavigationMenu>

				{/* CTA */}
				<div className="flex items-center gap-3">
					<LanguagePicker />
					<a
						href="https://app.switchbord.ai/sign-in"
						className="inline-flex h-9 items-center whitespace-nowrap rounded-md px-4 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
					>
						Sign in
					</a>
					<Button asChild size="sm">
						<a href="https://app.switchbord.ai/sign-up">Get started</a>
					</Button>
				</div>
			</div>
		</header>
	);
}
