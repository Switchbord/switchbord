"use client";

import type {
	MetaUsageCampaignRow,
	MetaUsageOverview,
	MetaUsageWindow,
} from "@repo/database";
import { Badge } from "@repo/design-system/components/ui/badge";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import {
	DollarSignIcon,
	InfoIcon,
	MessageSquareTextIcon,
	MousePointerClickIcon,
	TrendingUpIcon,
} from "lucide-react";
import { useState } from "react";
import {
	Bar,
	BarChart,
	CartesianGrid,
	Line,
	LineChart,
	ResponsiveContainer,
	Tooltip,
	XAxis,
	YAxis,
} from "recharts";
import { FilterTabs } from "@/components/ui/filter-tabs";

type Props = {
	readonly overviews: Record<MetaUsageWindow, MetaUsageOverview>;
	readonly campaignsByWindow: Record<
		MetaUsageWindow,
		readonly MetaUsageCampaignRow[]
	>;
};

const usdFmt = (value: number) =>
	value.toLocaleString(undefined, {
		currency: "USD",
		maximumFractionDigits: value < 1 ? 4 : 2,
		style: "currency",
	});

const numberFmt = (value: number) => value.toLocaleString();

const pctFmt = (num: number, den: number) =>
	den > 0 ? `${((num / den) * 100).toFixed(1)}%` : "—";

const windowLabel = (window: MetaUsageWindow) =>
	window === "7d"
		? "last 7 days"
		: window === "30d"
			? "last 30 days"
			: "month to date";

const MetricTile = ({
	icon,
	label,
	hint,
	value,
}: {
	readonly icon: React.ReactNode;
	readonly label: string;
	readonly hint?: string;
	readonly value: string;
}) => (
	<Card className="border-border/70">
		<CardContent className="pt-6">
			<div className="mb-3 flex items-center gap-2 text-muted-foreground">
				{icon}
				<span className="text-xs font-medium uppercase tracking-wider">
					{label}
				</span>
			</div>
			<p className="text-3xl font-semibold tabular-nums">{value}</p>
			{hint ? (
				<p className="mt-1 text-xs text-muted-foreground">{hint}</p>
			) : null}
		</CardContent>
	</Card>
);

export const MetaUsagePanel = ({ campaignsByWindow, overviews }: Props) => {
	const [window, setWindow] = useState<MetaUsageWindow>("7d");
	const current = overviews[window];
	const campaigns = campaignsByWindow[window] ?? [];
	const totals = current.totals;

	return (
		<div className="flex flex-col gap-6">
			<div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
				<div className="space-y-1">
					<p className="text-sm text-muted-foreground">
						Estimated Meta WhatsApp spend using the post-July 2025
						delivered-template pricing model. Free service-window messages are
						counted separately.
					</p>
				</div>
				<FilterTabs<MetaUsageWindow>
					ariaLabel="Usage window"
					onChange={setWindow}
					options={[
						{ label: "7d", value: "7d" },
						{ label: "30d", value: "30d" },
						{ label: "MTD", value: "mtd" },
					]}
					size="sm"
					value={window}
				/>
			</div>

			<div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
				<MetricTile
					icon={<DollarSignIcon className="size-4" />}
					label="Estimated Meta cost"
					value={usdFmt(totals.estimatedCostUsd)}
					hint={windowLabel(window)}
				/>
				<MetricTile
					icon={<MessageSquareTextIcon className="size-4" />}
					label="Delivered templates"
					value={numberFmt(totals.deliveredTemplates)}
					hint="Only delivered template messages are chargeable"
				/>
				<MetricTile
					icon={<TrendingUpIcon className="size-4" />}
					label="Read rate"
					value={pctFmt(totals.read, totals.deliveredTemplates)}
					hint={`${numberFmt(totals.read)} read events`}
				/>
				<MetricTile
					icon={<InfoIcon className="size-4" />}
					label="Free messages"
					value={numberFmt(totals.inboundFreeform + totals.freeServiceMessages)}
					hint="Inbound and service-window traffic"
				/>
			</div>

			<div className="grid gap-6 lg:grid-cols-[minmax(0,1.5fr)_minmax(320px,1fr)]">
				<Card className="border-border/70">
					<CardHeader>
						<CardTitle className="text-base">Spend trend</CardTitle>
						<CardDescription>
							Daily estimated Meta cost and delivered template volume.
						</CardDescription>
					</CardHeader>
					<CardContent className="h-72">
						<ResponsiveContainer width="100%" height="100%">
							<LineChart data={[...current.byDay]}>
								<CartesianGrid strokeDasharray="3 3" />
								<XAxis dataKey="date" />
								<YAxis yAxisId="left" />
								<YAxis orientation="right" yAxisId="right" />
								<Tooltip
									formatter={(value, name) =>
										name === "estimatedCostUsd"
											? usdFmt(Number(value))
											: numberFmt(Number(value))
									}
								/>
								<Line
									dataKey="estimatedCostUsd"
									name="Estimated cost"
									stroke="#059669"
									strokeWidth={2}
									type="monotone"
									yAxisId="left"
								/>
								<Line
									dataKey="deliveredTemplates"
									name="Delivered templates"
									stroke="#6366f1"
									strokeWidth={2}
									type="monotone"
									yAxisId="right"
								/>
							</LineChart>
						</ResponsiveContainer>
					</CardContent>
				</Card>

				<Card className="border-border/70">
					<CardHeader>
						<CardTitle className="text-base">Cost by category</CardTitle>
						<CardDescription>
							Marketing, utility, authentication, and free service traffic.
						</CardDescription>
					</CardHeader>
					<CardContent className="h-72">
						<ResponsiveContainer width="100%" height="100%">
							<BarChart data={[...current.byCategory]}>
								<CartesianGrid strokeDasharray="3 3" />
								<XAxis dataKey="category" />
								<YAxis />
								<Tooltip formatter={(value) => usdFmt(Number(value))} />
								<Bar
									dataKey="estimatedCostUsd"
									fill="#10b981"
									name="Estimated cost"
								/>
							</BarChart>
						</ResponsiveContainer>
					</CardContent>
				</Card>
			</div>

			<Card className="border-border/70">
				<CardHeader>
					<CardTitle className="text-base">Campaign cost attribution</CardTitle>
					<CardDescription>
						Campaigns with delivered template messages in the selected window.
					</CardDescription>
				</CardHeader>
				<CardContent>
					{campaigns.length === 0 ? (
						<p className="text-sm text-muted-foreground">
							No chargeable campaign messages yet.
						</p>
					) : (
						<div className="overflow-x-auto">
							<table className="w-full text-sm">
								<thead>
									<tr className="border-b text-left text-muted-foreground">
										<th className="pb-2 font-medium">Campaign</th>
										<th className="pb-2 font-medium">Status</th>
										<th className="pb-2 font-medium text-right">Delivered</th>
										<th className="pb-2 font-medium text-right">Read rate</th>
										<th className="pb-2 font-medium text-right">
											Estimated cost
										</th>
									</tr>
								</thead>
								<tbody>
									{campaigns.map((row) => (
										<tr className="border-b last:border-0" key={row.campaignId}>
											<td className="py-3 font-medium">{row.campaignName}</td>
											<td className="py-3">
												<Badge variant="secondary">{row.campaignStatus}</Badge>
											</td>
											<td className="py-3 text-right tabular-nums">
												{numberFmt(row.deliveredTemplates)}
											</td>
											<td className="py-3 text-right tabular-nums">
												{pctFmt(row.read, row.deliveredTemplates)}
											</td>
											<td className="py-3 text-right tabular-nums">
												{usdFmt(row.estimatedCostUsd)}
											</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					)}
				</CardContent>
			</Card>

			<Card className="border-border/70">
				<CardHeader>
					<CardTitle className="flex items-center gap-2 text-base">
						<MousePointerClickIcon className="size-4" /> Pricing notes
					</CardTitle>
					<CardDescription>
						Meta charges only when template messages are delivered; rates vary
						by template category and recipient country code.
					</CardDescription>
				</CardHeader>
				<CardContent className="text-sm text-muted-foreground">
					Utility templates delivered inside an open customer-service window are
					free in Meta pricing. This first tracker estimates spend from
					Switchbord messaging events and stored template metadata; Meta invoice
					totals remain the source of truth for settlement.
				</CardContent>
			</Card>
		</div>
	);
};
