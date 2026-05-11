/**
 * BORD-215 Phase 1 MVP: /insights — token spend + messaging metrics.
 *
 * Three tabs:
 *   - Overview: 4 metric tiles + 14-day trend chart
 *   - Messaging: funnel counts + daily trend
 *   - AI spend: spend by source + by model + token table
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
} from "@repo/database";
import { AppShell } from "@/components/app-shell";
import { InsightsWorkspace } from "@/components/insights-workspace";
import { deriveBreadcrumbs } from "@/lib/derive-breadcrumbs";
import { requireOperationsAccess } from "@/lib/settings-auth";

export default async function InsightsPage() {
	const { workspaceId } = await requireOperationsAccess();
	const admin = createAdminClient();

	// Fire all rollups in parallel. 7d for the top-line tiles, 14d for trend.
	const [spendByModel7d, spendBySource7d, funnel7d, trend14d, ctwa30d] =
		await Promise.all([
			getLlmSpendByModel(admin, workspaceId, 7),
			getLlmSpendBySource(admin, workspaceId, 7),
			getMessagingFunnel(admin, workspaceId, 7),
			getMessagingTrend(admin, workspaceId, 14),
			getCtwaAttribution(workspaceId, 30),
		]);

	return (
		<AppShell
			breadcrumbs={deriveBreadcrumbs("/insights")}
			description="Token spend + messaging metrics for this workspace."
			title="Insights"
		>
			<InsightsWorkspace
				ctwa30d={ctwa30d}
				funnel7d={funnel7d}
				spendByModel7d={spendByModel7d}
				spendBySource7d={spendBySource7d}
				trend14d={trend14d}
			/>
		</AppShell>
	);
}
