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
	BarChart2Icon,
	CheckCircleIcon,
	DollarSignIcon,
	EyeIcon,
	MousePointerClickIcon,
	XCircleIcon,
} from "lucide-react";

// ─── BORD-88: Campaign Delivery Analytics Component ───
// BORD-361: Added benchmark comparison, click rate, cost/delivered, Campaign Performance section.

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
	/** BORD-361: click count from message_click_events (optional). */
	readonly clickCount?: number;
}

export const formatPercent = (value: number) =>
	value > 0 && value < 0.01 ? "<1%" : `${Math.round(value * 100)}%`;

// A read is a subset of delivered, not a fraction of all queued or accepted
// recipients. Unknown reads and an empty denominator are not a zero rate.
export const campaignReadRate = (reads: number, delivered: number) =>
	Number.isSafeInteger(reads) &&
	Number.isSafeInteger(delivered) &&
	delivered > 0 &&
	reads >= 0 &&
	reads <= delivered
		? reads / delivered
		: null;

// ─── Benchmark badge ─────────────────────────────────────────────────────────

/**
 * Small inline badge showing actual vs benchmark value.
 * tone "above"  = actual >= benchmark (good, green)
 * tone "below"  = actual <  benchmark (amber)
 */
const BenchmarkBadge = ({
	actual,
	benchmark,
	label,
}: {
	actual: number;
	benchmark: number;
	label: string;
}) => {
	const above = actual >= benchmark;
	return (
		<span
			className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
				above
					? "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400"
					: "bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400"
			}`}
		>
			{above ? "▲" : "▼"} {label} benchmark {formatPercent(benchmark)}
		</span>
	);
};

// ─── Summary card ─────────────────────────────────────────────────────────────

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
			<div className="flex flex-wrap items-center gap-2">
				<Icon className={`size-4 ${toneClasses[tone]}`} />
				<span className="text-xs font-medium text-muted-foreground">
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

// ─── Benchmark bar row ────────────────────────────────────────────────────────

/**
 * Single row inside the Campaign Performance card.
 * Shows a labelled progress bar with an actual value, a benchmark line, and a badge.
 */
const BenchmarkRow = ({
	label,
	actual,
	benchmark,
	benchmarkLabel,
}: {
	label: string;
	actual: number;
	benchmark: number;
	benchmarkLabel: string;
}) => {
	const pct = Math.round(actual * 100);
	const benchmarkPct = Math.round(benchmark * 100);
	const above = actual >= benchmark;

	return (
		<div className="flex flex-col gap-1.5">
			<div className="flex flex-wrap items-center justify-between gap-2 text-sm">
				<span className="font-medium">{label}</span>
				<div className="flex flex-wrap items-center gap-2">
					<span className="text-muted-foreground">{formatPercent(actual)}</span>
					<BenchmarkBadge
						actual={actual}
						benchmark={benchmark}
						label={benchmarkLabel}
					/>
				</div>
			</div>
			<div className="relative h-2 w-full overflow-hidden rounded-full bg-secondary">
				{/* Actual value bar */}
				<div
					className={`absolute left-0 top-0 h-full rounded-full transition-all ${
						above ? "bg-green-500" : "bg-amber-500"
					}`}
					style={{ width: `${Math.min(pct, 100)}%` }}
				/>
				{/* Benchmark marker */}
				<div
					className="absolute top-0 h-full w-0.5 bg-muted-foreground/50"
					style={{ left: `${Math.min(benchmarkPct, 100)}%` }}
					title={`Benchmark: ${formatPercent(benchmark)}`}
				/>
			</div>
			<div className="text-[11px] text-muted-foreground">
				Reference benchmark: {formatPercent(benchmark)}
			</div>
		</div>
	);
};

// ─── Main component ───────────────────────────────────────────────────────────

// BORD-361 benchmark constants
const BENCHMARK_READ_RATE = 0.65;
const BENCHMARK_CLICK_RATE = 0.05;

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
	const readCount = analytics?.readCount ?? campaign.readCount;
	const clickCount = analytics?.clickCount;
	const deliveryRate = totalSent > 0 ? totalDelivered / totalSent : null;
	// sentCount includes accepted/delivered/read and excludes failures.
	const attempted = totalSent + totalFailed;
	const failureRate = attempted > 0 ? totalFailed / attempted : null;
	const readRate = campaignReadRate(readCount, totalDelivered);
	const clickRate =
		totalDelivered > 0 && clickCount !== undefined
			? clickCount / totalDelivered
			: null;

	const errorBreakdown = analytics?.errorBreakdown ?? [];

	return (
		<div className="flex flex-col gap-6">
			{/* Summary cards */}
			<div className="grid gap-3 grid-cols-2">
				<SummaryCard
					icon={CheckCircleIcon}
					label="Accepted or sent"
					value={totalSent}
					subtitle={
						deliveryRate !== null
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
						deliveryRate !== null ? formatPercent(deliveryRate) : undefined
					}
					tone="success"
				/>
				<SummaryCard
					icon={XCircleIcon}
					label="Failed"
					value={totalFailed}
					subtitle={
						failureRate !== null ? formatPercent(failureRate) : undefined
					}
					tone={totalFailed > 0 ? "danger" : "neutral"}
				/>
				<SummaryCard
					icon={EyeIcon}
					label="Read rate"
					value={readRate === null ? "—" : formatPercent(readRate)}
					subtitle={
						readRate === null
							? "Read rate unavailable"
							: `${readCount} ${readCount === 1 ? "read" : "reads"} of ${totalDelivered} delivered`
					}
					tone={readRate !== null ? "success" : "neutral"}
				/>
			</div>

			{/* BORD-361: Click rate + Cost/delivered row */}
			<div className="grid gap-3 grid-cols-2">
				<SummaryCard
					icon={MousePointerClickIcon}
					label="Click rate"
					value={clickRate === null ? "—" : formatPercent(clickRate)}
					subtitle={
						clickRate !== null
							? `${clickCount} clicks of ${totalDelivered} delivered`
							: "Click rate unavailable"
					}
					tone={
						clickRate !== null && clickRate >= BENCHMARK_CLICK_RATE
							? "success"
							: "neutral"
					}
				/>
				<SummaryCard
					icon={DollarSignIcon}
					label="Cost / delivered"
					value="N/A"
					subtitle="Configure spend in settings"
					tone="neutral"
				/>
			</div>

			{/* Delivery progress bar */}
			<Card className="border-border/70">
				<CardHeader className="gap-2 pb-3">
					<CardTitle className="text-sm">Delivery Progress</CardTitle>
					<CardDescription>
						{totalDelivered} delivered · {totalSent} accepted or sent
						{totalFailed > 0 ? ` · ${totalFailed} failed` : ""}
					</CardDescription>
				</CardHeader>
				<CardContent className="flex flex-col gap-3">
					<div className="flex items-center justify-between gap-3 text-sm">
						<span className="font-medium">Delivery rate</span>
						<span className="text-muted-foreground">
							{deliveryRate === null
								? "Unavailable"
								: formatPercent(deliveryRate)}
						</span>
					</div>
					{deliveryRate !== null && (
						<Progress
							aria-label="Delivery rate"
							value={Math.round(deliveryRate * 100)}
						/>
					)}
					{failureRate !== null ? (
						<>
							<div className="flex items-center justify-between gap-3 text-sm">
								<span className="font-medium">Failure rate</span>
								<span className="text-muted-foreground">
									{formatPercent(failureRate)}
								</span>
							</div>
							<Progress
								aria-label="Failure rate"
								className="bg-destructive/20"
								value={Math.round(failureRate * 100)}
							/>
						</>
					) : null}
				</CardContent>
			</Card>

			{/* BORD-361: Campaign Performance — benchmark comparison section */}
			{(readRate !== null || clickRate !== null) && (
				<Card className="border-border/70">
					<CardHeader className="gap-2 pb-3">
						<div className="flex flex-wrap items-center gap-2">
							<BarChart2Icon className="size-4 text-muted-foreground" />
							<CardTitle className="text-sm">Campaign Performance</CardTitle>
						</div>
						<CardDescription>
							Reference benchmarks for available rates
						</CardDescription>
					</CardHeader>
					<CardContent className="flex flex-col gap-5">
						{readRate !== null && (
							<BenchmarkRow
								label="Read rate"
								actual={readRate}
								benchmark={BENCHMARK_READ_RATE}
								benchmarkLabel="read"
							/>
						)}
						{clickRate !== null && (
							<BenchmarkRow
								label="Click rate"
								actual={clickRate}
								benchmark={BENCHMARK_CLICK_RATE}
								benchmarkLabel="click"
							/>
						)}
					</CardContent>
				</Card>
			)}

			{/* Error breakdown table */}
			{errorBreakdown.length > 0 ? (
				<Card className="border-border/70">
					<CardHeader className="gap-2 pb-3">
						<div className="flex flex-wrap items-center gap-2">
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
