"use client";

import { Badge } from "@repo/design-system/components/ui/badge";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import { EmptyState } from "@repo/design-system/components/empty-state";
import { Progress } from "@repo/design-system/components/ui/progress";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@repo/design-system/components/ui/table";
import type { CampaignStatus } from "@repo/domain";
import { FolderKanbanIcon } from "lucide-react";
import { useMemo } from "react";

export interface CampaignPerformanceRow {
	readonly campaignId: string;
	readonly campaignName: string;
	readonly status: CampaignStatus;
	readonly messagesSent: number;
	readonly deliveryRate: number;
	readonly responseRate: number;
}

const campaignStatusVariant = (status: CampaignStatus) => {
	switch (status) {
		case "running":
			return "secondary" as const;
		case "paused":
			return "destructive" as const;
		case "completed":
			return "outline" as const;
		default:
			return "outline" as const;
	}
};

export const CampaignPerformanceTab = ({
	data,
}: {
	readonly data: readonly CampaignPerformanceRow[];
}) => {
	const summary = useMemo(() => {
		if (data.length === 0) return null;
		const totalSent = data.reduce((s, r) => s + r.messagesSent, 0);
		const avgDelivery =
			data.reduce((s, r) => s + r.deliveryRate, 0) / data.length;
		const avgResponse =
			data.reduce((s, r) => s + r.responseRate, 0) / data.length;
		const runningCount = data.filter((r) => r.status === "running").length;
		return { totalSent, avgDelivery, avgResponse, runningCount };
	}, [data]);

	if (data.length === 0) {
		return (
			<EmptyState
				icon={FolderKanbanIcon}
				title="No campaign performance data"
				description="Performance metrics will appear here once campaigns have been dispatched and messages have been sent."
			/>
		);
	}

	return (
		<div className="flex flex-col gap-6">
			{summary && (
				<div className="grid gap-4 md:grid-cols-4">
					<Card className="border-border/70">
						<CardHeader className="gap-2">
							<CardDescription>Total sent</CardDescription>
							<CardTitle className="text-2xl font-semibold tracking-tight">
								{summary.totalSent.toLocaleString()}
							</CardTitle>
						</CardHeader>
						<CardContent className="text-sm text-muted-foreground">
							Across all campaigns in this workspace.
						</CardContent>
					</Card>
					<Card className="border-border/70">
						<CardHeader className="gap-2">
							<CardDescription>Avg delivery rate</CardDescription>
							<CardTitle className="text-2xl font-semibold tracking-tight">
								{Math.round(summary.avgDelivery)}%
							</CardTitle>
						</CardHeader>
						<CardContent className="flex flex-col gap-2">
							<Progress value={summary.avgDelivery} />
						</CardContent>
					</Card>
					<Card className="border-border/70">
						<CardHeader className="gap-2">
							<CardDescription>Avg response rate</CardDescription>
							<CardTitle className="text-2xl font-semibold tracking-tight">
								{Math.round(summary.avgResponse)}%
							</CardTitle>
						</CardHeader>
						<CardContent className="flex flex-col gap-2">
							<Progress value={summary.avgResponse} />
						</CardContent>
					</Card>
					<Card className="border-border/70">
						<CardHeader className="gap-2">
							<CardDescription>Currently running</CardDescription>
							<CardTitle className="text-2xl font-semibold tracking-tight">
								{summary.runningCount}
							</CardTitle>
						</CardHeader>
						<CardContent className="text-sm text-muted-foreground">
							Active campaigns consuming queue budget.
						</CardContent>
					</Card>
				</div>
			)}

			<Card className="border-border/70">
				<CardHeader className="gap-4">
					<CardTitle>Campaign breakdown</CardTitle>
					<CardDescription>
						Sent volume, delivery, and response rates per campaign.
					</CardDescription>
				</CardHeader>
				<CardContent>
					<Table>
						<TableHeader>
							<TableRow>
								<TableHead>Campaign</TableHead>
								<TableHead>Status</TableHead>
								<TableHead className="text-right">Messages Sent</TableHead>
								<TableHead className="text-right">Delivery Rate</TableHead>
								<TableHead className="text-right">Response Rate</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{data.map((row) => (
								<TableRow key={row.campaignId}>
									<TableCell>
										<span className="font-medium">{row.campaignName}</span>
									</TableCell>
									<TableCell>
										<Badge variant={campaignStatusVariant(row.status)}>
											{row.status}
										</Badge>
									</TableCell>
									<TableCell className="text-right tabular-nums">
										{row.messagesSent.toLocaleString()}
									</TableCell>
									<TableCell className="text-right">
										<div className="flex items-center justify-end gap-2">
											<Progress
												className="w-16"
												value={row.deliveryRate}
											/>
											<span className="tabular-nums text-sm">
												{Math.round(row.deliveryRate)}%
											</span>
										</div>
									</TableCell>
									<TableCell className="text-right">
										<div className="flex items-center justify-end gap-2">
											<Progress
												className="w-16"
												value={row.responseRate}
											/>
											<span className="tabular-nums text-sm">
												{Math.round(row.responseRate)}%
											</span>
										</div>
									</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				</CardContent>
			</Card>
		</div>
	);
};
