"use client";

import { Badge } from "@repo/design-system/components/ui/badge";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@repo/design-system/components/ui/table";
import {
	BarChart3Icon,
	ClockIcon,
	DollarSignIcon,
	FlaskConicalIcon,
	StarIcon,
	TrendingUpIcon,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";

// ─── Types ───

type PerformanceSummary = {
	readonly avg_user_rating: number | null;
	readonly avg_auto_score: number | null;
	readonly avg_latency_ms: number | null;
	readonly avg_total_latency_ms: number | null;
	readonly total_input_tokens: number;
	readonly total_output_tokens: number;
	readonly total_runs: number;
	readonly estimated_cost_usd: number;
};

type ModelComparisonEntry = {
	readonly model: string;
	readonly avg_user_rating: number | null;
	readonly avg_auto_score: number | null;
	readonly avg_latency_ms: number | null;
	readonly avg_input_tokens: number;
	readonly avg_output_tokens: number;
	readonly estimated_cost_usd: number;
	readonly run_count: number;
};

type ABTestEntry = {
	readonly id: string;
	readonly agent_id: string;
	readonly model_a: string;
	readonly model_b: string;
	readonly traffic_split: number;
	readonly is_active: boolean;
	readonly created_at: string;
};

// ─── Helpers ───

const formatLatency = (ms: number | null) => {
	if (ms == null) return "—";
	if (ms < 1000) return `${ms}ms`;
	return `${(ms / 1000).toFixed(1)}s`;
};

const formatRating = (val: number | null) => {
	if (val == null) return "—";
	return val.toFixed(1);
};

const formatScore = (val: number | null) => {
	if (val == null) return "—";
	return `${(val * 100).toFixed(0)}%`;
};

const formatCost = (usd: number) => {
	if (usd < 0.01) return `$${usd.toFixed(4)}`;
	return `$${usd.toFixed(2)}`;
};

const formatTokens = (n: number) => {
	if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
	if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
	return String(n);
};

// ─── Component ───

interface AgentEvaluationDashboardProps {
	readonly agentId: string;
	readonly workspaceId: string;
}

export const AgentEvaluationDashboard = ({
	agentId,
	workspaceId,
}: AgentEvaluationDashboardProps) => {
	const [summary, setSummary] = useState<PerformanceSummary | null>(null);
	const [modelComparison, setModelComparison] = useState<
		readonly ModelComparisonEntry[]
	>([]);
	const [abTests, setAbTests] = useState<readonly ABTestEntry[]>([]);
	const [loading, setLoading] = useState(true);

	const loadData = useCallback(async () => {
		try {
			const [summaryRes, modelRes, abRes] = await Promise.all([
				fetch(
					`/api/agents/${agentId}/evaluation?workspaceId=${workspaceId}`,
				),
				fetch(
					`/api/agents/evaluation/model-comparison?workspaceId=${workspaceId}`,
				),
				fetch(`/api/agents/evaluation/ab-tests?workspaceId=${workspaceId}`),
			]);

			if (summaryRes.ok) {
				const body = (await summaryRes.json()) as {
					summary?: PerformanceSummary;
				};
				if (body.summary) setSummary(body.summary);
			}
			if (modelRes.ok) {
				const body = (await modelRes.json()) as {
					models?: ModelComparisonEntry[];
				};
				if (body.models) setModelComparison(body.models);
			}
			if (abRes.ok) {
				const body = (await abRes.json()) as {
					tests?: ABTestEntry[];
				};
				if (body.tests) setAbTests(body.tests);
			}
		} catch {
			// Network error — ignore
		} finally {
			setLoading(false);
		}
	}, [agentId, workspaceId]);

	useEffect(() => {
		void loadData();
	}, [loadData]);

	if (loading) {
		return (
			<div className="flex items-center justify-center py-12 text-muted-foreground">
				<p className="text-sm">Loading evaluation data…</p>
			</div>
		);
	}

	const hasData = summary && summary.total_runs > 0;
	const activeTests = abTests.filter((t) => t.is_active);

	return (
		<div className="flex flex-col gap-6">
			{/* Performance summary cards */}
			<section className="space-y-1">
				<h3 className="text-base font-semibold tracking-tight">
					Performance Summary
				</h3>
				<p className="text-sm text-muted-foreground">
					Agent quality and latency metrics aggregated from evaluation data.
				</p>
			</section>

			{hasData ? (
				<div className="grid grid-cols-2 gap-4 md:grid-cols-4">
					<div className="space-y-1 rounded-lg border border-border/70 p-4 text-center">
						<div className="flex items-center justify-center gap-1.5">
							<StarIcon className="size-4 text-amber-500" />
							<p className="text-2xl font-semibold tabular-nums">
								{formatRating(summary.avg_user_rating)}
							</p>
						</div>
						<p className="text-xs text-muted-foreground">Avg Rating</p>
					</div>
					<div className="space-y-1 rounded-lg border border-border/70 p-4 text-center">
						<div className="flex items-center justify-center gap-1.5">
							<ClockIcon className="size-4 text-blue-500" />
							<p className="text-2xl font-semibold tabular-nums">
								{formatLatency(summary.avg_latency_ms)}
							</p>
						</div>
						<p className="text-xs text-muted-foreground">Avg Latency</p>
					</div>
					<div className="space-y-1 rounded-lg border border-border/70 p-4 text-center">
						<div className="flex items-center justify-center gap-1.5">
							<DollarSignIcon className="size-4 text-emerald-500" />
							<p className="text-2xl font-semibold tabular-nums">
								{formatCost(summary.estimated_cost_usd)}
							</p>
						</div>
						<p className="text-xs text-muted-foreground">Est. Cost</p>
					</div>
					<div className="space-y-1 rounded-lg border border-border/70 p-4 text-center">
						<div className="flex items-center justify-center gap-1.5">
							<TrendingUpIcon className="size-4 text-violet-500" />
							<p className="text-2xl font-semibold tabular-nums">
								{summary.total_runs.toLocaleString()}
							</p>
						</div>
						<p className="text-xs text-muted-foreground">Total Runs</p>
					</div>
				</div>
			) : (
				<Card className="border-border/70">
					<CardContent className="flex flex-col items-center justify-center py-8 text-center">
						<BarChart3Icon className="mb-3 size-8 text-muted-foreground opacity-40" />
						<p className="text-sm font-medium">No evaluation data yet</p>
						<p className="mt-1 text-xs text-muted-foreground">
							Evaluation metrics will appear here once the agent has been
							evaluated.
						</p>
					</CardContent>
				</Card>
			)}

			{/* Model comparison table */}
			{modelComparison.length > 0 && (
				<Card className="border-border/70">
					<CardHeader>
						<div className="flex items-center gap-2">
							<BarChart3Icon className="size-4 text-muted-foreground" />
							<CardTitle className="text-base">
								Model Comparison
							</CardTitle>
						</div>
						<CardDescription>
							Performance across models — helps decide which model to
							use.
						</CardDescription>
					</CardHeader>
					<CardContent>
						<Table>
							<TableHeader>
								<TableRow>
									<TableHead>Model</TableHead>
									<TableHead className="text-right">
										Avg Rating
									</TableHead>
									<TableHead className="text-right">
										Quality
									</TableHead>
									<TableHead className="text-right">
										Avg Latency
									</TableHead>
									<TableHead className="text-right">
										Avg Tokens
									</TableHead>
									<TableHead className="text-right">
										Cost
									</TableHead>
									<TableHead className="text-right">
										Runs
									</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{modelComparison.map((entry) => (
									<TableRow key={entry.model}>
										<TableCell className="font-medium">
											{entry.model}
										</TableCell>
										<TableCell className="text-right tabular-nums">
											{formatRating(entry.avg_user_rating)}
										</TableCell>
										<TableCell className="text-right tabular-nums">
											{formatScore(entry.avg_auto_score)}
										</TableCell>
										<TableCell className="text-right tabular-nums">
											{formatLatency(entry.avg_latency_ms)}
										</TableCell>
										<TableCell className="text-right tabular-nums">
											{formatTokens(
												entry.avg_input_tokens +
													entry.avg_output_tokens,
											)}
										</TableCell>
										<TableCell className="text-right tabular-nums">
											{formatCost(entry.estimated_cost_usd)}
										</TableCell>
										<TableCell className="text-right tabular-nums">
											{entry.run_count.toLocaleString()}
										</TableCell>
									</TableRow>
								))}
							</TableBody>
						</Table>
					</CardContent>
				</Card>
			)}

			{/* A/B test status */}
			<Card className="border-border/70">
				<CardHeader>
					<div className="flex items-center gap-2">
						<FlaskConicalIcon className="size-4 text-muted-foreground" />
						<CardTitle className="text-base">A/B Tests</CardTitle>
					</div>
					<CardDescription>
						Active and past model comparison tests for this agent.
					</CardDescription>
				</CardHeader>
				<CardContent>
					{abTests.length === 0 ? (
						<div className="flex flex-col items-center justify-center py-8 text-center text-muted-foreground">
							<FlaskConicalIcon className="mb-2 size-6 opacity-40" />
							<p className="text-sm">No A/B tests configured</p>
							<p className="mt-1 text-xs">
								Create an A/B test to compare model performance.
							</p>
						</div>
					) : (
						<Table>
							<TableHeader>
								<TableRow>
									<TableHead>Status</TableHead>
									<TableHead>Model A</TableHead>
									<TableHead>Model B</TableHead>
									<TableHead className="text-right">
										Traffic Split
									</TableHead>
									<TableHead className="text-right">
										Created
									</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{abTests.map((test) => (
									<TableRow key={test.id}>
										<TableCell>
											<Badge
												variant={
													test.is_active
														? "default"
														: "secondary"
												}
												className="text-[10px]"
											>
												{test.is_active
													? "Active"
													: "Inactive"}
											</Badge>
										</TableCell>
										<TableCell className="font-medium">
											{test.model_a}
										</TableCell>
										<TableCell className="font-medium">
											{test.model_b}
										</TableCell>
										<TableCell className="text-right tabular-nums">
											{Math.round(
												test.traffic_split * 100,
											)}
											% /{" "}
											{Math.round(
												(1 - test.traffic_split) * 100,
											)}
											%
										</TableCell>
										<TableCell className="text-right text-xs text-muted-foreground">
											{new Date(
												test.created_at,
											).toLocaleDateString()}
										</TableCell>
									</TableRow>
								))}
							</TableBody>
						</Table>
					)}
				</CardContent>
			</Card>

			{/* Additional detail: auto score + token breakdown */}
			{hasData && summary.avg_auto_score != null && (
				<div className="rounded-lg border border-border/70 p-4">
					<div className="flex items-center justify-between">
						<span className="text-sm font-medium">
							Automated Quality Score
						</span>
						<span className="text-lg font-semibold tabular-nums">
							{formatScore(summary.avg_auto_score)}
						</span>
					</div>
					<div className="mt-2 h-2 overflow-hidden rounded-full bg-secondary">
						<div
							className="h-full rounded-full bg-emerald-500 transition-all"
							style={{
								width: `${(summary.avg_auto_score * 100).toFixed(0)}%`,
							}}
						/>
					</div>
				</div>
			)}
		</div>
	);
};
