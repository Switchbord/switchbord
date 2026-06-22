"use client";

/**
 * BORD-215 Phase 1 MVP: /insights workspace.
 *
 * Client component because we use useState for tab selection.
 * Data is passed in pre-fetched from the server page.
 */

import type {
	CtwaAttributionRow,
	LlmSpendByModelRow,
	LlmSpendBySourceRow,
	MessagingFunnel,
	MessagingTrendPoint,
} from "@repo/database";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import { MousePointerClickIcon, StarIcon } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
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
// BORD-852: WhatsApp Billing tab (separate file to minimize merge surface).
import { BillingTab } from "@/components/insights-billing-tab";
// BORD-741: GB-Agent rollout + refinement analytics tab.
import { GbAgentTab } from "@/components/insights-gb-agent-tab";
// BORD-851: Meta campaign comparison card (rendered inside the Meta ads tab).
import { MetaCampaignsCard } from "@/components/insights-meta-campaigns";
// BORD-850: Conversation Sources tab (separate file to minimize merge surface).
import { SourcesTab } from "@/components/insights-sources-tab";
import { FilterTabs } from "@/components/ui/filter-tabs";
import { PageHeader } from "@/components/ui/page-header";

type TabValue =
	| "overview"
	| "messaging"
	| "ctwa"
	| "ai-spend"
	| "sources"
	| "gb-agent"
	| "billing";

export interface InsightsChannelOptionView {
	readonly id: string;
	readonly displayName: string;
	readonly phoneE164: string | null;
	readonly isDefault: boolean;
}

export interface InsightsWorkspaceProps {
	readonly ctwa30d: readonly CtwaAttributionRow[];
	readonly spendByModel7d: readonly LlmSpendByModelRow[];
	readonly spendBySource7d: readonly LlmSpendBySourceRow[];
	readonly funnel7d: MessagingFunnel;
	readonly trend14d: readonly MessagingTrendPoint[];
	// BORD-847: channel + date-range selector state (SSR-driven via searchParams).
	readonly channels: readonly InsightsChannelOptionView[];
	readonly selectedChannelId: string | null;
	readonly defaultChannelId: string | null;
	readonly selectedDays: number | null;
	readonly selectedFrom: string | null;
	readonly selectedTo: string | null;
}

// Pinned to a fixed locale so the server-rendered HTML and the client hydration
// produce identical text. Using the runtime-default locale (`undefined`) makes
// the server (often en-US/C) and an it-IT browser format "50,759" vs "50.759",
// which triggers a React hydration mismatch (#418) on the SSR-rendered tiles.
const numberFmt = (n: number): string => n.toLocaleString("en-US");
const usdFmt = (n: number): string =>
	n.toLocaleString("en-US", {
		style: "currency",
		currency: "USD",
		maximumFractionDigits: 4,
	});
const pctFmt = (num: number, den: number): string => {
	if (den <= 0) return "—";
	return `${((num / den) * 100).toFixed(1)}%`;
};

const MetricTile = ({
	label,
	value,
	hint,
}: {
	label: string;
	value: string;
	hint?: string;
}) => (
	<Card className="border-border/70">
		<CardContent className="pt-6">
			<p className="text-3xl font-semibold tabular-nums">{value}</p>
			<p className="mt-1 text-sm text-muted-foreground">{label}</p>
			{hint ? (
				<p className="mt-1 text-xs text-muted-foreground">{hint}</p>
			) : null}
		</CardContent>
	</Card>
);

export function InsightsWorkspace({
	ctwa30d,
	spendByModel7d,
	spendBySource7d,
	funnel7d,
	trend14d,
	channels,
	selectedChannelId,
	defaultChannelId,
	selectedDays,
	selectedFrom,
	selectedTo,
}: InsightsWorkspaceProps) {
	const [tab, setTab] = useState<TabValue>("overview");

	const totalLlmCost7d = spendBySource7d.reduce((a, r) => a + r.cost, 0);
	const totalLlmCalls7d = spendBySource7d.reduce((a, r) => a + r.tokens, 0);
	// "calls" isn't directly tracked in rollups; show aggregated tokens / 1k as a
	// rough proxy hint, and leave precise call count to a later iteration.
	const deliveryRate7d = pctFmt(funnel7d.delivered, funnel7d.sent);
	const ctwaLeads30d = ctwa30d.reduce(
		(sum, row) => sum + row.inboundMessages,
		0,
	);
	const ctwaConversations30d = ctwa30d.reduce(
		(sum, row) => sum + row.conversations,
		0,
	);
	const ctwaOperatorReplies30d = ctwa30d.reduce(
		(sum, row) => sum + row.operatorReplies,
		0,
	);

	return (
		<div className="flex flex-col gap-6">
			<PageHeader
				title="Insights"
				description="Workspace-scoped observability for messaging throughput and AI spend."
			/>

			<InsightsControls
				channels={channels}
				selectedChannelId={selectedChannelId}
				defaultChannelId={defaultChannelId}
				selectedDays={selectedDays}
				selectedFrom={selectedFrom}
				selectedTo={selectedTo}
			/>

			<FilterTabs<TabValue>
				value={tab}
				onChange={setTab}
				options={[
					{ label: "Overview", value: "overview" },
					{ label: "Messaging", value: "messaging" },
					{ label: "Meta ads", value: "ctwa" },
					{ label: "Sources", value: "sources" },
					{ label: "GB-Agent", value: "gb-agent" },
					{ label: "Billing", value: "billing" },
					{ label: "AI spend", value: "ai-spend" },
				]}
				ariaLabel="Insights view"
			/>

			{tab === "overview" ? (
				<OverviewTab
					ctwaConversations30d={ctwaConversations30d}
					ctwaLeads30d={ctwaLeads30d}
					funnel7d={funnel7d}
					totalLlmCost7d={totalLlmCost7d}
					totalLlmTokens7d={totalLlmCalls7d}
					deliveryRate7d={deliveryRate7d}
					trend14d={trend14d}
				/>
			) : null}
			{tab === "messaging" ? (
				<MessagingTab funnel7d={funnel7d} trend14d={trend14d} />
			) : null}
			{tab === "ctwa" ? (
				<CtwaTab
					ctwa30d={ctwa30d}
					ctwaOperatorReplies30d={ctwaOperatorReplies30d}
					ctwaConversations30d={ctwaConversations30d}
					ctwaLeads30d={ctwaLeads30d}
				/>
			) : null}
			{tab === "sources" ? <SourcesTab /> : null}
			{tab === "gb-agent" ? <GbAgentTab /> : null}
			{tab === "billing" ? <BillingTab /> : null}
			{tab === "ai-spend" ? (
				<AiSpendTab
					spendByModel7d={spendByModel7d}
					spendBySource7d={spendBySource7d}
				/>
			) : null}
		</div>
	);
}

// BORD-847: Channel + date-range selector header. SSR-driven: every change
// rewrites the URL searchParams via router.push, which re-runs the server
// component fetch. We never fetch data client-side here.
type DatePreset = "7d" | "14d" | "30d" | "90d" | "mtd" | "custom";

function resolveActivePreset(
	selectedDays: number | null,
	selectedFrom: string | null,
): DatePreset {
	if (selectedFrom) return "custom";
	switch (selectedDays) {
		case 7:
			return "7d";
		case 14:
			return "14d";
		case 30:
			return "30d";
		case 90:
			return "90d";
		default:
			return "14d";
	}
}

function InsightsControls({
	channels,
	selectedChannelId,
	defaultChannelId,
	selectedDays,
	selectedFrom,
	selectedTo,
}: {
	channels: readonly InsightsChannelOptionView[];
	selectedChannelId: string | null;
	defaultChannelId: string | null;
	selectedDays: number | null;
	selectedFrom: string | null;
	selectedTo: string | null;
}) {
	const t = useTranslations("insightsControls");
	const router = useRouter();
	const searchParams = useSearchParams();
	const [isPending, startTransition] = useTransition();
	const [savingDefault, setSavingDefault] = useState(false);
	const [defaultError, setDefaultError] = useState<string | null>(null);
	// Optimistic local view of the workspace default so the star toggles
	// immediately after a successful PATCH without waiting for a full refresh.
	const [localDefaultId, setLocalDefaultId] = useState<string | null>(
		defaultChannelId,
	);

	const activePreset = resolveActivePreset(selectedDays, selectedFrom);

	// Push a new searchParams object, preserving unrelated params.
	const pushParams = (mutate: (params: URLSearchParams) => void) => {
		const params = new URLSearchParams(searchParams?.toString() ?? "");
		mutate(params);
		const query = params.toString();
		startTransition(() => {
			router.push(query ? `/insights?${query}` : "/insights");
		});
	};

	const onChannelChange = (value: string) => {
		pushParams((params) => {
			// "all" is an explicit sentinel that overrides the workspace default.
			if (value === "all") params.set("channel", "all");
			else if (value) params.set("channel", value);
			else params.delete("channel");
		});
	};

	const onPresetChange = (preset: DatePreset) => {
		pushParams((params) => {
			params.delete("from");
			params.delete("to");
			params.delete("days");
			switch (preset) {
				case "7d":
					params.set("days", "7");
					break;
				case "14d":
					params.set("days", "14");
					break;
				case "30d":
					params.set("days", "30");
					break;
				case "90d":
					params.set("days", "90");
					break;
				case "mtd": {
					const now = new Date();
					const first = new Date(
						Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
					);
					params.set("from", first.toISOString().slice(0, 10));
					params.set("to", now.toISOString().slice(0, 10));
					break;
				}
				default:
					break;
			}
		});
	};

	const onCustomRange = (from: string, to: string) => {
		if (!from) return;
		pushParams((params) => {
			params.delete("days");
			params.set("from", from);
			if (to) params.set("to", to);
			else params.delete("to");
		});
	};

	// The channel the selector currently resolves to (explicit selection or the
	// workspace default). null = all channels.
	const effectiveChannelId = selectedChannelId;
	const isDefaultSelected =
		effectiveChannelId !== null && effectiveChannelId === localDefaultId;
	const canSetDefault =
		effectiveChannelId !== null && effectiveChannelId !== localDefaultId;

	const setAsDefault = async (channelId: string | null) => {
		setSavingDefault(true);
		setDefaultError(null);
		try {
			const res = await fetch("/api/insights/default-channel", {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ channelId }),
			});
			if (!res.ok) throw new Error("request_failed");
			setLocalDefaultId(channelId);
			// Refresh server data so isDefault flags / fallback resolution update.
			startTransition(() => router.refresh());
		} catch {
			setDefaultError(t("defaultError"));
		} finally {
			setSavingDefault(false);
		}
	};

	const presets: { value: DatePreset; label: string }[] = [
		{ value: "7d", label: t("preset7d") },
		{ value: "14d", label: t("preset14d") },
		{ value: "30d", label: t("preset30d") },
		{ value: "90d", label: t("preset90d") },
		{ value: "mtd", label: t("presetMtd") },
	];

	return (
		<div className="flex flex-col gap-3 rounded-lg border border-border/70 p-3">
			<div className="flex flex-wrap items-end gap-4">
				{/* Channel selector */}
				<div className="flex flex-col gap-1">
					<label
						className="text-xs font-medium text-muted-foreground"
						htmlFor="insights-channel"
					>
						{t("channelLabel")}
					</label>
					<div className="flex items-center gap-2">
						<select
							id="insights-channel"
							className="h-9 rounded-md border border-input bg-background px-3 text-sm"
							value={effectiveChannelId ?? "all"}
							onChange={(e) => onChannelChange(e.target.value)}
							disabled={isPending}
						>
							<option value="all">{t("allChannels")}</option>
							{channels.map((channel) => (
								<option key={channel.id} value={channel.id}>
									{channel.phoneE164
										? `${channel.displayName} (${channel.phoneE164})`
										: channel.displayName}
								</option>
							))}
						</select>
						<button
							type="button"
							className="inline-flex h-9 items-center gap-1.5 rounded-md border border-input px-2.5 text-sm disabled:opacity-50"
							title={isDefaultSelected ? t("isDefault") : t("setAsDefault")}
							aria-pressed={isDefaultSelected}
							disabled={savingDefault || (!canSetDefault && !isDefaultSelected)}
							onClick={() =>
								isDefaultSelected
									? setAsDefault(null)
									: setAsDefault(effectiveChannelId)
							}
						>
							<StarIcon
								className={
									isDefaultSelected
										? "size-4 fill-amber-400 text-amber-400"
										: "size-4 text-muted-foreground"
								}
							/>
							<span>
								{savingDefault
									? t("savingDefault")
									: isDefaultSelected
										? t("clearDefault")
										: t("setAsDefault")}
							</span>
						</button>
					</div>
				</div>

				{/* Date-range presets */}
				<div className="flex flex-col gap-1">
					<span className="text-xs font-medium text-muted-foreground">
						{t("dateRangeLabel")}
					</span>
					<div className="flex flex-wrap gap-1.5">
						{presets.map((preset) => (
							<button
								key={preset.value}
								type="button"
								className={`h-9 rounded-md border px-3 text-sm ${
									activePreset === preset.value
										? "border-primary bg-primary/10 text-primary"
										: "border-input text-foreground"
								}`}
								disabled={isPending}
								onClick={() => onPresetChange(preset.value)}
							>
								{preset.label}
							</button>
						))}
					</div>
				</div>

				{/* Custom range (nice-to-have) */}
				<CustomRangeFields
					initialFrom={selectedFrom}
					initialTo={selectedTo}
					isActive={activePreset === "custom"}
					disabled={isPending}
					onApply={onCustomRange}
				/>
			</div>
			{defaultError ? (
				<p className="text-xs text-destructive">{defaultError}</p>
			) : null}
		</div>
	);
}

function CustomRangeFields({
	initialFrom,
	initialTo,
	isActive,
	disabled,
	onApply,
}: {
	initialFrom: string | null;
	initialTo: string | null;
	isActive: boolean;
	disabled: boolean;
	onApply: (from: string, to: string) => void;
}) {
	const t = useTranslations("insightsControls");
	const [from, setFrom] = useState(initialFrom ?? "");
	const [to, setTo] = useState(initialTo ?? "");

	return (
		<div className="flex flex-col gap-1">
			<span className="text-xs font-medium text-muted-foreground">
				{t("customRange")}
			</span>
			<div className="flex items-center gap-2">
				<input
					type="date"
					aria-label={t("fromLabel")}
					className={`h-9 rounded-md border bg-background px-2 text-sm ${
						isActive ? "border-primary" : "border-input"
					}`}
					value={from}
					onChange={(e) => setFrom(e.target.value)}
				/>
				<span className="text-xs text-muted-foreground">–</span>
				<input
					type="date"
					aria-label={t("toLabel")}
					className="h-9 rounded-md border border-input bg-background px-2 text-sm"
					value={to}
					onChange={(e) => setTo(e.target.value)}
				/>
				<button
					type="button"
					className="h-9 rounded-md border border-input px-3 text-sm disabled:opacity-50"
					disabled={disabled || !from}
					onClick={() => onApply(from, to)}
				>
					{t("apply")}
				</button>
			</div>
		</div>
	);
}

function OverviewTab({
	ctwaConversations30d,
	ctwaLeads30d,
	funnel7d,
	totalLlmCost7d,
	totalLlmTokens7d,
	deliveryRate7d,
	trend14d,
}: {
	ctwaConversations30d: number;
	ctwaLeads30d: number;
	funnel7d: MessagingFunnel;
	totalLlmCost7d: number;
	totalLlmTokens7d: number;
	deliveryRate7d: string;
	trend14d: readonly MessagingTrendPoint[];
}) {
	return (
		<div className="flex flex-col gap-6">
			<div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
				<MetricTile
					label="Messages sent (7d)"
					value={numberFmt(funnel7d.sent)}
				/>
				<MetricTile label="Delivery rate (7d)" value={deliveryRate7d} />
				<MetricTile
					label="LLM tokens (7d)"
					value={numberFmt(totalLlmTokens7d)}
				/>
				<MetricTile label="LLM cost (7d)" value={usdFmt(totalLlmCost7d)} />
				<MetricTile
					label="Meta ad leads (30d)"
					value={numberFmt(ctwaLeads30d)}
					hint={`${numberFmt(ctwaConversations30d)} conversations`}
				/>
			</div>

			<Card className="border-border/70">
				<CardHeader>
					<CardTitle className="text-base">Messaging trend (14 days)</CardTitle>
					<CardDescription>
						Daily sent / delivered / received events.
					</CardDescription>
				</CardHeader>
				<CardContent>
					<MessagingTrendChart data={trend14d} />
				</CardContent>
			</Card>
		</div>
	);
}

function MessagingTab({
	funnel7d,
	trend14d,
}: {
	funnel7d: MessagingFunnel;
	trend14d: readonly MessagingTrendPoint[];
}) {
	return (
		<div className="flex flex-col gap-6">
			<div className="grid gap-4 sm:grid-cols-5">
				<MetricTile label="Sent (7d)" value={numberFmt(funnel7d.sent)} />
				<MetricTile
					label="Delivered (7d)"
					value={numberFmt(funnel7d.delivered)}
					hint={pctFmt(funnel7d.delivered, funnel7d.sent)}
				/>
				<MetricTile label="Read (7d)" value={numberFmt(funnel7d.read)} />
				<MetricTile label="Failed (7d)" value={numberFmt(funnel7d.failed)} />
				<MetricTile
					label="Received (7d)"
					value={numberFmt(funnel7d.received)}
				/>
			</div>

			<Card className="border-border/70">
				<CardHeader>
					<CardTitle className="text-base">Messaging trend</CardTitle>
					<CardDescription>
						Last 14 days of sent / delivered / received events.
					</CardDescription>
				</CardHeader>
				<CardContent>
					<MessagingTrendChart data={trend14d} />
				</CardContent>
			</Card>
		</div>
	);
}

function CtwaTab({
	ctwa30d,
	ctwaConversations30d,
	ctwaLeads30d,
	ctwaOperatorReplies30d,
}: {
	ctwa30d: readonly CtwaAttributionRow[];
	ctwaConversations30d: number;
	ctwaLeads30d: number;
	ctwaOperatorReplies30d: number;
}) {
	return (
		<div className="flex flex-col gap-6">
			<div className="grid gap-4 sm:grid-cols-3">
				<MetricTile
					label="Meta ad leads (30d)"
					value={numberFmt(ctwaLeads30d)}
				/>
				<MetricTile
					label="Conversations started"
					value={numberFmt(ctwaConversations30d)}
				/>
				<MetricTile
					label="Operator replies"
					value={numberFmt(ctwaOperatorReplies30d)}
					hint={pctFmt(ctwaOperatorReplies30d, ctwaConversations30d)}
				/>
			</div>

			<Card className="border-border/70">
				<CardHeader>
					<div className="flex items-center gap-2">
						<span className="inline-flex size-8 items-center justify-center rounded-lg border border-blue-500/20 bg-blue-50 text-blue-700 dark:bg-blue-500/10 dark:text-blue-300">
							<MousePointerClickIcon className="size-4" />
						</span>
						<div>
							<CardTitle className="text-base">
								Click-to-WhatsApp sources
							</CardTitle>
							<CardDescription>
								First-touch attribution from Meta referral payloads. Campaign
								and ad names populate after Marketing API access is linked.
							</CardDescription>
						</div>
					</div>
				</CardHeader>
				<CardContent>
					{ctwa30d.length === 0 ? (
						<p className="text-sm text-muted-foreground">
							No Meta ad referrals were captured in this window.
						</p>
					) : (
						<div className="overflow-hidden rounded-lg border border-border/70">
							<table className="w-full text-sm">
								<thead className="bg-muted/50 text-xs text-muted-foreground">
									<tr>
										<th className="px-3 py-2 text-left font-medium">Source</th>
										<th className="px-3 py-2 text-right font-medium">Leads</th>
										<th className="px-3 py-2 text-right font-medium">
											Conversations
										</th>
										<th className="px-3 py-2 text-right font-medium">
											Contacts
										</th>
										<th className="px-3 py-2 text-right font-medium">
											Replies
										</th>
										<th className="px-3 py-2 text-left font-medium">
											First seen
										</th>
									</tr>
								</thead>
								<tbody className="divide-y divide-border/70">
									{ctwa30d.map((row) => (
										<tr key={`${row.sourceType}:${row.sourceId}`}>
											<td className="px-3 py-2">
												<div className="font-mono text-xs">{row.sourceId}</div>
												<div className="mt-0.5 text-xs text-muted-foreground">
													{row.sourceUrl ?? row.headline ?? row.sourceType}
												</div>
											</td>
											<td className="px-3 py-2 text-right tabular-nums">
												{numberFmt(row.inboundMessages)}
											</td>
											<td className="px-3 py-2 text-right tabular-nums">
												{numberFmt(row.conversations)}
											</td>
											<td className="px-3 py-2 text-right tabular-nums">
												{numberFmt(row.contacts)}
											</td>
											<td className="px-3 py-2 text-right tabular-nums">
												{numberFmt(row.operatorReplies)}
											</td>
											<td className="px-3 py-2 text-xs text-muted-foreground">
												{row.firstSeenAt.slice(0, 10)}
											</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					)}
				</CardContent>
			</Card>

			{/* BORD-851: Meta campaign comparison (ad-account campaigns ⋈ attributions). */}
			<MetaCampaignsCard />
		</div>
	);
}

function AiSpendTab({
	spendByModel7d,
	spendBySource7d,
}: {
	spendByModel7d: readonly LlmSpendByModelRow[];
	spendBySource7d: readonly LlmSpendBySourceRow[];
}) {
	const sourceData = spendBySource7d.map((r) => ({
		name: r.source,
		cost: r.cost,
	}));
	const modelData = spendByModel7d.map((r) => ({
		name: r.model,
		cost: r.cost,
	}));

	return (
		<div className="flex flex-col gap-6">
			<div className="grid gap-4 lg:grid-cols-2">
				<Card className="border-border/70">
					<CardHeader>
						<CardTitle className="text-base">Spend by source (7d)</CardTitle>
						<CardDescription>
							USD spend split across Margaret, agents, and other callers.
						</CardDescription>
					</CardHeader>
					<CardContent className="h-64">
						<ResponsiveContainer width="100%" height="100%">
							<BarChart data={sourceData}>
								<CartesianGrid strokeDasharray="3 3" />
								<XAxis dataKey="name" />
								<YAxis />
								<Tooltip
									formatter={(value) =>
										usdFmt(typeof value === "number" ? value : Number(value))
									}
								/>
								<Bar dataKey="cost" fill="#6366f1" />
							</BarChart>
						</ResponsiveContainer>
					</CardContent>
				</Card>

				<Card className="border-border/70">
					<CardHeader>
						<CardTitle className="text-base">Spend by model (7d)</CardTitle>
						<CardDescription>USD spend split across models.</CardDescription>
					</CardHeader>
					<CardContent className="h-64">
						<ResponsiveContainer width="100%" height="100%">
							<BarChart data={modelData}>
								<CartesianGrid strokeDasharray="3 3" />
								<XAxis dataKey="name" />
								<YAxis />
								<Tooltip
									formatter={(value) =>
										usdFmt(typeof value === "number" ? value : Number(value))
									}
								/>
								<Bar dataKey="cost" fill="#22c55e" />
							</BarChart>
						</ResponsiveContainer>
					</CardContent>
				</Card>
			</div>

			<Card className="border-border/70">
				<CardHeader>
					<CardTitle className="text-base">Tokens by model (7d)</CardTitle>
					<CardDescription>
						Total tokens and estimated spend per model.
					</CardDescription>
				</CardHeader>
				<CardContent>
					{spendByModel7d.length === 0 ? (
						<p className="text-sm text-muted-foreground">
							No LLM calls in the last 7 days.
						</p>
					) : (
						<div className="overflow-x-auto">
							<table className="w-full text-sm">
								<thead>
									<tr className="border-b text-left text-muted-foreground">
										<th className="pb-2 font-medium">Model</th>
										<th className="pb-2 font-medium text-right">Tokens</th>
										<th className="pb-2 font-medium text-right">Cost</th>
									</tr>
								</thead>
								<tbody>
									{spendByModel7d.map((row) => (
										<tr key={row.model} className="border-b last:border-0">
											<td className="py-2 font-mono text-xs">{row.model}</td>
											<td className="py-2 text-right tabular-nums">
												{numberFmt(row.tokens)}
											</td>
											<td className="py-2 text-right tabular-nums">
												{usdFmt(row.cost)}
											</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					)}
				</CardContent>
			</Card>
		</div>
	);
}

function MessagingTrendChart({
	data,
}: {
	data: readonly MessagingTrendPoint[];
}) {
	if (data.length === 0) {
		return (
			<p className="text-sm text-muted-foreground">
				No messaging activity yet.
			</p>
		);
	}
	return (
		<div className="h-64">
			<ResponsiveContainer width="100%" height="100%">
				<LineChart data={[...data]}>
					<CartesianGrid strokeDasharray="3 3" />
					<XAxis dataKey="date" />
					<YAxis />
					<Tooltip />
					<Line
						type="monotone"
						dataKey="sent"
						stroke="#6366f1"
						dot={false}
						name="Sent"
					/>
					<Line
						type="monotone"
						dataKey="delivered"
						stroke="#22c55e"
						dot={false}
						name="Delivered"
					/>
					<Line
						type="monotone"
						dataKey="received"
						stroke="#f59e0b"
						dot={false}
						name="Received"
					/>
				</LineChart>
			</ResponsiveContainer>
		</div>
	);
}
