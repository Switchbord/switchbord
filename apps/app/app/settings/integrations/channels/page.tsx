import { listWebsiteWidgetChannelsForWorkspace } from "@repo/database";
import { Badge } from "@repo/design-system/components/ui/badge";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import { Globe2Icon, MessageSquareIcon } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { requireChannelConfigAccess } from "@/lib/settings-auth";

export default async function SettingsChannelsPage() {
	const { workspaceId } = await requireChannelConfigAccess();
	const t = await getTranslations("settings.channelsIndex");
	const widgets = await listWebsiteWidgetChannelsForWorkspace(workspaceId);
	const enabledWidgets = widgets.filter(
		(widget) => widget.websiteWidget?.isEnabled,
	).length;
	const channels = [
		{
			id: "whatsapp",
			name: t("whatsapp.name"),
			description: t("whatsapp.description"),
			href: "/settings/integrations/channels/whatsapp" as Route,
			status: t("whatsapp.status"),
			icon: MessageSquareIcon,
		},
		{
			id: "website-widget",
			name: t("websiteWidget.name"),
			description: t("websiteWidget.description"),
			href: "/settings/integrations/channels/website-widget" as Route,
			status:
				widgets.length === 0
					? t("websiteWidget.statusNotConfigured")
					: t("websiteWidget.statusConfigured", {
							count: widgets.length,
							enabled: enabledWidgets,
						}),
			icon: Globe2Icon,
		},
	];

	return (
		<div className="mx-auto w-full max-w-5xl space-y-6">
			<div className="space-y-1">
				<h2 className="text-lg font-semibold tracking-tight">{t("title")}</h2>
				<p className="text-sm text-muted-foreground">{t("description")}</p>
			</div>
			<div className="grid gap-4 md:grid-cols-2">
				{channels.map((channel) => {
					const Icon = channel.icon;
					return (
						<Link href={channel.href} key={channel.id}>
							<Card className="h-full border-border/70 transition-all duration-200 hover:-translate-y-0.5 hover:border-emerald-500/40 hover:shadow-md">
								<CardHeader className="space-y-3">
									<div className="flex items-start justify-between gap-4">
										<div className="flex size-10 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300">
											<Icon className="size-5" />
										</div>
										<Badge variant="outline">{channel.status}</Badge>
									</div>
									<CardTitle className="text-base font-semibold tracking-tight">
										{channel.name}
									</CardTitle>
								</CardHeader>
								<CardContent>
									<CardDescription>{channel.description}</CardDescription>
								</CardContent>
							</Card>
						</Link>
					);
				})}
			</div>
		</div>
	);
}
