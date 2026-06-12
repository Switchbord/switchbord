"use client";

/**
 * BORD-852: /insights "Billing" tab.
 *
 * Client component that fetches /api/insights/billing (the SSR page drives
 * channel + date-range via searchParams; we read those here and pass them
 * through). Renders the WhatsApp billing matrix that mirrors Meta WhatsApp
 * Manager Insights: messages sent/delivered, delivered-by-category, free vs
 * paid split, and an approximate total charge in the WABA currency.
 *
 * Reads from the locally-ingested rollup tables (never Meta live).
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
import { useEffect, useState } from "react";

interface CategoryVolume {
	category: string;
	volume: number;
}
interface TypeVolume {
	type: string;
	volume: number;
}
interface PaidCategory {
	category: string;
	volume: number;
	charge: number;
}
interface BillingMatrix {
	currency: string;
	messagesSent: number;
	messagesDelivered: number;
	deliveredByCategory: CategoryVolume[];
	freeByType: TypeVolume[];
	paidByCategory: PaidCategory[];
	totalCharges: number;
	configured: boolean;
	lastSyncedAt: string | null;
}

const numberFmt = (n: number): string =>
	Number.isFinite(n) ? n.toLocaleString("en-US") : "—";

/**
 * Format a charge in the WABA currency. Intl.NumberFormat throws on invalid
 * currency codes, so guard and fall back to a plain number with the code.
 * Locale is pinned to "en-US" so server-rendered HTML and client hydration
 * agree (an unpinned locale formats differently across server/browser and
 * triggers a React hydration mismatch, #418).
 */
const currencyFmt = (amount: number, currency: string): string => {
	try {
		return new Intl.NumberFormat("en-US", {
			style: "currency",
			currency,
			maximumFractionDigits: 4,
		}).format(amount);
	} catch {
		return `${amount.toFixed(2)} ${currency}`;
	}
};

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

export function BillingTab() {
	const t = useTranslations("insights.billing");
	const searchParams = useSearchParams();
	const spString = searchParams?.toString() ?? "";

	const [matrix, setMatrix] = useState<BillingMatrix | null>(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		let cancelled = false;
		setLoading(true);
		setError(null);
		const sp = new URLSearchParams(spString);
		fetch(`/api/insights/billing${buildQuery(sp)}`)
			.then((res) => {
				if (!res.ok) throw new Error("request_failed");
				return res.json();
			})
			.then((json: { matrix?: BillingMatrix }) => {
				if (cancelled) return;
				setMatrix(json.matrix ?? null);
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

	if (loading) {
		return <p className="text-sm text-muted-foreground">{t("loading")}</p>;
	}
	if (error) {
		return <p className="text-sm text-destructive">{error}</p>;
	}
	if (!matrix?.configured) {
		return (
			<Card className="border-border/70">
				<CardContent className="pt-6">
					<p className="text-sm text-muted-foreground">{t("notConfigured")}</p>
				</CardContent>
			</Card>
		);
	}

	const deliveryRate =
		matrix.messagesSent > 0
			? `${((matrix.messagesDelivered / matrix.messagesSent) * 100).toFixed(1)}%`
			: "—";

	return (
		<div className="flex flex-col gap-6">
			{/* Top tiles: messages + total charges */}
			<div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
				<Card className="border-border/70">
					<CardContent className="pt-6">
						<p className="text-3xl font-semibold tabular-nums">
							{numberFmt(matrix.messagesSent)}
						</p>
						<p className="mt-1 text-sm text-muted-foreground">
							{t("messagesSent")}
						</p>
					</CardContent>
				</Card>
				<Card className="border-border/70">
					<CardContent className="pt-6">
						<p className="text-3xl font-semibold tabular-nums">
							{numberFmt(matrix.messagesDelivered)}
						</p>
						<p className="mt-1 text-sm text-muted-foreground">
							{t("messagesDelivered")}
						</p>
						<p className="mt-1 text-xs text-muted-foreground">
							{t("deliveryRate", { rate: deliveryRate })}
						</p>
					</CardContent>
				</Card>
				<Card className="border-border/70">
					<CardContent className="pt-6">
						<p className="text-3xl font-semibold tabular-nums">
							{currencyFmt(matrix.totalCharges, matrix.currency)}
						</p>
						<p className="mt-1 text-sm text-muted-foreground">
							{t("totalCharges")}
						</p>
						<p className="mt-1 text-xs text-muted-foreground">
							{t("approximate")}
						</p>
					</CardContent>
				</Card>
			</div>

			{/* Delivered by category */}
			<Card className="border-border/70">
				<CardHeader>
					<CardTitle className="text-base">{t("byCategoryTitle")}</CardTitle>
					<CardDescription>{t("byCategoryDescription")}</CardDescription>
				</CardHeader>
				<CardContent>
					{matrix.deliveredByCategory.length === 0 ? (
						<p className="text-sm text-muted-foreground">{t("empty")}</p>
					) : (
						<div className="overflow-hidden rounded-lg border border-border/70">
							<table className="w-full text-sm">
								<thead className="bg-muted/50 text-xs text-muted-foreground">
									<tr>
										<th className="px-3 py-2 text-left font-medium">
											{t("colCategory")}
										</th>
										<th className="px-3 py-2 text-right font-medium">
											{t("colVolume")}
										</th>
									</tr>
								</thead>
								<tbody className="divide-y divide-border/70">
									{matrix.deliveredByCategory.map((row) => (
										<tr key={row.category}>
											<td className="px-3 py-2">{row.category}</td>
											<td className="px-3 py-2 text-right tabular-nums">
												{numberFmt(row.volume)}
											</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					)}
				</CardContent>
			</Card>

			{/* Free vs Paid */}
			<div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
				<Card className="border-border/70">
					<CardHeader>
						<CardTitle className="text-base">{t("freeTitle")}</CardTitle>
						<CardDescription>{t("freeDescription")}</CardDescription>
					</CardHeader>
					<CardContent>
						{matrix.freeByType.length === 0 ? (
							<p className="text-sm text-muted-foreground">{t("empty")}</p>
						) : (
							<table className="w-full text-sm">
								<thead className="text-xs text-muted-foreground">
									<tr>
										<th className="py-1 text-left font-medium">
											{t("colType")}
										</th>
										<th className="py-1 text-right font-medium">
											{t("colVolume")}
										</th>
									</tr>
								</thead>
								<tbody className="divide-y divide-border/70">
									{matrix.freeByType.map((row) => (
										<tr key={row.type}>
											<td className="py-1">{row.type}</td>
											<td className="py-1 text-right tabular-nums">
												{numberFmt(row.volume)}
											</td>
										</tr>
									))}
								</tbody>
							</table>
						)}
					</CardContent>
				</Card>

				<Card className="border-border/70">
					<CardHeader>
						<CardTitle className="text-base">{t("paidTitle")}</CardTitle>
						<CardDescription>{t("paidDescription")}</CardDescription>
					</CardHeader>
					<CardContent>
						{matrix.paidByCategory.length === 0 ? (
							<p className="text-sm text-muted-foreground">{t("empty")}</p>
						) : (
							<table className="w-full text-sm">
								<thead className="text-xs text-muted-foreground">
									<tr>
										<th className="py-1 text-left font-medium">
											{t("colCategory")}
										</th>
										<th className="py-1 text-right font-medium">
											{t("colVolume")}
										</th>
										<th className="py-1 text-right font-medium">
											{t("colCharge")}
										</th>
									</tr>
								</thead>
								<tbody className="divide-y divide-border/70">
									{matrix.paidByCategory.map((row) => (
										<tr key={row.category}>
											<td className="py-1">{row.category}</td>
											<td className="py-1 text-right tabular-nums">
												{numberFmt(row.volume)}
											</td>
											<td className="py-1 text-right tabular-nums">
												{currencyFmt(row.charge, matrix.currency)}
											</td>
										</tr>
									))}
								</tbody>
							</table>
						)}
					</CardContent>
				</Card>
			</div>

			<p className="text-xs text-muted-foreground">{t("disclaimer")}</p>
		</div>
	);
}
