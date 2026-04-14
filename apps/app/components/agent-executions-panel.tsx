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
	ActivityIcon,
	AlertCircleIcon,
	CheckCircle2Icon,
	ClockIcon,
	XCircleIcon,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";

type AgentExecution = {
	readonly id: string;
	readonly agent_id: string;
	readonly agent_name: string;
	readonly conversation_id: string;
	readonly trigger_type: string;
	readonly status: string;
	readonly input_tokens: number;
	readonly output_tokens: number;
	readonly tool_calls: unknown[];
	readonly result: string | null;
	readonly error: string | null;
	readonly duration_ms: number | null;
	readonly created_at: string;
};

type AgentStats = {
	readonly agent_id: string;
	readonly agent_name: string;
	readonly execution_count_today: number;
	readonly execution_count_7d: number;
	readonly execution_count_30d: number;
	readonly avg_input_tokens: number;
	readonly avg_output_tokens: number;
	readonly avg_duration_ms: number;
	readonly tool_call_count: number;
	readonly failed_count: number;
};

// Approximate per-1k-token costs by provider (USD)
const TOKEN_COSTS: Record<string, { input: number; output: number }> = {
	anthropic: { input: 0.003, output: 0.015 },
	openai: { input: 0.0025, output: 0.01 },
	openrouter: { input: 0.003, output: 0.015 },
};

const estimateCost = (
	inputTokens: number,
	outputTokens: number,
	provider = "openrouter",
) => {
	const costs = TOKEN_COSTS[provider] ?? TOKEN_COSTS.openrouter;
	return (
		(inputTokens / 1000) * costs.input + (outputTokens / 1000) * costs.output
	);
};

const statusIcon = (status: string) => {
	switch (status) {
		case "completed":
			return <CheckCircle2Icon className="size-3.5 text-emerald-500" />;
		case "failed":
			return <XCircleIcon className="size-3.5 text-red-500" />;
		case "timeout":
			return <ClockIcon className="size-3.5 text-amber-500" />;
		default:
			return <AlertCircleIcon className="size-3.5 text-blue-500" />;
	}
};

const statusBadgeClass = (status: string) => {
	switch (status) {
		case "completed":
			return "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-800";
		case "failed":
			return "bg-red-50 text-red-700 border-red-200 dark:bg-red-950/30 dark:text-red-400 dark:border-red-800";
		case "timeout":
			return "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/30 dark:text-amber-400 dark:border-amber-800";
		default:
			return "bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/30 dark:text-blue-400 dark:border-blue-800";
	}
};

const formatDuration = (ms: number) => {
	if (ms < 1000) return `${ms}ms`;
	return `${(ms / 1000).toFixed(1)}s`;
};

const formatRelativeTime = (dateStr: string) => {
	const now = Date.now();
	const then = new Date(dateStr).getTime();
	const diffSec = Math.floor((now - then) / 1000);
	if (diffSec < 60) return "just now";
	if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
	if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
	return `${Math.floor(diffSec / 86400)}d ago`;
};

export const AgentExecutionsPanel = () => {
	const [executions, setExecutions] = useState<readonly AgentExecution[]>([]);
	const [agentStats, setAgentStats] = useState<readonly AgentStats[]>([]);
	const [loading, setLoading] = useState(true);

	const loadData = useCallback(async () => {
		try {
			const response = await fetch("/api/settings/agent-executions");
			if (!response.ok) return;
			const body = (await response.json()) as {
				executions?: AgentExecution[];
				agentStats?: AgentStats[];
			};
			if (body.executions) setExecutions(body.executions);
			if (body.agentStats) setAgentStats(body.agentStats);
		} catch {
			// Network error — ignore
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		void loadData();
	}, [loadData]);

	// Aggregate stats
	const totalExecutions7d = agentStats.reduce(
		(s, a) => s + a.execution_count_7d,
		0,
	);
	const totalTokens7d = agentStats.reduce(
		(s, a) =>
			s +
			a.avg_input_tokens * a.execution_count_7d +
			a.avg_output_tokens * a.execution_count_7d,
		0,
	);
	const totalToolCalls7d = agentStats.reduce(
		(s, a) => s + a.tool_call_count,
		0,
	);
	const _totalFailed7d = agentStats.reduce((s, a) => s + a.failed_count, 0);
	const estimatedCost7d = estimateCost(
		agentStats.reduce(
			(s, a) => s + a.avg_input_tokens * a.execution_count_7d,
			0,
		),
		agentStats.reduce(
			(s, a) => s + a.avg_output_tokens * a.execution_count_7d,
			0,
		),
	);

	const hasData = executions.length > 0 || agentStats.length > 0;

	if (loading) {
		return (
			<Card className="border-border/70 animate-pulse">
				<CardHeader>
					<div className="h-4 w-40 rounded bg-muted" />
					<div className="mt-1 h-3 w-60 rounded bg-muted" />
				</CardHeader>
				<CardContent>
					<div className="h-20 w-full rounded bg-muted" />
				</CardContent>
			</Card>
		);
	}

	return (
		<div className="flex flex-col gap-6">
			{/* Header */}
			<section className="space-y-1">
				<h2 className="text-xl font-semibold tracking-tight">
					Agent Execution History
				</h2>
				<p className="text-sm text-muted-foreground">
					Track agent execution performance, token usage, and tool call
					activity.
				</p>
			</section>

			{/* Summary stats */}
			{hasData ? (
				<>
					<div className="grid grid-cols-2 gap-4 md:grid-cols-4">
						<div className="space-y-1 rounded-lg border border-border/70 p-4 text-center">
							<p className="text-2xl font-semibold tabular-nums">
								{totalExecutions7d.toLocaleString()}
							</p>
							<p className="text-xs text-muted-foreground">Executions (7d)</p>
						</div>
						<div className="space-y-1 rounded-lg border border-border/70 p-4 text-center">
							<p className="text-2xl font-semibold tabular-nums">
								{totalTokens7d.toLocaleString()}
							</p>
							<p className="text-xs text-muted-foreground">Tokens (7d)</p>
						</div>
						<div className="space-y-1 rounded-lg border border-border/70 p-4 text-center">
							<p className="text-2xl font-semibold tabular-nums">
								${estimatedCost7d.toFixed(4)}
							</p>
							<p className="text-xs text-muted-foreground">Est. cost (7d)</p>
						</div>
						<div className="space-y-1 rounded-lg border border-border/70 p-4 text-center">
							<p className="text-2xl font-semibold tabular-nums">
								{totalToolCalls7d.toLocaleString()}
							</p>
							<p className="text-xs text-muted-foreground">Tool calls (7d)</p>
						</div>
					</div>

					{/* Per-agent stats */}
					{agentStats.length > 0 && (
						<Card className="border-border/70">
							<CardHeader>
								<CardTitle className="text-base">Execution by Agent</CardTitle>
								<CardDescription>
									Breakdown of execution counts, token usage, and tool calls per
									agent.
								</CardDescription>
							</CardHeader>
							<CardContent>
								<div className="space-y-4">
									{agentStats.map((stat) => (
										<div
											className="flex items-center justify-between gap-4 rounded-lg border border-border/70 p-4"
											key={stat.agent_id}
										>
											<div className="flex flex-col gap-1">
												<span className="font-medium">{stat.agent_name}</span>
												<div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
													<span>Today: {stat.execution_count_today}</span>
													<span>7d: {stat.execution_count_7d}</span>
													<span>30d: {stat.execution_count_30d}</span>
												</div>
											</div>
											<div className="flex flex-col items-end gap-1 text-right text-xs">
												<span className="text-muted-foreground">
													Avg tokens:{" "}
													{stat.avg_input_tokens + stat.avg_output_tokens}
												</span>
												<span className="text-muted-foreground">
													Tool calls: {stat.tool_call_count}
												</span>
												{stat.failed_count > 0 && (
													<span className="text-red-500">
														{stat.failed_count} failed
													</span>
												)}
											</div>
										</div>
									))}
								</div>
							</CardContent>
						</Card>
					)}

					{/* Recent executions */}
					<Card className="border-border/70">
						<CardHeader>
							<div className="flex items-center gap-2">
								<ActivityIcon className="size-4 text-muted-foreground" />
								<CardTitle className="text-base">Recent Executions</CardTitle>
							</div>
							<CardDescription>
								Last {executions.length} agent executions across all agents.
							</CardDescription>
						</CardHeader>
						<CardContent>
							<div className="space-y-3">
								{executions.slice(0, 20).map((exec) => (
									<div
										className="flex items-start justify-between gap-4 rounded-lg border border-border/70 p-3"
										key={exec.id}
									>
										<div className="flex items-start gap-3">
											{statusIcon(exec.status)}
											<div className="flex flex-col gap-0.5">
												<div className="flex items-center gap-2">
													<span className="font-medium text-sm">
														{exec.agent_name}
													</span>
													<Badge
														className={`text-[10px] ${statusBadgeClass(exec.status)}`}
														variant="outline"
													>
														{exec.status}
													</Badge>
												</div>
												<span className="text-xs text-muted-foreground">
													{exec.trigger_type} &middot;{" "}
													{formatRelativeTime(exec.created_at)}
												</span>
												{exec.error && (
													<span className="text-xs text-red-500">
														{exec.error}
													</span>
												)}
											</div>
										</div>
										<div className="flex flex-col items-end gap-0.5 text-right text-xs text-muted-foreground">
											{exec.duration_ms != null && (
												<span>{formatDuration(exec.duration_ms)}</span>
											)}
											<span>
												{exec.input_tokens + exec.output_tokens} tokens
											</span>
											{exec.tool_calls.length > 0 && (
												<span>{exec.tool_calls.length} tool calls</span>
											)}
										</div>
									</div>
								))}
							</div>
						</CardContent>
					</Card>
				</>
			) : (
				<Card className="border-border/70">
					<CardContent className="flex flex-col items-center justify-center py-12 text-center">
						<ActivityIcon className="size-8 text-muted-foreground mb-3" />
						<p className="text-sm font-medium">No executions yet</p>
						<p className="text-xs text-muted-foreground mt-1">
							Agent executions will appear here once Margaret starts processing
							conversations.
						</p>
					</CardContent>
				</Card>
			)}
		</div>
	);
};
