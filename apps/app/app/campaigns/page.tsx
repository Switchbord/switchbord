import { listCampaigns } from "@repo/database";
import {
	Card,
	CardContent,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import { AppShell } from "@/components/app-shell";

const CampaignsPage = async () => {
	const campaigns = await listCampaigns();

	return (
		<AppShell
			description="Campaign snapshots, queue-safe scheduling, and throughput-aware execution."
			title="Campaigns"
		>
			<Card>
				<CardHeader>
					<CardTitle>Campaign Runs</CardTitle>
				</CardHeader>
				<CardContent className="space-y-4">
					{campaigns.map((campaign) => (
						<div
							className="grid gap-2 rounded-xl border p-4 md:grid-cols-5"
							key={campaign.id}
						>
							<div>
								<div className="font-medium">{campaign.name}</div>
								<div className="text-sm text-muted-foreground">
									{campaign.audience}
								</div>
							</div>
							<div className="text-sm text-muted-foreground">
								{campaign.status}
							</div>
							<div className="text-sm text-muted-foreground">
								Sent: {campaign.sentCount}
							</div>
							<div className="text-sm text-muted-foreground">
								Delivered: {campaign.deliveredCount}
							</div>
							<div className="text-sm text-muted-foreground">
								Failed: {campaign.failedCount}
							</div>
						</div>
					))}
				</CardContent>
			</Card>
		</AppShell>
	);
};

export default CampaignsPage;
