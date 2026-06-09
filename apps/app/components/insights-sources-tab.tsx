"use client";

/**
 * BORD-850: /insights "Sources" tab.
 *
 * Client component that fetches /api/insights/sources (the SSR page already
 * drives channel + date-range via searchParams; we read those here and pass
 * them through). Renders a daily stacked bar chart of started conversations by
 * first-touch source, plus an expandable per-source drill-down breakdown.
 */

import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Fragment, useCallback, useEffect, useState } from "react";
import {
	Bar,
	BarChart,
	CartesianGrid,
	Legend,
	ResponsiveContainer,
	Tooltip,
	XAxis,
	YAxis,
} from "recharts";

type SourceKey = "organic" | "campaign" | "meta_ad";

interface SourcesDayRow {
	date: string;
	organic: number;
	campaign: number;
	meta_ad: number;
}

interface BreakdownRow {
	id: string;
	name: string;
	total: number;
	byDay: { date: string; count: number }[];
}

const SOURCE_FILLS: Record<SourceKey, string> = {
	organic: "#94a3b8",
	campaign: "#6366f1",
	meta_ad: "#f59e0b",
};

const numberFmt = (n: number): string =>
	Number.isFinite(n) ? n.toLocaleString("en-US") : "—";

/** Build the API querystring from the current SSR searchParams. */
const buildQuery = (
	searchParams: URLSearchParams,
	extra?: Record<string, string>,
): string => {
	const params = new URLSearchParams();
	for (const key of ["channel", "from", "to", "days"]) {
		const v = searchParams.get(key);
		if (v) params.set(key, v);
	}
	if (extra) for (const [k, v] of Object.entries(extra)) params.set(k, v);
	const qs = params.toString();
	return qs ? `?${qs}` : "";
};

export function SourcesTab() {
	const t = useTranslations("insights.sources");
	const searchParams = useSearchParams();
	const spString = searchParams?.toString() ?? "";

	const [series, setSeries] = useState<SourcesDayRow[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);

	// Drill-down state: which source is expanded + its loaded breakdown rows.
	const [expanded, setExpanded] = useState<SourceKey | null>(null);
	const [breakdown, setBreakdown] = useState<BreakdownRow[]>([]);
	const [breakdownLoading, setBreakdownLoading] = useState(false);

	useEffect(() => {
		let cancelled = false;
		setLoading(true);
		setError(null);
		const sp = new URLSearchParams(spString);
		fetch(`/api/insights/sources${buildQuery(sp)}`)
			.then((res) => {
				if (!res.ok) throw new Error("request_failed");
				return res.json();
			})
			.then((json: { series?: SourcesDayRow[] }) => {
				if (cancelled) return;
				setSeries(Array.isArray(json.series) ? json.series : []);
			})
			.catch(() => {
				if (!cancelled) setError(t("loadError"));
			})
			.finally(() => {
				if (!cancelled) setLoading(false);
			});
		return () => {
			cancelled = true;
		};
	}, [spString, t]);

	const totals = series.reduce(
		(acc, row) => {
			acc.organic += row.organic;
			acc.campaign += row.campaign;
			acc.meta_ad += row.meta_ad;
			return acc;
		},
		{ organic: 0, campaign: 0, meta_ad: 0 },
	);
	const grandTotal = totals.organic + totals.campaign + totals.meta_ad;

	const toggleSource = useCallback(
		(source: SourceKey) => {
			if (source === "organic") return; // organic has no drill-down
			if (expanded === source) {
				setExpanded(null);
				setBreakdown([]);
				return;
			}
			setExpanded(source);
			setBreakdown([]);
			setBreakdownLoading(true);
			const sp = new URLSearchParams(spString);
			fetch(`/api/insights/sources${buildQuery(sp, { source })}`)
				.then((res) => {
					if (!res.ok) throw new Error("request_failed");
					return res.json();
				})
				.then((json: { breakdown?: BreakdownRow[] }) => {
					setBreakdown(Array.isArray(json.breakdown) ? json.breakdown : []);
				})
				.catch(() => setBreakdown([]))
				.finally(() => setBreakdownLoading(false));
		},
		[expanded, spString],
	);

	const sourceRows: { key: SourceKey; label: string; total: number }[] = [
		{ key: "organic", label: t("organic"), total: totals.organic },
		{ key: "campaign", label: t("campaign"), total: totals.campaign },
		{ key: "meta_ad", label: t("metaAd"), total: totals.meta_ad },
	];

	return (
		<div className="flex flex-col gap-6">
			<Card className="border-border/70">
				<CardHeader>
					<CardTitle className="text-base">{t("chartTitle")}</CardTitle>
					<CardDescription>{t("chartDescription")}</CardDescription>
				</CardHeader>
				<CardContent className="h-72">
					{loading ? (
						<p className="text-sm text-muted-foreground">{t("loading")}</p>
					) : error ? (
						<p className="text-sm text-destructive">{error}</p>
					) : series.length === 0 ? (
						<p className="text-sm text-muted-foreground">{t("empty")}</p>
					) : (
						<ResponsiveContainer width="100%" height="100%">
							<BarChart data={series}>
								<CartesianGrid strokeDasharray="3 3" />
								<XAxis dataKey="date" />
								<YAxis allowDecimals={false} />
								<Tooltip />
								<Legend />
								<Bar
									dataKey="organic"
									stackId="sources"
									fill={SOURCE_FILLS.organic}
									name={t("organic")}
								/>
								<Bar
									dataKey="campaign"
									stackId="sources"
									fill={SOURCE_FILLS.campaign}
									name={t("campaign")}
								/>
								<Bar
									dataKey="meta_ad"
									stackId="sources"
									fill={SOURCE_FILLS.meta_ad}
									name={t("metaAd")}
								/>
							</BarChart>
						</ResponsiveContainer>
					)}
				</CardContent>
			</Card>

			<Card className="border-border/70">
				<CardHeader>
					<CardTitle className="text-base">{t("tableTitle")}</CardTitle>
					<CardDescription>{t("tableDescription")}</CardDescription>
				</CardHeader>
				<CardContent>
					<div className="overflow-hidden rounded-lg border border-border/70">
						<table className="w-full text-sm">
							<thead className="bg-muted/50 text-xs text-muted-foreground">
								<tr>
									<th className="px-3 py-2 text-left font-medium">
										{t("colSource")}
									</th>
									<th className="px-3 py-2 text-right font-medium">
										{t("colConversations")}
									</th>
									<th className="px-3 py-2 text-right font-medium">
										{t("colShare")}
									</th>
								</tr>
							</thead>
							<tbody className="divide-y divide-border/70">
								{sourceRows.map((row) => {
									const isExpandable = row.key !== "organic";
									const isOpen = expanded === row.key;
									return (
										<Fragment key={row.key}>
											<tr
												className={
													isExpandable
														? "cursor-pointer hover:bg-muted/40"
														: undefined
												}
												onClick={
													isExpandable ? () => toggleSource(row.key) : undefined
												}
											>
												<td className="px-3 py-2">
													<span className="inline-flex items-center gap-2">
														<span
															className="inline-block size-3 rounded-sm"
															style={{ backgroundColor: SOURCE_FILLS[row.key] }}
														/>
														<span>{row.label}</span>
														{isExpandable ? (
															<span className="text-xs text-muted-foreground">
																{isOpen ? "▾" : "▸"}
															</span>
														) : null}
													</span>
												</td>
												<td className="px-3 py-2 text-right tabular-nums">
													{numberFmt(row.total)}
												</td>
												<td className="px-3 py-2 text-right tabular-nums text-muted-foreground">
													{grandTotal > 0
														? `${((row.total / grandTotal) * 100).toFixed(1)}%`
														: "—"}
												</td>
											</tr>
											{isOpen ? (
												<tr>
													<td colSpan={3} className="bg-muted/20 px-3 py-2">
														{breakdownLoading ? (
															<p className="text-xs text-muted-foreground">
																{t("loading")}
															</p>
														) : breakdown.length === 0 ? (
															<p className="text-xs text-muted-foreground">
																{t("emptyBreakdown")}
															</p>
														) : (
															<table className="w-full text-xs">
																<thead className="text-muted-foreground">
																	<tr>
																		<th className="py-1 text-left font-medium">
																			{row.key === "campaign"
																				? t("colCampaign")
																				: t("colAdGroup")}
																		</th>
																		<th className="py-1 text-right font-medium">
																			{t("colConversations")}
																		</th>
																	</tr>
																</thead>
																<tbody>
																	{breakdown.map((b) => (
																		<tr key={b.id}>
																			<td className="py-1">
																				<span className="font-medium">
																					{b.name}
																				</span>
																			</td>
																			<td className="py-1 text-right tabular-nums">
																				{numberFmt(b.total)}
																			</td>
																		</tr>
																	))}
																</tbody>
															</table>
														)}
													</td>
												</tr>
											) : null}
										</Fragment>
									);
								})}
							</tbody>
						</table>
					</div>
				</CardContent>
			</Card>
		</div>
	);
}
