import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import { MessageSquareIcon } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { requireTemplateManagementAccess } from "@/lib/settings-auth";

export default async function SettingsMessagingPage() {
	await requireTemplateManagementAccess();
	return (
		<div className="mx-auto w-full max-w-4xl space-y-8">
			<div className="space-y-1">
				<h1 className="text-xl font-semibold tracking-tight">Messaging</h1>
				<p className="text-sm text-muted-foreground">
					Templates, campaigns, and journey settings.
				</p>
			</div>

			<div className="grid gap-4 sm:grid-cols-2">
				<Link href={"/templates" as Route}>
					<Card className="border-border/70 transition-colors hover:bg-accent/50">
						<CardHeader className="pb-2">
							<CardTitle className="flex items-center gap-2 text-base">
								<MessageSquareIcon className="size-4 text-muted-foreground" />
								Templates
							</CardTitle>
						</CardHeader>
						<CardContent>
							<CardDescription>
								Manage WhatsApp message templates for your workspace.
							</CardDescription>
						</CardContent>
					</Card>
				</Link>

				<Link href={"/campaigns" as Route}>
					<Card className="border-border/70 transition-colors hover:bg-accent/50">
						<CardHeader className="pb-2">
							<CardTitle className="flex items-center gap-2 text-base">
								<MessageSquareIcon className="size-4 text-muted-foreground" />
								Campaigns
							</CardTitle>
						</CardHeader>
						<CardContent>
							<CardDescription>
								Create and manage outbound messaging campaigns.
							</CardDescription>
						</CardContent>
					</Card>
				</Link>

				<Link href={"/journeys" as Route}>
					<Card className="border-border/70 transition-colors hover:bg-accent/50">
						<CardHeader className="pb-2">
							<CardTitle className="flex items-center gap-2 text-base">
								<MessageSquareIcon className="size-4 text-muted-foreground" />
								Journeys
							</CardTitle>
						</CardHeader>
						<CardContent>
							<CardDescription>
								Design automated customer journeys and workflows.
							</CardDescription>
						</CardContent>
					</Card>
				</Link>
			</div>
		</div>
	);
}
