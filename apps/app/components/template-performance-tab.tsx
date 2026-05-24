"use client";

import { EmptyState } from "@repo/design-system/components/empty-state";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import { Progress } from "@repo/design-system/components/ui/progress";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@repo/design-system/components/ui/table";
import { ScanTextIcon } from "lucide-react";
import { useMemo } from "react";

export interface TemplatePerformanceTimelineEvent {
	readonly eventType: string;
	readonly field: string | null;
	readonly newValues: unknown;
	readonly createdAt: string;
}

export interface TemplatePerformanceRow {
	readonly templateId: string;
	readonly templateVersionId?: string;
	readonly templateName: string;
	readonly versionNumber?: number;
	readonly channelId?: string | null;
	readonly campaignId?: string | null;
	readonly day?: string;
	readonly timesUsed: number;
	readonly sendCount?: number;
	readonly deliveredCount?: number;
	readonly readCount?: number;
	readonly failedCount?: number;
	readonly repliedCount?: number;
	readonly conversionProxyCount?: number;
	readonly deliveryRate: number;
	readonly readRate: number;
	readonly replyRate?: number;
	readonly conversionProxyRate?: number;
	readonly statusEvents?: readonly TemplatePerformanceTimelineEvent[];
	readonly qualityEvents?: readonly TemplatePerformanceTimelineEvent[];
}

export const TemplatePerformanceTab = ({
	data,
}: {
	readonly data: readonly TemplatePerformanceRow[];
}) => {
	const summary = useMemo(() => {
		if (data.length === 0) return null;
		const totalUsed = data.reduce((s, r) => s + r.timesUsed, 0);
		const avgDelivery =
			data.reduce((s, r) => s + r.deliveryRate, 0) / data.length;
		const avgRead = data.reduce((s, r) => s + r.readRate, 0) / data.length;
		const totalReplies = data.reduce((s, r) => s + (r.repliedCount ?? 0), 0);
		return { totalUsed, avgDelivery, avgRead, totalReplies };
	}, [data]);

	if (data.length === 0) {
		return (
			<EmptyState
				icon={ScanTextIcon}
				title="No template performance data"
				description="Performance metrics will appear here once templates are used in outbound messages."
			/>
		);
	}

	return (
		<div className="flex flex-col gap-6">
			{summary && (
				<div className="grid gap-4 md:grid-cols-4">
					<Card className="border-border/70">
						<CardHeader className="gap-2">
							<CardDescription>Total template sends</CardDescription>
							<CardTitle className="text-2xl font-semibold tracking-tight">
								{summary.totalUsed.toLocaleString()}
							</CardTitle>
						</CardHeader>
						<CardContent className="text-sm text-muted-foreground">
							Across all templates in this workspace.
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
							<p className="text-sm text-muted-foreground">
								Messages confirmed delivered by the provider.
							</p>
						</CardContent>
					</Card>
					<Card className="border-border/70">
						<CardHeader className="gap-2">
							<CardDescription>Avg read rate</CardDescription>
							<CardTitle className="text-2xl font-semibold tracking-tight">
								{Math.round(summary.avgRead)}%
							</CardTitle>
						</CardHeader>
						<CardContent className="flex flex-col gap-2">
							<Progress value={summary.avgRead} />
							<p className="text-sm text-muted-foreground">
								Delivered messages that were opened by the recipient.
							</p>
						</CardContent>
					</Card>
					<Card className="border-border/70">
						<CardHeader className="gap-2">
							<CardDescription>Campaign replies</CardDescription>
							<CardTitle className="text-2xl font-semibold tracking-tight">
								{summary.totalReplies.toLocaleString()}
							</CardTitle>
						</CardHeader>
						<CardContent className="text-sm text-muted-foreground">
							Response proxy from linked campaign recipients.
						</CardContent>
					</Card>
				</div>
			)}

			<Card className="border-border/70">
				<CardHeader className="gap-4">
					<CardTitle>Template breakdown</CardTitle>
					<CardDescription>
						Usage, delivery, read, reply, and quality/status timeline snippets
						per pinned template version/day. Reply and conversion metrics are
						campaign-recipient proxies and recent delivery/read/failed status
						can change as delayed provider webhooks arrive.
					</CardDescription>
				</CardHeader>
				<CardContent>
					<Table>
						<TableHeader>
							<TableRow>
								<TableHead>Template</TableHead>
								<TableHead>Version / Day</TableHead>
								<TableHead className="text-right">Times Used</TableHead>
								<TableHead className="text-right">Delivery Rate</TableHead>
								<TableHead className="text-right">Read Rate</TableHead>
								<TableHead className="text-right">Replies</TableHead>
								<TableHead>Quality / Status</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{data.map((row) => {
								const statusEventCount = row.statusEvents?.length ?? 0;
								const qualityEventCount = row.qualityEvents?.length ?? 0;
								const rowKey = [
									row.templateId,
									row.templateVersionId,
									row.channelId,
									row.campaignId,
									row.day,
								]
									.filter(Boolean)
									.join(":");

								return (
									<TableRow key={rowKey || row.templateId}>
										<TableCell>
											<div className="flex flex-col">
												<span className="font-medium">{row.templateName}</span>
												{row.campaignId && (
													<span className="text-muted-foreground text-xs">
														Campaign {row.campaignId}
													</span>
												)}
											</div>
										</TableCell>
										<TableCell className="text-sm">
											<div className="flex flex-col">
												<span>
													{row.versionNumber
														? `v${row.versionNumber}`
														: "Legacy"}
												</span>
												{row.day && (
													<span className="text-muted-foreground text-xs">
														{row.day}
													</span>
												)}
											</div>
										</TableCell>
										<TableCell className="text-right tabular-nums">
											{row.timesUsed.toLocaleString()}
										</TableCell>
										<TableCell className="text-right">
											<div className="flex items-center justify-end gap-2">
												<Progress className="w-16" value={row.deliveryRate} />
												<span className="tabular-nums text-sm">
													{Math.round(row.deliveryRate)}%
												</span>
											</div>
										</TableCell>
										<TableCell className="text-right">
											<div className="flex items-center justify-end gap-2">
												<Progress className="w-16" value={row.readRate} />
												<span className="tabular-nums text-sm">
													{Math.round(row.readRate)}%
												</span>
											</div>
										</TableCell>
										<TableCell className="text-right tabular-nums">
											{(row.repliedCount ?? 0).toLocaleString()}
											{row.replyRate !== undefined && (
												<span className="text-muted-foreground ml-1 text-xs">
													({Math.round(row.replyRate)}%)
												</span>
											)}
										</TableCell>
										<TableCell className="text-sm">
											<span className="text-muted-foreground">
												{qualityEventCount} quality / {statusEventCount} status
											</span>
										</TableCell>
									</TableRow>
								);
							})}
						</TableBody>
					</Table>
				</CardContent>
			</Card>
		</div>
	);
};
