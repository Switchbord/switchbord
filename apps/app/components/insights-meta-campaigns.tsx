"use client";

/**
 * BORD-851: Meta campaign comparison table for the /insights "Meta ads" tab.
 *
 * Client component that fetches /api/insights/meta-campaigns using the current
 * SSR searchParams (channel + date window). It lists the workspace's Meta
 * ad-account campaigns joined against our enriched attributions and shows, per
 * campaign, the aggregate conversations / leads / replies plus badges for
 * whether the campaign is present in the ad account and whether it has any
 * conversations. Sortable by clicking a column header.
 *
 * When the workspace has no linked Marketing API token / ad account
 * (configured=false) it renders a muted hint instead of an empty table.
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
import { useEffect, useMemo, useState } from "react";

interface ComparisonRow {
	campaignId: string;
	campaignName: string;
	objective: string | null;
	status: string | null;
	conversations: number;
	leads: number;
	replies: number;
	inAdAccount: boolean;
	hasConversations: boolean;
}

interface ComparisonResponse {
	rows?: ComparisonRow[];
	configured?: boolean;
	error?: string;
}

type SortKey = "campaignName" | "conversations" | "leads" | "replies";

const numberFmt = (n: number): string =>
	Number.isFinite(n) ? n.toLocaleString("en-US") : "—";

/** Build the API querystring from the current SSR searchParams. */
const buildQuery = (searchParams: URLSearchParams): string => {
	const params = new URLSearchParams();
	for (const key of ["channel", "from", "to", "days"]) {
		const v = searchParams.get(key);
		if (v) params.set(key, v);
	}
	const qs = params.toString();
	return qs ? `?${qs}` : "";
};

export function MetaCampaignsCard() {
	const t = useTranslations("insights.metaCampaigns");
	const searchParams = useSearchParams();
	const spString = searchParams?.toString() ?? "";

	const [rows, setRows] = useState<ComparisonRow[]>([]);
	const [configured, setConfigured] = useState(true);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);

	const [sortKey, setSortKey] = useState<SortKey>("conversations");
	const [sortDesc, setSortDesc] = useState(true);

	useEffect(() => {
		let cancelled = false;
		setLoading(true);
		setError(null);
		const sp = new URLSearchParams(spString);
		fetch(`/api/insights/meta-campaigns${buildQuery(sp)}`)
			.then((res) => {
				if (!res.ok) throw new Error("request_failed");
				return res.json();
			})
			.then((json: ComparisonResponse) => {
				if (cancelled) return;
				setRows(Array.isArray(json.rows) ? json.rows : []);
				setConfigured(json.configured !== false);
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

	const toggleSort = (key: SortKey) => {
		if (key === sortKey) {
			setSortDesc((d) => !d);
		} else {
			setSortKey(key);
			setSortDesc(key !== "campaignName");
		}
	};

	const sortedRows = useMemo(() => {
		const copy = [...rows];
		copy.sort((a, b) => {
			let cmp: number;
			if (sortKey === "campaignName") {
				cmp = a.campaignName.localeCompare(b.campaignName);
			} else {
				cmp = a[sortKey] - b[sortKey];
			}
			return sortDesc ? -cmp : cmp;
		});
		return copy;
	}, [rows, sortKey, sortDesc]);

	const sortArrow = (key: SortKey) =>
		key === sortKey ? (sortDesc ? " ▾" : " ▴") : "";

	return (
		<Card className="border-border/70">
			<CardHeader>
				<CardTitle className="text-base">{t("title")}</CardTitle>
				<CardDescription>{t("description")}</CardDescription>
			</CardHeader>
			<CardContent>
				{loading ? (
					<p className="text-sm text-muted-foreground">{t("loading")}</p>
				) : error ? (
					<p className="text-sm text-destructive">{error}</p>
				) : !configured ? (
					<p className="text-sm text-muted-foreground">{t("notConfigured")}</p>
				) : sortedRows.length === 0 ? (
					<p className="text-sm text-muted-foreground">{t("empty")}</p>
				) : (
					<div className="overflow-hidden rounded-lg border border-border/70">
						<table className="w-full text-sm">
							<thead className="bg-muted/50 text-xs text-muted-foreground">
								<tr>
									<th className="px-3 py-2 text-left font-medium">
										<button
											type="button"
											className="font-medium hover:text-foreground"
											onClick={() => toggleSort("campaignName")}
										>
											{t("colCampaign")}
											{sortArrow("campaignName")}
										</button>
									</th>
									<th className="px-3 py-2 text-left font-medium">
										{t("colObjective")}
									</th>
									<th className="px-3 py-2 text-right font-medium">
										<button
											type="button"
											className="font-medium hover:text-foreground"
											onClick={() => toggleSort("conversations")}
										>
											{t("colConversations")}
											{sortArrow("conversations")}
										</button>
									</th>
									<th className="px-3 py-2 text-right font-medium">
										<button
											type="button"
											className="font-medium hover:text-foreground"
											onClick={() => toggleSort("leads")}
										>
											{t("colLeads")}
											{sortArrow("leads")}
										</button>
									</th>
									<th className="px-3 py-2 text-right font-medium">
										<button
											type="button"
											className="font-medium hover:text-foreground"
											onClick={() => toggleSort("replies")}
										>
											{t("colReplies")}
											{sortArrow("replies")}
										</button>
									</th>
								</tr>
							</thead>
							<tbody className="divide-y divide-border/70">
								{sortedRows.map((row) => (
									<tr key={row.campaignId}>
										<td className="px-3 py-2">
											<div className="font-medium">{row.campaignName}</div>
											<div className="mt-1 flex flex-wrap gap-1">
												{row.inAdAccount ? (
													<span className="inline-flex items-center rounded-full bg-blue-50 px-2 py-0.5 text-[10px] font-medium text-blue-700 dark:bg-blue-500/10 dark:text-blue-300">
														{t("badgeInAdAccount")}
													</span>
												) : null}
												{row.hasConversations ? (
													<span className="inline-flex items-center rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-medium text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300">
														{t("badgeHasConversations")}
													</span>
												) : null}
												{row.status ? (
													<span className="inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
														{row.status}
													</span>
												) : null}
											</div>
										</td>
										<td className="px-3 py-2 text-xs text-muted-foreground">
											{row.objective ?? "—"}
										</td>
										<td className="px-3 py-2 text-right tabular-nums">
											{numberFmt(row.conversations)}
										</td>
										<td className="px-3 py-2 text-right tabular-nums">
											{numberFmt(row.leads)}
										</td>
										<td className="px-3 py-2 text-right tabular-nums">
											{numberFmt(row.replies)}
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				)}
			</CardContent>
		</Card>
	);
}
