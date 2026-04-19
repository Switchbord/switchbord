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
import type { Conversation } from "@repo/domain";
import { UsersIcon } from "lucide-react";
import { useMemo } from "react";

export interface OperatorPerformanceRow {
	readonly operatorId: string;
	readonly operatorName: string;
	readonly operatorEmail: string;
	readonly messagesHandled: number;
	readonly avgResponseMinutes: number;
	readonly resolutionRate: number;
}

const formatAvgResponse = (minutes: number): string => {
	if (minutes < 1) return "< 1 min";
	if (minutes < 60) return `${Math.round(minutes)} min`;
	const hours = Math.floor(minutes / 60);
	const mins = Math.round(minutes % 60);
	return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
};

const resolutionRateVariant = (rate: number) => {
	if (rate >= 80) return "secondary" as const;
	if (rate >= 50) return "outline" as const;
	return "destructive" as const;
};

export const OperatorPerformanceTab = ({
	data,
}: {
	readonly data: readonly OperatorPerformanceRow[];
}) => {
	const summary = useMemo(() => {
		if (data.length === 0) return null;
		const totalMessages = data.reduce((s, r) => s + r.messagesHandled, 0);
		const avgResolution =
			data.reduce((s, r) => s + r.resolutionRate, 0) / data.length;
		const avgResponse =
			data.reduce((s, r) => s + r.avgResponseMinutes, 0) / data.length;
		return { totalMessages, avgResolution, avgResponse };
	}, [data]);

	if (data.length === 0) {
		return (
			<EmptyState
				icon={UsersIcon}
				title="No operator performance data"
				description="Performance metrics will appear here once operators are assigned to conversations and messages are exchanged."
			/>
		);
	}

	return (
		<div className="flex flex-col gap-6">
			{summary && (
				<div className="grid gap-4 md:grid-cols-3">
					<Card className="border-border/70">
						<CardHeader className="gap-2">
							<CardDescription>Total messages handled</CardDescription>
							<CardTitle className="text-2xl font-semibold tracking-tight">
								{summary.totalMessages.toLocaleString()}
							</CardTitle>
						</CardHeader>
						<CardContent className="text-sm text-muted-foreground">
							Across all operators in this workspace.
						</CardContent>
					</Card>
					<Card className="border-border/70">
						<CardHeader className="gap-2">
							<CardDescription>Avg resolution rate</CardDescription>
							<CardTitle className="text-2xl font-semibold tracking-tight">
								{Math.round(summary.avgResolution)}%
							</CardTitle>
						</CardHeader>
						<CardContent className="flex flex-col gap-2">
							<Progress value={summary.avgResolution} />
							<p className="text-sm text-muted-foreground">
								Conversations moved to resolved status.
							</p>
						</CardContent>
					</Card>
					<Card className="border-border/70">
						<CardHeader className="gap-2">
							<CardDescription>Avg first response</CardDescription>
							<CardTitle className="text-2xl font-semibold tracking-tight">
								{formatAvgResponse(summary.avgResponse)}
							</CardTitle>
						</CardHeader>
						<CardContent className="text-sm text-muted-foreground">
							Mean time from assignment to first operator reply.
						</CardContent>
					</Card>
				</div>
			)}

			<Card className="border-border/70">
				<CardHeader className="gap-4">
					<CardTitle>Operator breakdown</CardTitle>
					<CardDescription>
						Messages handled, response times, and resolution rates per
						operator.
					</CardDescription>
				</CardHeader>
				<CardContent>
					<Table>
						<TableHeader>
							<TableRow>
								<TableHead>Operator</TableHead>
								<TableHead className="text-right">Messages</TableHead>
								<TableHead className="text-right">Avg Response</TableHead>
								<TableHead className="text-right">Resolution Rate</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{data.map((row) => (
								<TableRow key={row.operatorId}>
									<TableCell>
										<div className="flex flex-col gap-0.5">
											<span className="font-medium">
												{row.operatorName}
											</span>
											<span className="text-xs text-muted-foreground">
												{row.operatorEmail}
											</span>
										</div>
									</TableCell>
									<TableCell className="text-right tabular-nums">
										{row.messagesHandled.toLocaleString()}
									</TableCell>
									<TableCell className="text-right tabular-nums">
										{formatAvgResponse(row.avgResponseMinutes)}
									</TableCell>
									<TableCell className="text-right">
										<Badge variant={resolutionRateVariant(row.resolutionRate)}>
											{Math.round(row.resolutionRate)}%
										</Badge>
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
