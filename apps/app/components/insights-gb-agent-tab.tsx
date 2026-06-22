"use client";

/**
 * BORD-741: /insights "GB-Agent" panel.
 *
 * Client component that fetches /api/insights/gb-agent (workspace-scoped,
 * resolved server-side from the operator session). Renders the GB-Agent rollout
 * + refinement analytics: request/completion/timeout/failure tiles, the
 * outcome breakdown (sent_unmodified / sent_modified / rejected / abandoned /
 * timeout / failed), the edit-distance distribution, time-to-send percentiles,
 * and per-operator / per-mode rollups. No cost-control gate — usage is just
 * visible. Reads the SSR channel/date-range searchParams so it re-fetches on
 * navigation, mirroring the other insights tabs.
 */

import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import {
	Bar,
	BarChart,
	CartesianGrid,
	ResponsiveContainer,
	Tooltip,
	XAxis,
	YAxis,
} from "recharts";

type GroupAggregate = {
	requests: number;
	completions: number;
	timeouts: number;
	failures: number;
	sentUnmodified: number;
	sentModified: number;
	rejected: number;
	abandoned: number;
};

interface GbAgentInsights {
	summary: {
		requests: number;
		completions: number;
		timeouts: number;
		failures: number;
		completionRate: number | null;
		timeoutRate: number | null;
		failureRate: number | null;
	};
	outcomes: {
		sentUnmodified: number;
		sentModified: number;
		rejected: number;
		abandoned: number;
		timeout: number;
		failed: number;
		modificationRate: number | null;
		rejectionRate: number | null;
	};
	editDistance: {
		buckets: { label: string; count: number }[];
		avgRatio: number | null;
		editedCount: number;
	};
	timeToSendMs: {
		p50: number | null;
		p90: number | null;
		p99: number | null;
		avg: number | null;
		count: number;
	};
	byOperator: ({ operator: string } & GroupAggregate)[];
	byMode: ({ mode: string } & GroupAggregate)[];
}

const numberFmt = (n: number | null | undefined): string =>
	typeof n === "number" && Number.isFinite(n) ? n.toLocaleString("en-US") : "—";

const pctFmt = (n: number | null | undefined): string =>
	typeof n === "number" && Number.isFinite(n)
		? `${(n * 100).toFixed(1)}%`
		: "—";

const msFmt = (n: number | null | undefined): string => {
	if (typeof n !== "number" || !Number.isFinite(n)) return "—";
	if (n < 1000) return `${Math.round(n)} ms`;
	return `${(n / 1000).toFixed(1)} s`;
};

const buildQuery = (searchParams: URLSearchParams): string => {
	const params = new URLSearchParams();
	for (const key of ["from", "to", "days"]) {
		const v = searchParams.get(key);
		if (v) params.set(key, v);
	}
	const days = searchParams.get("days");
	if (days) params.set("sinceDays", days);
	const qs = params.toString();
	return qs ? `?${qs}` : "";
};

const OUTCOME_FILLS: Record<string, string> = {
	sent_unmodified: "#22c55e",
	sent_modified: "#3b82f6",
	rejected: "#ef4444",
	abandoned: "#f59e0b",
	timeout: "#a855f7",
	failed: "#6b7280",
};

export function GbAgentTab() {
	const searchParams = useSearchParams();
	const spString = searchParams?.toString() ?? "";

	const [data, setData] = useState<GbAgentInsights | null>(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		let cancelled = false;
		setLoading(true);
		setError(null);
		const sp = new URLSearchParams(spString);
		fetch(`/api/insights/gb-agent${buildQuery(sp)}`)
			.then((res) => {
				if (!res.ok) throw new Error("request_failed");
				return res.json();
			})
			.then((json: GbAgentInsights) => {
				if (!cancelled) setData(json);
			})
			.catch(() => {
				if (!cancelled) setError("Failed to load GB-Agent insights.");
			})
			.finally(() => {
				if (!cancelled) setLoading(false);
			});
		return () => {
			cancelled = true;
		};
	}, [spString]);

	if (loading) {
		return <p className="text-sm text-muted-foreground">Loading…</p>;
	}
	if (error) {
		return <p className="text-sm text-destructive">{error}</p>;
	}
	if (!data || data.summary.requests === 0) {
		return (
			<p className="text-sm text-muted-foreground">
				No GB-Agent activity in this window.
			</p>
		);
	}

	const tiles: { label: string; value: string; sub?: string }[] = [
		{
			label: "Requests",
			value: numberFmt(data.summary.requests),
			sub: "GB-Agent draft runs",
		},
		{
			label: "Completions",
			value: numberFmt(data.summary.completions),
			sub: pctFmt(data.summary.completionRate),
		},
		{
			label: "Timeouts",
			value: numberFmt(data.summary.timeouts),
			sub: pctFmt(data.summary.timeoutRate),
		},
		{
			label: "Failures",
			value: numberFmt(data.summary.failures),
			sub: pctFmt(data.summary.failureRate),
		},
	];

	const outcomeRows: { key: string; label: string; count: number }[] = [
		{
			key: "sent_unmodified",
			label: "Sent unmodified",
			count: data.outcomes.sentUnmodified,
		},
		{
			key: "sent_modified",
			label: "Sent modified",
			count: data.outcomes.sentModified,
		},
		{ key: "rejected", label: "Rejected", count: data.outcomes.rejected },
		{ key: "abandoned", label: "Abandoned", count: data.outcomes.abandoned },
		{ key: "timeout", label: "Timeout", count: data.outcomes.timeout },
		{ key: "failed", label: "Failed", count: data.outcomes.failed },
	];
	const outcomeTotal = outcomeRows.reduce((acc, row) => acc + row.count, 0);

	return (
		<div className="flex flex-col gap-6">
			<div className="grid grid-cols-2 gap-4 md:grid-cols-4">
				{tiles.map((tile) => (
					<Card className="border-border/70" key={tile.label}>
						<CardHeader className="pb-2">
							<CardDescription>{tile.label}</CardDescription>
							<CardTitle className="text-2xl tabular-nums">
								{tile.value}
							</CardTitle>
						</CardHeader>
						{tile.sub ? (
							<CardContent className="pt-0 text-xs text-muted-foreground">
								{tile.sub}
							</CardContent>
						) : null}
					</Card>
				))}
			</div>

			<Card className="border-border/70">
				<CardHeader>
					<CardTitle className="text-base">Outcome breakdown</CardTitle>
					<CardDescription>
						How operators acted on GB-Agent drafts. Modification rate{" "}
						{pctFmt(data.outcomes.modificationRate)} · rejection rate{" "}
						{pctFmt(data.outcomes.rejectionRate)}.
					</CardDescription>
				</CardHeader>
				<CardContent>
					<div className="overflow-hidden rounded-lg border border-border/70">
						<table className="w-full text-sm">
							<thead className="bg-muted/50 text-xs text-muted-foreground">
								<tr>
									<th className="px-3 py-2 text-left font-medium">Outcome</th>
									<th className="px-3 py-2 text-right font-medium">Count</th>
									<th className="px-3 py-2 text-right font-medium">Share</th>
								</tr>
							</thead>
							<tbody className="divide-y divide-border/70">
								{outcomeRows.map((row) => (
									<tr key={row.key}>
										<td className="px-3 py-2">
											<span className="inline-flex items-center gap-2">
												<span
													className="inline-block size-3 rounded-sm"
													style={{ backgroundColor: OUTCOME_FILLS[row.key] }}
												/>
												<span>{row.label}</span>
											</span>
										</td>
										<td className="px-3 py-2 text-right tabular-nums">
											{numberFmt(row.count)}
										</td>
										<td className="px-3 py-2 text-right tabular-nums text-muted-foreground">
											{outcomeTotal > 0
												? `${((row.count / outcomeTotal) * 100).toFixed(1)}%`
												: "—"}
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				</CardContent>
			</Card>

			<div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
				<Card className="border-border/70">
					<CardHeader>
						<CardTitle className="text-base">
							Edit-distance distribution
						</CardTitle>
						<CardDescription>
							Refinement applied before sending ({data.editDistance.editedCount}{" "}
							edited · avg {pctFmt(data.editDistance.avgRatio)} of chars
							changed).
						</CardDescription>
					</CardHeader>
					<CardContent className="h-64">
						<ResponsiveContainer width="100%" height="100%">
							<BarChart data={data.editDistance.buckets}>
								<CartesianGrid strokeDasharray="3 3" />
								<XAxis dataKey="label" />
								<YAxis allowDecimals={false} />
								<Tooltip />
								<Bar dataKey="count" fill="#3b82f6" name="Drafts" />
							</BarChart>
						</ResponsiveContainer>
					</CardContent>
				</Card>

				<Card className="border-border/70">
					<CardHeader>
						<CardTitle className="text-base">Time to send</CardTitle>
						<CardDescription>
							Operator decision latency over {data.timeToSendMs.count} drafts.
						</CardDescription>
					</CardHeader>
					<CardContent>
						<div className="grid grid-cols-2 gap-4 md:grid-cols-4">
							{[
								{ label: "p50", value: data.timeToSendMs.p50 },
								{ label: "p90", value: data.timeToSendMs.p90 },
								{ label: "p99", value: data.timeToSendMs.p99 },
								{ label: "avg", value: data.timeToSendMs.avg },
							].map((stat) => (
								<div key={stat.label}>
									<p className="text-xs text-muted-foreground">{stat.label}</p>
									<p className="text-lg tabular-nums">{msFmt(stat.value)}</p>
								</div>
							))}
						</div>
					</CardContent>
				</Card>
			</div>

			<Card className="border-border/70">
				<CardHeader>
					<CardTitle className="text-base">By mode</CardTitle>
					<CardDescription>
						Responder type (Response AI vs campaign).
					</CardDescription>
				</CardHeader>
				<CardContent>
					<GroupTable rows={data.byMode.map((r) => ({ key: r.mode, ...r }))} />
				</CardContent>
			</Card>

			<Card className="border-border/70">
				<CardHeader>
					<CardTitle className="text-base">By operator / agent</CardTitle>
					<CardDescription>
						Per-agent rollout + refinement correlation keys.
					</CardDescription>
				</CardHeader>
				<CardContent>
					<GroupTable
						rows={data.byOperator.map((r) => ({ key: r.operator, ...r }))}
					/>
				</CardContent>
			</Card>
		</div>
	);
}

function GroupTable({ rows }: { rows: ({ key: string } & GroupAggregate)[] }) {
	if (rows.length === 0) {
		return <p className="text-sm text-muted-foreground">No data.</p>;
	}
	return (
		<div className="overflow-hidden rounded-lg border border-border/70">
			<table className="w-full text-sm">
				<thead className="bg-muted/50 text-xs text-muted-foreground">
					<tr>
						<th className="px-3 py-2 text-left font-medium">Key</th>
						<th className="px-3 py-2 text-right font-medium">Requests</th>
						<th className="px-3 py-2 text-right font-medium">Completions</th>
						<th className="px-3 py-2 text-right font-medium">Modified</th>
						<th className="px-3 py-2 text-right font-medium">Rejected</th>
						<th className="px-3 py-2 text-right font-medium">Abandoned</th>
					</tr>
				</thead>
				<tbody className="divide-y divide-border/70">
					{rows.map((row) => (
						<tr key={row.key}>
							<td className="px-3 py-2 font-medium">{row.key}</td>
							<td className="px-3 py-2 text-right tabular-nums">
								{numberFmt(row.requests)}
							</td>
							<td className="px-3 py-2 text-right tabular-nums">
								{numberFmt(row.completions)}
							</td>
							<td className="px-3 py-2 text-right tabular-nums">
								{numberFmt(row.sentModified)}
							</td>
							<td className="px-3 py-2 text-right tabular-nums">
								{numberFmt(row.rejected)}
							</td>
							<td className="px-3 py-2 text-right tabular-nums">
								{numberFmt(row.abandoned)}
							</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}
