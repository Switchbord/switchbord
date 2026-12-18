"use client";

import { Button } from "@repo/design-system/components/ui/button";
import type { Campaign } from "@repo/domain";
import { useEffect, useState } from "react";
import { useSafeTranslations } from "@/hooks/use-safe-translations";
import {
	campaignRunHealthSchema,
	type RunHealth,
} from "@/lib/campaign-run-health";
import { formatDateTime } from "@/lib/format-date";

type Props = { campaignId: string; refreshKey?: string | number };

// Re-staging can replace the audience without changing the status or count.
export const campaignHealthRefreshKey = (campaign: Campaign) =>
	[
		campaign.status,
		campaign.metadata?.materialization?.materializedAt,
		campaign.sendStartAt,
		campaign.queuedCount,
		campaign.sentCount,
		campaign.deliveredCount,
		campaign.readCount,
		campaign.failedCount,
	].join(":");

// Clear evidence synchronously on selection, staging or launch, even for the same ID.
export function CampaignRunHealth({ campaignId, refreshKey }: Props) {
	return (
		<HealthPanel
			campaignId={campaignId}
			key={`${campaignId}:${refreshKey ?? ""}`}
		/>
	);
}

function HealthPanel({ campaignId }: Props) {
	const { t } = useSafeTranslations("campaignRunHealth");
	const [health, setHealth] = useState<RunHealth | "unavailable" | null>(null);
	const [attempt, setAttempt] = useState(0);

	useEffect(() => {
		const controller = new AbortController();
		const { signal } = controller;
		const timeout = window.setTimeout(() => {
			controller.abort();
			setHealth("unavailable");
		}, 15_000);
		async function load() {
			try {
				const response = await fetch(
					`/api/campaigns/${encodeURIComponent(campaignId)}/health`,
					{
						method: "GET",
						cache: "no-store",
						signal,
					},
				);
				if (response.status !== 200) throw new Error("unavailable");
				const data = campaignRunHealthSchema.parse(
					(await response.json()).health,
				);
				if (data.campaignId !== campaignId) throw new Error("wrong_campaign");
				if (!signal.aborted) setHealth(data);
			} catch {
				if (!signal.aborted) setHealth("unavailable");
			} finally {
				window.clearTimeout(timeout);
			}
		}
		// Search can change the selected row while typing. Coalesce only initial reads.
		const start = window.setTimeout(load, attempt ? 0 : 150);
		return () => {
			controller.abort();
			window.clearTimeout(start);
			window.clearTimeout(timeout);
		};
	}, [campaignId, attempt]);

	return (
		<section
			aria-label={t("title")}
			className="@container min-w-0 space-y-2 rounded-xl border border-border/70 p-3 text-xs [overflow-wrap:anywhere]"
		>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h3 className="text-sm font-medium">{t("title")}</h3>
				<Button
					type="button"
					size="sm"
					variant="outline"
					disabled={!health}
					onClick={() => {
						setHealth(null);
						setAttempt((n) => n + 1);
					}}
				>
					{t("refresh")}
				</Button>
			</div>
			<div aria-live="polite">
				{health === "unavailable" ? (
					<p role="alert" className="text-destructive">
						{t("unavailable")}
					</p>
				) : health ? (
					<Evidence health={health} />
				) : (
					<p className="text-muted-foreground">{t("loading")}</p>
				)}
			</div>
		</section>
	);
}

function Evidence({ health }: { health: RunHealth }) {
	const { t } = useSafeTranslations("campaignRunHealth");
	const { recipients: r, jobs } = health;
	const metrics = [
		["providerIds", `${r.providerIds} / ${r.total}`],
		["missingProviderIds", r.missingProviderIds],
		["queued", r.queued],
		["queuedUnlinked", r.queuedUnlinked],
		["accepted", r.accepted],
		["acceptedUnlinked", r.acceptedUnlinked],
		["linked", r.linked],
		["linkedMissingProviderIds", r.linkedMissingProviderIds],
		["delivered", r.delivered],
		["read", r.read],
		["failed", r.failed],
		["failedWithProviderId", r.failedWithProviderId],
	] as const;
	return (
		<div className="space-y-3 tabular-nums">
			<div className="flex flex-wrap justify-between gap-x-3 gap-y-1 text-muted-foreground">
				<span
					className={
						health.state === "attention"
							? "font-medium text-amber-700 dark:text-amber-400"
							: undefined
					}
				>
					{t(health.state)}
				</span>
				<span>
					{t("checked")}{" "}
					<time dateTime={health.checkedAt}>
						{formatDateTime(health.checkedAt)}
					</time>
				</span>
			</div>
			{health.attention.length > 0 && (
				<ul className="list-disc space-y-1 pl-4">
					{health.attention.map((reason) => (
						<li key={reason}>
							{t(reason, {
								stale: jobs.stale,
								optedOut: r.skippedOptOut,
								withoutId: r.failed - r.failedWithProviderId,
							})}
						</li>
					))}
				</ul>
			)}
			<dl className="grid gap-x-4 gap-y-1 @xs:grid-cols-2">
				{metrics.map(([label, value]) => (
					<div key={label} className="flex justify-between gap-2">
						<dt className="text-muted-foreground">{t(label)}</dt>
						<dd className="max-w-1/2 shrink-0 text-right font-medium">
							{value}
						</dd>
					</div>
				))}
			</dl>
			<table className="w-full text-right">
				<thead className="text-muted-foreground">
					<tr>
						<th className="text-left" scope="col">
							{t("dispatchJobs")}
						</th>
						<th className="pl-2" scope="col">
							{t("campaign")}
						</th>
						<th className="pl-2" scope="col">
							{t("message")}
						</th>
					</tr>
				</thead>
				<tbody>
					{(["pending", "running", "rate_limited"] as const).map((status) => (
						<tr key={status} className="border-t">
							<th className="py-1 text-left font-medium" scope="row">
								{t(status === "rate_limited" ? "rateLimited" : status)}
							</th>
							<td>{jobs.campaign[status]}</td>
							<td>{jobs.message[status]}</td>
						</tr>
					))}
				</tbody>
			</table>
			<p className="text-muted-foreground">{t("note")}</p>
		</div>
	);
}
