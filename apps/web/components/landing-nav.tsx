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
import { useTranslations } from "next-intl";
import { LanguagePicker } from "./language-picker";

type MenuFeature = {
	nameKey: string;
	descriptionKey: string;
	href: string;
	icon: React.ComponentType<{ className?: string }>;
};

type MenuColumn = {
	titleKey: string;
	features: MenuFeature[];
};

const solutionsMenu: MenuColumn[] = [
	{
		titleKey: "menus.solutions.acquisition.title",
		features: [
			{
				nameKey: "menus.solutions.acquisition.clickToMessageAds.name",
				href: "/solutions#acquisition",
				icon: Target,
				descriptionKey:
					"menus.solutions.acquisition.clickToMessageAds.description",
			},
			{
				nameKey: "menus.solutions.acquisition.subscriberCollection.name",
				href: "/solutions#acquisition",
				icon: Users,
				descriptionKey:
					"menus.solutions.acquisition.subscriberCollection.description",
			},
			{
				nameKey: "menus.solutions.acquisition.appointmentBooking.name",
				href: "/solutions#acquisition",
				icon: CalendarCheck,
				descriptionKey:
					"menus.solutions.acquisition.appointmentBooking.description",
			},
			{
				nameKey: "menus.solutions.acquisition.leadQualification.name",
				href: "/solutions#acquisition",
				icon: ShieldCheck,
				descriptionKey:
					"menus.solutions.acquisition.leadQualification.description",
			},
		],
	},
	{
		titleKey: "menus.solutions.conversion.title",
		features: [
			{
				nameKey: "menus.solutions.conversion.productRecommendations.name",
				href: "/solutions#conversion",
				icon: Sparkles,
				descriptionKey:
					"menus.solutions.conversion.productRecommendations.description",
			},
			{
				nameKey: "menus.solutions.conversion.abandonedCartRecovery.name",
				href: "/solutions#conversion",
				icon: ShoppingCart,
				descriptionKey:
					"menus.solutions.conversion.abandonedCartRecovery.description",
			},
			{
				nameKey: "menus.solutions.conversion.backInStockAlerts.name",
				href: "/solutions#conversion",
				icon: BellRing,
				descriptionKey:
					"menus.solutions.conversion.backInStockAlerts.description",
			},
			{
				nameKey: "menus.solutions.conversion.faqAutomation.name",
				href: "/solutions#conversion",
				icon: MessageCircle,
				descriptionKey: "menus.solutions.conversion.faqAutomation.description",
			},
			{
				nameKey: "menus.solutions.conversion.campaigns.name",
				href: "/solutions#conversion",
				icon: SendHorizontal,
				descriptionKey: "menus.solutions.conversion.campaigns.description",
			},
		],
	},
	{
		titleKey: "menus.solutions.retention.title",
		features: [
			{
				nameKey: "menus.solutions.retention.customerService.name",
				href: "/solutions#retention",
				icon: Inbox,
				descriptionKey: "menus.solutions.retention.customerService.description",
			},
			{
				nameKey: "menus.solutions.retention.winBack.name",
				href: "/solutions#retention",
				icon: RefreshCw,
				descriptionKey: "menus.solutions.retention.winBack.description",
			},
			{
				nameKey: "menus.solutions.retention.referrals.name",
				href: "/solutions#retention",
				icon: HeartHandshake,
				descriptionKey: "menus.solutions.retention.referrals.description",
			},
			{
				nameKey: "menus.solutions.retention.specialOccasions.name",
				href: "/solutions#retention",
				icon: PartyPopper,
				descriptionKey:
					"menus.solutions.retention.specialOccasions.description",
			},
			{
				nameKey: "menus.solutions.retention.reviews.name",
				href: "/solutions#retention",
				icon: Star,
				descriptionKey: "menus.solutions.retention.reviews.description",
			},
			{
				nameKey: "menus.solutions.retention.transactionalUpdates.name",
				href: "/solutions#retention",
				icon: FileText,
				descriptionKey:
					"menus.solutions.retention.transactionalUpdates.description",
			},
		],
	},
];

const productMenu: MenuColumn[] = [
	{
		titleKey: "menus.product.core.title",
		features: [
			{
				nameKey: "menus.product.core.integrations.name",
				href: "/product#integrations",
				icon: ChartNetwork,
				descriptionKey: "menus.product.core.integrations.description",
			},
			{
				nameKey: "menus.product.core.channels.name",
				href: "/product#channels",
				icon: MessagesSquare,
				descriptionKey: "menus.product.core.channels.description",
			},
			{
				nameKey: "menus.product.core.automations.name",
				href: "/product#automations",
				icon: Wand2,
				descriptionKey: "menus.product.core.automations.description",
			},
			{
				nameKey: "menus.product.core.analytics.name",
				href: "/product#analytics",
				icon: BarChart3,
				descriptionKey: "menus.product.core.analytics.description",
			},
			{
				nameKey: "menus.product.core.audiences.name",
				href: "/product#audiences",
				icon: Users,
				descriptionKey: "menus.product.core.audiences.description",
			},
			{
				nameKey: "menus.product.core.campaigns.name",
				href: "/product#campaigns",
				icon: CalendarDays,
				descriptionKey: "menus.product.core.campaigns.description",
			},
			{
				nameKey: "menus.product.core.inbox.name",
				href: "/product#inbox",
				icon: Inbox,
				descriptionKey: "menus.product.core.inbox.description",
			},
		],
	},
	{
		titleKey: "menus.product.automations.title",
		features: [
			{
				nameKey: "menus.product.automations.conversationTrees.name",
				href: "/product#conversation-trees",
				icon: TreeDeciduous,
				descriptionKey:
					"menus.product.automations.conversationTrees.description",
			},
			{
				nameKey: "menus.product.automations.triggers.name",
				href: "/product#triggers",
				icon: Clock,
				descriptionKey: "menus.product.automations.triggers.description",
			},
			{
				nameKey: "menus.product.automations.conditionsBranching.name",
				href: "/product#conditions",
				icon: FolderTree,
				descriptionKey:
					"menus.product.automations.conditionsBranching.description",
			},
			{
				nameKey: "menus.product.automations.tagsProperties.name",
				href: "/product#tags",
				icon: Tag,
				descriptionKey: "menus.product.automations.tagsProperties.description",
			},
			{
				nameKey: "menus.product.automations.abTesting.name",
				href: "/product#ab-testing",
				icon: FlaskConical,
				descriptionKey: "menus.product.automations.abTesting.description",
			},
			{
				nameKey: "menus.product.automations.personalisation.name",
				href: "/product#personalisation",
				icon: Sparkles,
				descriptionKey: "menus.product.automations.personalisation.description",
			},
			{
				nameKey: "menus.product.automations.waitsDelays.name",
				href: "/product#waits",
				icon: Clock,
				descriptionKey: "menus.product.automations.waitsDelays.description",
			},
		],
	},
	{
		titleKey: "menus.product.platform.title",
		features: [
			{
				nameKey: "menus.product.platform.channels.name",
				href: "/product#channels",
				icon: MessageSquare,
				descriptionKey: "menus.product.platform.channels.description",
			},
			{
				nameKey: "menus.product.platform.integrations.name",
				href: "/product#integrations",
				icon: ShoppingBag,
				descriptionKey: "menus.product.platform.integrations.description",
			},
			{
				nameKey: "menus.product.platform.apiWebhooks.name",
				href: "/product#api",
				icon: Webhook,
				descriptionKey: "menus.product.platform.apiWebhooks.description",
			},
			{
				nameKey: "menus.product.platform.importExport.name",
				href: "/product#import-export",
				icon: ArrowRightLeft,
				descriptionKey: "menus.product.platform.importExport.description",
			},
			{
				nameKey: "menus.product.platform.customerProfiles.name",
				href: "/product#profiles",
				icon: Users,
				descriptionKey: "menus.product.platform.customerProfiles.description",
			},
			{
				nameKey: "menus.product.platform.optInManagement.name",
				href: "/product#opt-in",
				icon: ShieldCheck,
				descriptionKey: "menus.product.platform.optInManagement.description",
			},
			{
				nameKey: "menus.product.platform.aiAgents.name",
				href: "/product#ai-agents",
				icon: Bot,
				descriptionKey: "menus.product.platform.aiAgents.description",
			},
		],
	},
];

const docsMenu: MenuColumn[] = [
	{
		titleKey: "menus.docs.resources.title",
		features: [
			{
				nameKey: "menus.docs.resources.documentation.name",
				href: "https://docs.switchbord.ai",
				icon: BookOpen,
				descriptionKey: "menus.docs.resources.documentation.description",
			},
			{
				nameKey: "menus.docs.resources.apiReference.name",
				href: "https://docs.switchbord.ai/api-reference/introduction",
				icon: Library,
				descriptionKey: "menus.docs.resources.apiReference.description",
			},
			{
				nameKey: "menus.docs.resources.changelog.name",
				href: "/changelog",
				icon: History,
				descriptionKey: "menus.docs.resources.changelog.description",
			},
			{
				nameKey: "menus.docs.resources.github.name",
				href: "https://github.com/GBVAI/switchbord",
				icon: GitFork,
				descriptionKey: "menus.docs.resources.github.description",
			},
		],
	},
];

function MegaMenuContent({
	columns,
	t,
	className = "grid w-[900px] grid-cols-3 gap-6 p-6",
}: {
	columns: MenuColumn[];
	t: (key: string) => string;
	className?: string;
}) {
	return (
		<div className={className}>
			{columns.map((col) => (
				<div key={col.titleKey} className="space-y-3">
					<h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
						{t(col.titleKey)}
					</h4>
					<div className="space-y-1">
						{col.features.map((f) => (
							<NavigationMenuLink key={f.nameKey} asChild>
								<a
									href={f.href}
									className="flex items-start gap-3 rounded-md px-3 py-2 transition-colors hover:bg-accent"
								>
									<f.icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
									<div>
										<p className="text-sm font-medium leading-none">
											{t(f.nameKey)}
										</p>
										<p className="mt-1 text-xs text-muted-foreground line-clamp-2">
											{t(f.descriptionKey)}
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

export function LandingNav() {
	const t = useTranslations("nav");

	return (
		<header className="border-b">
			<div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-4">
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

				<NavigationMenu className="hidden lg:flex">
					<NavigationMenuList>
						<NavigationMenuItem>
							<NavigationMenuTrigger className="text-sm font-medium">
								{t("product")}
							</NavigationMenuTrigger>
							<NavigationMenuContent>
								<MegaMenuContent columns={productMenu} t={t} />
							</NavigationMenuContent>
						</NavigationMenuItem>
						<NavigationMenuItem>
							<NavigationMenuTrigger className="text-sm font-medium">
								{t("solutions")}
							</NavigationMenuTrigger>
							<NavigationMenuContent>
								<MegaMenuContent columns={solutionsMenu} t={t} />
							</NavigationMenuContent>
						</NavigationMenuItem>
						<NavigationMenuItem>
							<NavigationMenuLink
								href="/pricing"
								className="inline-flex h-9 items-center px-4 text-sm font-medium transition-colors hover:bg-accent hover:text-accent-foreground rounded-md"
							>
								{t("pricing")}
							</NavigationMenuLink>
						</NavigationMenuItem>
						<NavigationMenuItem>
							<NavigationMenuTrigger className="text-sm font-medium">
								{t("docs")}
							</NavigationMenuTrigger>
							<NavigationMenuContent>
								<MegaMenuContent
									columns={docsMenu}
									t={t}
									className="grid w-[400px] p-4"
								/>
							</NavigationMenuContent>
						</NavigationMenuItem>
					</NavigationMenuList>
				</NavigationMenu>

				<div className="flex items-center gap-3">
					<LanguagePicker />
					<a
						href="https://app.switchbord.ai/sign-in"
						className="inline-flex h-9 items-center whitespace-nowrap rounded-md px-4 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
					>
						{t("signIn")}
					</a>
					<Button asChild size="sm">
						<a href="https://app.switchbord.ai/sign-up">{t("getStarted")}</a>
					</Button>
				</div>
			</div>
		</header>
	);
}
