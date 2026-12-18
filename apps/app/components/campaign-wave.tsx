"use client";

import type { CampaignWave } from "@repo/database";
import { Button } from "@repo/design-system/components/ui/button";
import { useEffect, useRef, useState } from "react";
import { formatDateTime } from "@/lib/format-date";

type Run = CampaignWave["runs"][number];
type Counts = Pick<
	Run,
	| "recipients"
	| "withProviderId"
	| "linked"
	| "queuedUnsent"
	| "acceptedUnlinked"
>;

function DrainCounts({ counts }: { counts: Counts }) {
	const { recipients, withProviderId, linked, queuedUnsent, acceptedUnlinked } =
		counts;
	return (
		<dl className="space-y-1 text-sm tabular-nums">
			{[
				["Queued, no message", queuedUnsent],
				["Accepted, no message", acceptedUnlinked],
				["Linked, no provider ID", linked - withProviderId],
				[
					"Other unresolved",
					recipients - queuedUnsent - acceptedUnlinked - linked,
				],
				["With provider ID", withProviderId],
			].map(([label, count]) => (
				<div key={label} className="flex justify-between gap-2">
					<dt className="text-muted-foreground">{label}</dt>
					<dd>{count}</dd>
				</div>
			))}
		</dl>
	);
}

function WaveReport({
	wave,
	campaignId,
}: {
	wave: CampaignWave;
	campaignId: string;
}) {
	const [expanded, setExpanded] = useState<string | null>(null);
	const totals = wave.runs.reduce<Counts>(
		(sum, row) => ({
			recipients: sum.recipients + row.recipients,
			withProviderId: sum.withProviderId + row.withProviderId,
			linked: sum.linked + row.linked,
			queuedUnsent: sum.queuedUnsent + row.queuedUnsent,
			acceptedUnlinked: sum.acceptedUnlinked + row.acceptedUnlinked,
		}),
		{
			recipients: 0,
			withProviderId: 0,
			linked: 0,
			queuedUnsent: 0,
			acceptedUnlinked: 0,
		},
	);
	return (
		<div className="space-y-3">
			<div>
				<p className="font-medium">
					{wave.hasFamily
						? `${wave.runs.length} ${wave.runs.length === 1 ? "campaign" : "campaigns"} in this wave`
						: "No stored wave family. Showing only this campaign."}
				</p>
				<p className="text-xs text-muted-foreground">
					Checked {formatDateTime(wave.checkedAt)}
				</p>
			</div>
			<p>
				{totals.recipients
					? `${totals.withProviderId} of ${totals.recipients} recipients have provider IDs`
					: "No recipient rows"}
			</p>
			<DrainCounts counts={totals} />
			<p className="text-xs text-muted-foreground">
				Local acceptance and provider IDs do not confirm delivery. Counts are
				per recipient row. Dispatch jobs are not checked.
			</p>
			<ul
				className="max-h-80 divide-y overflow-y-auto"
				aria-label="Campaign runs in this wave"
			>
				{wave.runs.map((row) => (
					<li key={row.id} className="py-2">
						<button
							type="button"
							className="flex w-full flex-wrap items-center justify-between gap-2 text-left focus-visible:outline-offset-[-2px]"
							aria-expanded={expanded === row.id}
							onClick={() => setExpanded(expanded === row.id ? null : row.id)}
						>
							<span className="min-w-0 break-words">
								<span className="block font-medium">
									{row.name ?? row.id}
									{row.id === campaignId ? " (selected)" : ""}
								</span>
								{row.microTag ? (
									<span className="mr-2 text-xs">{row.microTag}</span>
								) : null}
								<span className="text-xs text-muted-foreground">
									{row.status}
								</span>
							</span>
							<span className="text-xs text-primary">
								{row.withProviderId}/{row.recipients} with IDs ·{" "}
								{expanded === row.id ? "Hide" : "Details"}
							</span>
						</button>
						{expanded === row.id ? (
							<div className="mt-2 space-y-2">
								<p className="break-all text-xs text-muted-foreground">
									{row.id}
								</p>
								<DrainCounts counts={row} />
							</div>
						) : null}
					</li>
				))}
			</ul>
		</div>
	);
}

export function CampaignWavePanel({ campaignId }: { campaignId: string }) {
	const [state, setState] = useState<
		"idle" | "loading" | "error" | CampaignWave
	>("idle");
	const current = useRef<AbortController | null>(null);
	useEffect(() => () => current.current?.abort(), []);
	async function load() {
		current.current?.abort();
		const controller = new AbortController();
		current.current = controller;
		setState("loading");
		try {
			const response = await fetch(
				`/api/campaigns/${encodeURIComponent(campaignId)}/wave`,
				{ cache: "no-store", signal: controller.signal },
			);
			if (!response.ok) throw new Error();
			const wave: CampaignWave = await response.json();
			if (!wave.runs.some((run) => run.id === campaignId)) throw new Error();
			if (!controller.signal.aborted) setState(wave);
		} catch {
			if (!controller.signal.aborted) setState("error");
		}
	}
	return (
		<section
			className="min-w-0 space-y-3 rounded-xl border border-border/70 p-4 text-sm"
			aria-label="Wave reconciliation"
		>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h3 className="font-medium">Wave reconciliation</h3>
				<Button
					type="button"
					size="sm"
					variant="outline"
					disabled={state === "loading"}
					onClick={load}
				>
					{state === "idle"
						? "Inspect wave"
						: state === "loading"
							? "Checking…"
							: state === "error"
								? "Retry wave"
								: "Refresh wave"}
				</Button>
			</div>
			{state === "error" ? (
				<p role="alert">Wave counts unavailable. Try again.</p>
			) : null}
			{typeof state === "object" ? (
				<WaveReport wave={state} campaignId={campaignId} />
			) : null}
		</section>
	);
}
