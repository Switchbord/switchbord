"use client";

import { Button } from "@repo/design-system/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import { EmptyState } from "@repo/design-system/components/empty-state";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@repo/design-system/components/ui/table";
import { ArrowDownIcon, ArrowUpIcon, DownloadIcon, BarChart3Icon, FolderKanbanIcon } from "lucide-react";
import { useCallback, useMemo, useState } from "react";

// ─── BORD-133: Campaign Comparison Dashboard ───

export interface CampaignComparisonRow {
	readonly campaignId: string;
	readonly campaignName: string;
	readonly status: string;
	readonly totalSent: number;
	readonly totalDelivered: number;
	readonly totalRead: number;
	readonly totalReplied: number;
	readonly totalFailed: number;
	readonly deliveryRate: number;
	readonly readRate: number;
	readonly replyRate: number;
	readonly failureRate: number;
}

type SortKey =
	| "campaignName"
	| "totalSent"
	| "totalDelivered"
	| "totalRead"
	| "totalReplied"
	| "deliveryRate"
	| "readRate"
	| "replyRate";

type SortDir = "asc" | "desc";

const COLUMNS: {
	key: SortKey;
	label: string;
	align?: "right";
}[] = [
	{ key: "campaignName", label: "Name" },
	{ key: "totalSent", label: "Sent", align: "right" },
	{ key: "totalDelivered", label: "Delivered", align: "right" },
	{ key: "totalRead", label: "Read", align: "right" },
	{ key: "totalReplied", label: "Replied", align: "right" },
	{ key: "deliveryRate", label: "Delivery %", align: "right" },
	{ key: "readRate", label: "Read %", align: "right" },
	{ key: "replyRate", label: "Reply %", align: "right" },
];

const formatPct = (value: number) => `${value.toFixed(1)}%`;

/** Export comparison rows as CSV. */
const exportCsv = (rows: readonly CampaignComparisonRow[]) => {
	const header =
		"Name,Sent,Delivered,Read,Replied,Failed,Delivery %,Read %,Reply %,Failure %";
	const body = rows
		.map(
			(r) =>
				`"${r.campaignName}",${r.totalSent},${r.totalDelivered},${r.totalRead},${r.totalReplied},${r.totalFailed},${r.deliveryRate},${r.readRate},${r.replyRate},${r.failureRate}`,
		)
		.join("\n");
	const csv = `${header}\n${body}`;
	const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
	const url = URL.createObjectURL(blob);
	const a = document.createElement("a");
	a.href = url;
	a.download = "campaign-comparison.csv";
	a.click();
	URL.revokeObjectURL(url);
};

/** Simple CSS bar chart for comparing campaigns on a single metric. */
const ComparisonBarChart = ({
	rows,
	metricKey,
	metricLabel,
}: {
	rows: readonly CampaignComparisonRow[];
	metricKey: "deliveryRate" | "readRate" | "replyRate";
	metricLabel: string;
}) => {
	if (rows.length === 0) return null;

	const maxVal = Math.max(...rows.map((r) => r[metricKey] as number), 1);

	const barColors: Record<string, string> = {
		deliveryRate: "bg-green-500 dark:bg-green-400",
		readRate: "bg-blue-500 dark:bg-blue-400",
		replyRate: "bg-purple-500 dark:bg-purple-400",
	};

	return (
		<div className="flex flex-col gap-3">
			<div className="text-sm font-medium text-muted-foreground">
				{metricLabel}
			</div>
			<div className="flex flex-col gap-2">
				{rows.map((row) => {
					const val = row[metricKey] as number;
					const widthPct = Math.max((val / maxVal) * 100, 0.5);
					return (
						<div key={row.campaignId} className="flex items-center gap-3">
							<div className="w-32 shrink-0 truncate text-sm font-medium">
								{row.campaignName}
							</div>
							<div className="flex-1">
								<div
									className={`h-6 rounded ${barColors[metricKey] ?? "bg-foreground"} opacity-80`}
									style={{ width: `${widthPct}%` }}
								/>
							</div>
							<div className="w-14 text-right text-sm tabular-nums">
								{formatPct(val)}
							</div>
						</div>
					);
				})}
			</div>
		</div>
	);
};

export const CampaignComparison = ({
	rows: initialRows,
}: {
	readonly rows: readonly CampaignComparisonRow[];
}) => {
	const [sortKey, setSortKey] = useState<SortKey>("replyRate");
	const [sortDir, setSortDir] = useState<SortDir>("desc");
	const [selectedIds, setSelectedIds] = useState<Set<string>>(
		new Set(initialRows.map((r) => r.campaignId)),
	);

	const handleSort = useCallback(
		(key: SortKey) => {
			if (key === sortKey) {
				setSortDir((d) => (d === "asc" ? "desc" : "asc"));
			} else {
				setSortKey(key);
				setSortDir("desc");
			}
		},
		[sortKey],
	);

	const toggleSelect = useCallback((id: string) => {
		setSelectedIds((prev) => {
			const next = new Set(prev);
			if (next.has(id)) {
				next.delete(id);
			} else {
				next.add(id);
			}
			return next;
		});
	}, []);

	const selectAll = useCallback(() => {
		setSelectedIds(new Set(initialRows.map((r) => r.campaignId)));
	}, [initialRows]);

	const deselectAll = useCallback(() => {
		setSelectedIds(new Set());
	}, [initialRows]);

	const sortedRows = useMemo(() => {
		const filtered = initialRows.filter((r) =>
			selectedIds.has(r.campaignId),
		);
		const sorted = [...filtered].sort((a, b) => {
			const aVal = a[sortKey];
			const bVal = b[sortKey];
			if (typeof aVal === "string" && typeof bVal === "string") {
				return sortDir === "asc"
					? aVal.localeCompare(bVal)
					: bVal.localeCompare(aVal);
			}
			if (typeof aVal === "number" && typeof bVal === "number") {
				return sortDir === "asc" ? aVal - bVal : bVal - aVal;
			}
			return 0;
		});
		return sorted;
	}, [initialRows, selectedIds, sortKey, sortDir]);

	if (initialRows.length === 0) {
		return (
			<EmptyState
				icon={FolderKanbanIcon}
				title="No campaigns to compare"
				description="Campaign comparison data will appear here once campaigns have been dispatched."
			/>
		);
	}

	return (
		<div className="flex flex-col gap-6">
			{/* Campaign selector */}
			<Card className="border-border/70">
				<CardHeader className="gap-4">
					<div className="flex items-center justify-between">
						<div className="flex flex-col gap-1">
							<CardTitle className="flex items-center gap-2">
								<BarChart3Icon className="size-5" />
								Campaign Comparison
							</CardTitle>
							<CardDescription>
								Compare delivery, read, and reply metrics across campaigns.
								Click column headers to sort.
							</CardDescription>
						</div>
						<div className="flex items-center gap-2">
							<Button variant="outline" size="sm" onClick={selectAll}>
								Select all
							</Button>
							<Button variant="outline" size="sm" onClick={deselectAll}>
								Deselect all
							</Button>
							<Button
								variant="outline"
								size="sm"
								onClick={() => exportCsv(sortedRows)}
								disabled={sortedRows.length === 0}
							>
								<DownloadIcon className="mr-1.5 size-3.5" />
								Export CSV
							</Button>
						</div>
					</div>
				</CardHeader>
				<CardContent>
					{/* Checkbox multi-select */}
					<div className="mb-4 flex flex-wrap gap-2">
						{initialRows.map((row) => (
							<label
								key={row.campaignId}
								className="flex cursor-pointer items-center gap-1.5 rounded-md border border-border/70 px-2.5 py-1 text-sm transition-colors hover:bg-accent"
							>
								<input
									type="checkbox"
									checked={selectedIds.has(row.campaignId)}
									onChange={() => toggleSelect(row.campaignId)}
									className="size-3.5 accent-primary"
								/>
								<span>{row.campaignName}</span>
							</label>
						))}
					</div>

					{/* Comparison table */}
					{sortedRows.length === 0 ? (
						<div className="py-8 text-center text-sm text-muted-foreground">
							Select at least one campaign to compare.
						</div>
					) : (
						<Table>
							<TableHeader>
								<TableRow>
									{COLUMNS.map((col) => (
										<TableHead
											key={col.key}
											className={`cursor-pointer select-none ${
												col.align === "right" ? "text-right" : ""
											}`}
											onClick={() => handleSort(col.key)}
										>
											<span className="inline-flex items-center gap-1">
												{col.label}
												{sortKey === col.key ? (
													sortDir === "asc" ? (
														<ArrowUpIcon className="size-3" />
													) : (
														<ArrowDownIcon className="size-3" />
													)
												) : null}
											</span>
										</TableHead>
									))}
								</TableRow>
							</TableHeader>
							<TableBody>
								{sortedRows.map((row) => (
									<TableRow key={row.campaignId}>
										<TableCell className="font-medium">
											{row.campaignName}
										</TableCell>
										<TableCell className="text-right tabular-nums">
											{row.totalSent.toLocaleString()}
										</TableCell>
										<TableCell className="text-right tabular-nums">
											{row.totalDelivered.toLocaleString()}
										</TableCell>
										<TableCell className="text-right tabular-nums">
											{row.totalRead.toLocaleString()}
										</TableCell>
										<TableCell className="text-right tabular-nums">
											{row.totalReplied.toLocaleString()}
										</TableCell>
										<TableCell className="text-right tabular-nums">
											{formatPct(row.deliveryRate)}
										</TableCell>
										<TableCell className="text-right tabular-nums">
											{formatPct(row.readRate)}
										</TableCell>
										<TableCell className="text-right tabular-nums">
											{formatPct(row.replyRate)}
										</TableCell>
									</TableRow>
								))}
							</TableBody>
						</Table>
					)}
				</CardContent>
			</Card>

			{/* Bar chart visualizations */}
			{sortedRows.length > 0 && (
				<div className="grid gap-6 lg:grid-cols-3">
					<Card className="border-border/70">
						<CardHeader className="gap-2 pb-2">
							<CardTitle className="text-sm">Delivery Rate</CardTitle>
						</CardHeader>
						<CardContent>
							<ComparisonBarChart
								rows={sortedRows}
								metricKey="deliveryRate"
								metricLabel="Delivery rate"
							/>
						</CardContent>
					</Card>
					<Card className="border-border/70">
						<CardHeader className="gap-2 pb-2">
							<CardTitle className="text-sm">Read Rate</CardTitle>
						</CardHeader>
						<CardContent>
							<ComparisonBarChart
								rows={sortedRows}
								metricKey="readRate"
								metricLabel="Read rate"
							/>
						</CardContent>
					</Card>
					<Card className="border-border/70">
						<CardHeader className="gap-2 pb-2">
							<CardTitle className="text-sm">Reply Rate</CardTitle>
						</CardHeader>
						<CardContent>
							<ComparisonBarChart
								rows={sortedRows}
								metricKey="replyRate"
								metricLabel="Reply rate"
							/>
						</CardContent>
					</Card>
				</div>
			)}
		</div>
	);
};
