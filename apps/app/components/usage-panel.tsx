import type { UsageStats } from "@repo/database";
import { Badge } from "@repo/design-system/components/ui/badge";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";

const StatCard = ({
	label,
	value,
	subtext,
}: {
	label: string;
	value: number;
	subtext?: string;
}) => (
	<Card>
		<CardContent className="pt-6">
			<p className="text-3xl font-semibold tabular-nums">
				{value.toLocaleString()}
			</p>
			<p className="mt-1 text-sm text-muted-foreground">{label}</p>
			{subtext ? (
				<p className="mt-1 text-xs text-destructive">{subtext}</p>
			) : null}
		</CardContent>
	</Card>
);

export const UsagePanel = ({ stats }: { stats: UsageStats }) => {
	return (
		<div className="grid gap-6">
			{/* Plan card */}
			<Card>
				<CardHeader>
					<CardTitle>Current plan</CardTitle>
				</CardHeader>
				<CardContent>
					<div className="flex items-center justify-between">
						<div>
							<p className="text-2xl font-semibold">Alpha</p>
							<p className="text-sm text-muted-foreground">
								Unlimited usage during alpha. No billing yet.
							</p>
						</div>
						<Badge>Active</Badge>
					</div>
				</CardContent>
			</Card>

			{/* Stats grid */}
			<div className="grid gap-4 sm:grid-cols-3">
				<StatCard
					label="Messages sent this month"
					value={stats.messagesSentThisMonth}
				/>
				<StatCard
					label="Messages sent (30 days)"
					value={stats.messagesSentLast30Days}
				/>
				<StatCard
					label="Jobs processed"
					value={stats.outboxJobsSuccess}
					subtext={
						stats.outboxJobsFailed > 0
							? `${stats.outboxJobsFailed} failed`
							: undefined
					}
				/>
			</div>

			{/* Outbox breakdown */}
			<Card>
				<CardHeader>
					<CardTitle className="text-base">Outbox jobs</CardTitle>
					<CardDescription>Last 1,000 jobs by status</CardDescription>
				</CardHeader>
				<CardContent>
					<div className="flex gap-6">
						<div className="text-center">
							<p className="text-2xl font-semibold text-emerald-600">
								{stats.outboxJobsSuccess.toLocaleString()}
							</p>
							<p className="text-xs text-muted-foreground">Completed</p>
						</div>
						<div className="text-center">
							<p className="text-2xl font-semibold text-destructive">
								{stats.outboxJobsFailed.toLocaleString()}
							</p>
							<p className="text-xs text-muted-foreground">Failed</p>
						</div>
						<div className="text-center">
							<p className="text-2xl font-semibold">
								{stats.outboxJobsPending.toLocaleString()}
							</p>
							<p className="text-xs text-muted-foreground">Pending</p>
						</div>
					</div>
				</CardContent>
			</Card>

			{/* Future billing */}
			<Card className="border-dashed">
				<CardContent className="py-8 text-center">
					<p className="text-sm text-muted-foreground">
						Invoice history and payment methods will appear here when billing is
						enabled.
					</p>
				</CardContent>
			</Card>
		</div>
	);
};
