/**
 * BORD-215 Phase 1 MVP / BORD-847: /insights — token spend + messaging metrics.
 *
 * Three tabs:
 *   - Overview: 4 metric tiles + 14-day trend chart
 *   - Messaging: funnel counts + daily trend
 *   - AI spend: spend by source + by model + token table
 *
 * BORD-847: SSR-driven channel + date-range selectors. The effective channel
 * and window are resolved from searchParams (falling back to the workspace
 * default channel and the legacy 7d/14d/30d windows) and threaded into the
 * rollup helpers so the page re-fetches on navigation.
 *
 * All queries go through the BORD-215 rollup helpers in
 * `@repo/database/adapters/observability` (re-exported from the package root).
 */

import {
	createAdminClient,
	getCtwaAttribution,
	getLlmSpendByModel,
	getLlmSpendBySource,
	getMessagingFunnel,
	getMessagingTrend,
	getWorkspaceDefaultInsightsChannelId,
	listWorkspaceChannelsForInsights,
} from "@repo/database";
import { AppShell } from "@/components/app-shell";
import { InsightsWorkspace } from "@/components/insights-workspace";
import { deriveBreadcrumbs } from "@/lib/derive-breadcrumbs";
import { requireOperationsAccess } from "@/lib/settings-auth";

type InsightsSearchParams = {
	channel?: string | string[];
	from?: string | string[];
	to?: string | string[];
	days?: string | string[];
};

const firstParam = (
	value: string | string[] | undefined,
): string | undefined => (Array.isArray(value) ? value[0] : value);

// Accept yyyy-mm-dd (date-only) and normalise to a UTC ISO instant. `to` is
// pushed to the end of the day so the range is inclusive.
const isDateOnly = (value: string): boolean =>
	/^\d{4}-\d{2}-\d{2}$/.test(value);
const toFromIso = (value: string | undefined): string | undefined => {
	if (!value) return undefined;
	if (isDateOnly(value)) return `${value}T00:00:00.000Z`;
	const parsed = Date.parse(value);
	return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined;
};
const toToIso = (value: string | undefined): string | undefined => {
	if (!value) return undefined;
	if (isDateOnly(value)) return `${value}T23:59:59.999Z`;
	const parsed = Date.parse(value);
	return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined;
};

export default async function InsightsPage({
	searchParams,
}: {
	searchParams?: Promise<InsightsSearchParams>;
}) {
	const { workspaceId } = await requireOperationsAccess();
	const admin = createAdminClient();

	const resolved = searchParams ? await searchParams : undefined;
	const channelParam = firstParam(resolved?.channel);
	const fromParam = firstParam(resolved?.from);
	const toParam = firstParam(resolved?.to);
	const daysParam = firstParam(resolved?.days);

	// Channel list + workspace default resolved up front so the selector can
	// render and so we can fall back to the default when no channel param.
	const [channels, defaultChannelId] = await Promise.all([
		listWorkspaceChannelsForInsights(admin, workspaceId),
		getWorkspaceDefaultInsightsChannelId(admin, workspaceId),
	]);

	// Effective channel: explicit param wins, else workspace default, else all.
	// "all" is an explicit sentinel the UI uses to override the default.
	const selectedChannelId =
		channelParam === "all"
			? undefined
			: (channelParam ?? defaultChannelId ?? undefined);

	// Date window: explicit from/to wins, else `days` preset applied uniformly,
	// else the legacy per-tile windows (7d tiles / 14d trend / 30d ctwa).
	const fromIso = toFromIso(fromParam);
	const toIso = toToIso(toParam);
	const hasExplicitRange = Boolean(fromIso);
	const presetDays =
		daysParam && Number.isFinite(Number(daysParam))
			? Math.max(1, Math.min(365, Math.trunc(Number(daysParam))))
			: undefined;

	// Per-helper sinceDays fallbacks (used only when no explicit range/preset).
	const tilesDays = presetDays ?? 7;
	const trendDays = presetDays ?? 14;
	const ctwaDays = presetDays ?? 30;

	const queryOpts = hasExplicitRange
		? { channelId: selectedChannelId, fromIso, toIso }
		: { channelId: selectedChannelId };

	const [spendByModel7d, spendBySource7d, funnel7d, trend14d, ctwa30d] =
		await Promise.all([
			getLlmSpendByModel(admin, workspaceId, tilesDays, queryOpts),
			getLlmSpendBySource(admin, workspaceId, tilesDays, queryOpts),
			getMessagingFunnel(admin, workspaceId, tilesDays, queryOpts),
			getMessagingTrend(admin, workspaceId, trendDays, queryOpts),
			getCtwaAttribution(workspaceId, ctwaDays, queryOpts),
		]);

	return (
		<AppShell
			breadcrumbs={deriveBreadcrumbs("/insights")}
			description="Token spend + messaging metrics for this workspace."
			title="Insights"
		>
			<InsightsWorkspace
				channels={channels.map((channel) => ({
					id: channel.id,
					displayName: channel.displayName,
					phoneE164: channel.phoneE164,
					isDefault: channel.id === defaultChannelId,
				}))}
				selectedChannelId={selectedChannelId ?? null}
				defaultChannelId={defaultChannelId}
				selectedDays={presetDays ?? null}
				selectedFrom={fromParam ?? null}
				selectedTo={toParam ?? null}
				ctwa30d={ctwa30d}
				funnel7d={funnel7d}
				spendByModel7d={spendByModel7d}
				spendBySource7d={spendBySource7d}
				trend14d={trend14d}
			/>
		</AppShell>
	);
}
