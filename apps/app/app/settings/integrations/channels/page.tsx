import {
	Card,
	CardContent,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import Link from "next/link";
import { requireChannelConfigAccess } from "@/lib/settings-auth";

export default async function SettingsChannelsPage() {
	await requireChannelConfigAccess();
	const channels = [
		{
			id: "whatsapp",
			name: "WhatsApp Business",
			description: "Connect your WhatsApp Business Account",
			href: "/settings/integrations/channels/whatsapp",
			status: "Connected" as const,
		},
	];

	return (
		<div className="space-y-6">
			<div>
				<h2 className="text-lg font-semibold">Channels</h2>
				<p className="text-sm text-muted-foreground">
					Manage your messaging channels and connections.
				</p>
			</div>
			<div className="grid gap-4">
				{channels.map((channel) => (
					<Link key={channel.id} href={channel.href as never}>
						<Card className="transition-colors hover:bg-accent/50">
							<CardHeader className="pb-2">
								<CardTitle className="flex items-center justify-between text-base">
									{channel.name}
									<span className="text-xs font-normal text-emerald-600 dark:text-emerald-400">
										{channel.status}
									</span>
								</CardTitle>
							</CardHeader>
							<CardContent>
								<p className="text-sm text-muted-foreground">
									{channel.description}
								</p>
							</CardContent>
						</Card>
					</Link>
				))}
			</div>
		</div>
	);
}
