"use client";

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
import type { Campaign } from "@repo/domain";
import {
	AlertTriangleIcon,
	CheckCircleIcon,
	EyeIcon,
	XCircleIcon,
} from "lucide-react";

// ─── BORD-88: Campaign Delivery Analytics Component ───

interface DeliveryAnalyticsData {
	readonly totalSent: number;
	readonly totalDelivered: number;
	readonly totalFailed: number;
	readonly readCount: number;
	readonly deliveryRate: number;
	readonly failureRate: number;
	readonly readRate: number;
	readonly errorBreakdown: readonly {
		readonly errorMessage: string;
		readonly count: number;
	}[];
}

const formatPercent = (value: number) => `${Math.round(value * 100)}%`;

const SummaryCard = ({
	icon: Icon,
	label,
	value,
	subtitle,
	tone = "neutral",
}: {
	icon: React.ComponentType<{ className?: string }>;
	label: string;
	value: string | number;
	subtitle?: string;
	tone?: "neutral" | "success" | "warning" | "danger";
}) => {
	const toneClasses = {
		neutral: "text-foreground",
		success: "text-green-600 dark:text-green-400",
		warning: "text-amber-600 dark:text-amber-400",
		danger: "text-destructive",
	};

	return (
		<div className="rounded-xl border border-border/70 p-4">
			<div className="flex items-center gap-2">
				<Icon className={`size-4 ${toneClasses[tone]}`} />
				<span className="text-xs uppercase tracking-[0.28em] text-muted-foreground">
					{label}
				</span>
			</div>
			<div className={`mt-2 text-xl font-semibold ${toneClasses[tone]}`}>
				{value}
			</div>
			{subtitle ? (
				<div className="mt-0.5 text-xs text-muted-foreground">{subtitle}</div>
			) : null}
		</div>
	);
};

export const CampaignDeliveryAnalytics = ({
	campaign,
	analytics,
}: {
	campaign: Campaign;
	analytics?: DeliveryAnalyticsData | null;
}) => {
	// Fall back to campaign-level counters if no detailed analytics provided
	const totalSent = analytics?.totalSent ?? campaign.sentCount;
	const totalDelivered = analytics?.totalDelivered ?? campaign.deliveredCount;
	const totalFailed = analytics?.totalFailed ?? campaign.failedCount;
	const readCount = analytics?.readCount ?? 0;

	const attempted = Math.max(totalSent, 1);
	const deliveryRate = analytics?.deliveryRate ?? totalDelivered / attempted;
	const failureRate = analytics?.failureRate ?? totalFailed / attempted;
	const readRate = analytics?.readRate ?? readCount / attempted;

	const errorBreakdown = analytics?.errorBreakdown ?? [];

	return (
		<div className="flex flex-col gap-6">
			{/* Summary cards */}
			<div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
				<SummaryCard
					icon={CheckCircleIcon}
					label="Sent"
					value={totalSent}
					subtitle={
						totalSent > 0
							? `${formatPercent(deliveryRate)} delivery rate`
							: undefined
					}
					tone="success"
				/>
				<SummaryCard
					icon={CheckCircleIcon}
					label="Delivered"
					value={totalDelivered}
					subtitle={
						totalDelivered > 0 ? formatPercent(deliveryRate) : undefined
					}
					tone="success"
				/>
				<SummaryCard
					icon={XCircleIcon}
					label="Failed"
					value={totalFailed}
					subtitle={totalFailed > 0 ? formatPercent(failureRate) : undefined}
					tone={totalFailed > 0 ? "danger" : "neutral"}
				/>
				<SummaryCard
					icon={EyeIcon}
					label="Read %"
					value={formatPercent(readRate)}
					subtitle={`${readCount} reads`}
					tone="success"
				/>
			</div>

			{/* Delivery progress bar */}
			<Card className="border-border/70">
				<CardHeader className="gap-2 pb-3">
					<CardTitle className="text-sm">Delivery Progress</CardTitle>
					<CardDescription>
						{totalDelivered} of {totalSent} messages delivered
						{totalFailed > 0 ? ` · ${totalFailed} failed` : ""}
					</CardDescription>
				</CardHeader>
				<CardContent className="flex flex-col gap-3">
					<div className="flex items-center justify-between gap-3 text-sm">
						<span className="font-medium">Delivery rate</span>
						<span className="text-muted-foreground">
							{formatPercent(deliveryRate)}
						</span>
					</div>
					<Progress value={Math.round(deliveryRate * 100)} />
					{totalFailed > 0 ? (
						<>
							<div className="flex items-center justify-between gap-3 text-sm">
								<span className="font-medium">Failure rate</span>
								<span className="text-muted-foreground">
									{formatPercent(failureRate)}
								</span>
							</div>
							<Progress
								className="bg-destructive/20"
								value={Math.round(failureRate * 100)}
							/>
						</>
					) : null}
				</CardContent>
			</Card>

			{/* Error breakdown table */}
			{errorBreakdown.length > 0 ? (
				<Card className="border-border/70">
					<CardHeader className="gap-2 pb-3">
						<div className="flex items-center gap-2">
							<AlertTriangleIcon className="size-4 text-amber-500" />
							<CardTitle className="text-sm">Error Breakdown</CardTitle>
						</div>
						<CardDescription>
							{totalFailed} failed messages grouped by error type
						</CardDescription>
					</CardHeader>
					<CardContent>
						<Table>
							<TableHeader>
								<TableRow>
									<TableHead>Error</TableHead>
									<TableHead className="text-right">Count</TableHead>
									<TableHead className="text-right">Share</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{errorBreakdown.map((entry) => (
									<TableRow key={entry.errorMessage}>
										<TableCell className="font-mono text-xs">
											{entry.errorMessage}
										</TableCell>
										<TableCell className="text-right">{entry.count}</TableCell>
										<TableCell className="text-right text-muted-foreground">
											{totalFailed > 0
												? formatPercent(entry.count / totalFailed)
												: "—"}
										</TableCell>
									</TableRow>
								))}
							</TableBody>
						</Table>
					</CardContent>
				</Card>
			) : null}
		</div>
	);
};
