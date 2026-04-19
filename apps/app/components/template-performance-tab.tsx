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
import { ScanTextIcon } from "lucide-react";
import { useMemo } from "react";

export interface TemplatePerformanceRow {
	readonly templateId: string;
	readonly templateName: string;
	readonly timesUsed: number;
	readonly deliveryRate: number;
	readonly readRate: number;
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
		return { totalUsed, avgDelivery, avgRead };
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
				<div className="grid gap-4 md:grid-cols-3">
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
				</div>
			)}

			<Card className="border-border/70">
				<CardHeader className="gap-4">
					<CardTitle>Template breakdown</CardTitle>
					<CardDescription>
						Usage, delivery, and read rates per template.
					</CardDescription>
				</CardHeader>
				<CardContent>
					<Table>
						<TableHeader>
							<TableRow>
								<TableHead>Template</TableHead>
								<TableHead className="text-right">Times Used</TableHead>
								<TableHead className="text-right">Delivery Rate</TableHead>
								<TableHead className="text-right">Read Rate</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{data.map((row) => (
								<TableRow key={row.templateId}>
									<TableCell>
										<span className="font-medium">{row.templateName}</span>
									</TableCell>
									<TableCell className="text-right tabular-nums">
										{row.timesUsed.toLocaleString()}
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
												value={row.readRate}
											/>
											<span className="tabular-nums text-sm">
												{Math.round(row.readRate)}%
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
