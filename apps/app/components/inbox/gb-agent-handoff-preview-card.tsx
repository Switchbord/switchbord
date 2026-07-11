"use client";

/**
 * Variant B of the pending-draft card: a review-only handoff preview for
 * connector drafts whose route resolves to `human_review`.
 *
 * Render rules (enforced by the test suite, not just by the eyes):
 *  - No Accept/Send button. No CRM-side-effect buttons.
 *  - Customer-visible body text from `draft.content` is NEVER rendered here.
 *    If the parent has a non-empty `agentNote` it is surfaced inside a subdued
 *    "Agent note" block, never as a sendable draft body.
 *  - Evidence URLs only become links when they are HTTPS and free of
 *    userinfo/query/fragment — the upstream mapper already enforces this; the
 *    component additionally guards against accidental misuse.
 *  - Empty packet/proposed-actions/evidence sections are not rendered at all.
 *
 * The component is intentionally render-only: feature-flag gating happens in
 * the parent (`inbox-workspace.tsx`). Mounting this component directly with
 * the flag OFF in a test must never throw.
 */

import { Button } from "@repo/design-system/components/ui/button";
import { useTranslations } from "next-intl";
import type { ConnectorDraftPreview } from "../../lib/connector-draft-preview";

const MAX_VISIBLE_EVIDENCE = 5;

export interface GbAgentHandoffPreviewCardProps {
	readonly preview: ConnectorDraftPreview;
	readonly proposedAtLabel: string;
	readonly onDismiss: () => void;
	/**
	 * Optional subdued "Agent note" block. Never pass `draft.content` from a
	 * `human_review` draft into this prop — the entire point of Variant B is
	 * that customer-visible body content is not surfaced.
	 */
	readonly agentNote?: string | null;
}

export function GbAgentHandoffPreviewCard({
	preview,
	proposedAtLabel,
	onDismiss,
	agentNote,
}: GbAgentHandoffPreviewCardProps) {
	const t = useTranslations("inbox.workspace.drafts");
	const { handoffPreview, trip, proposedActions, evidence, connectorId } =
		preview;

	const visibleEvidence = evidence.slice(0, MAX_VISIBLE_EVIDENCE);
	const hiddenEvidenceCount = Math.max(
		0,
		evidence.length - visibleEvidence.length,
	);

	return (
		<div
			className="rounded-lg border border-l-4 border-amber-400/60 bg-amber-50/60 dark:border-amber-700 dark:bg-amber-950/20 p-3 space-y-3"
			data-testid="gb-agent-handoff-preview-card"
		>
			<div className="flex flex-wrap items-center gap-2 text-xs font-medium text-amber-900 dark:text-amber-200">
				<span>{t("gbAgentHandoffTitle")}</span>
				<span className="font-normal text-amber-800/70 dark:text-amber-300/70">
					{proposedAtLabel}
				</span>
			</div>

			<div className="flex flex-wrap items-center gap-1.5 text-[11px]">
				<span className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium bg-yellow-100 text-yellow-800 dark:bg-yellow-900/40 dark:text-yellow-300">
					{t("gbAgentHandoffSubtitle")}
				</span>
				{connectorId ? (
					<span className="font-mono bg-muted/60 rounded px-1.5 py-0.5 text-[10px] text-muted-foreground">
						{connectorId}
					</span>
				) : null}
				{/*
				  The handoff type is shown inside the packet section below as a
				  labeled <dt>/<dd> row. We deliberately omit the mono badge here
				  to avoid duplicating the value in the same card.
				*/}
			</div>

			{trip ? (
				<div
					className="space-y-1.5 rounded border border-amber-300/60 bg-amber-100/50 p-2 dark:border-amber-800/60 dark:bg-amber-900/20"
					data-testid="gb-agent-handoff-trip"
				>
					<div className="text-[11px] font-medium text-amber-900 dark:text-amber-200">
						{t("gbAgentHandoffTripTitle")}
					</div>
					<div className="font-mono text-[10px] text-amber-900/80 dark:text-amber-300/80">
						{trip.id}
					</div>
					{trip.reason ? (
						<div className="text-[11px] text-foreground">
							<span className="font-medium text-muted-foreground">
								{t("gbAgentHandoffTripReason")}
							</span>{" "}
							<span>{trip.reason}</span>
						</div>
					) : null}
					{trip.trippedCheck ? (
						<div className="text-[10px] text-muted-foreground">
							{t("gbAgentHandoffTripCheck")} {trip.trippedCheck}
						</div>
					) : null}
					{trip.blockedActions.length > 0 ? (
						<div className="text-[11px] text-foreground">
							<span className="font-medium text-muted-foreground">
								{t("gbAgentHandoffTripBlockedActions")}
							</span>{" "}
							<span className="font-mono text-[10px]">
								{trip.blockedActions.join(", ")}
							</span>
						</div>
					) : null}
					{trip.boundary ? (
						<span className="inline-flex items-center rounded bg-amber-200/70 px-1.5 py-0.5 text-[10px] font-medium text-amber-900 dark:bg-amber-800/50 dark:text-amber-200">
							{trip.boundary}
						</span>
					) : null}
				</div>
			) : null}

			{handoffPreview ? (
				<dl className="space-y-2 text-xs text-foreground">
					{handoffPreview.handoffType ? (
						<div className="flex flex-wrap gap-x-2">
							<dt className="font-medium text-muted-foreground">
								{t("gbAgentHandoffType")}
							</dt>
							<dd className="font-mono">{handoffPreview.handoffType}</dd>
						</div>
					) : null}
					{handoffPreview.recommendedQueue ? (
						<div className="flex flex-wrap gap-x-2">
							<dt className="font-medium text-muted-foreground">
								{t("gbAgentHandoffRecommendedQueue")}
							</dt>
							<dd className="font-mono">{handoffPreview.recommendedQueue}</dd>
						</div>
					) : null}
					{handoffPreview.openTasks.length > 0 ? (
						<div>
							<dt className="font-medium text-muted-foreground">
								{t("gbAgentHandoffOpenTasks")}
							</dt>
							<dd>
								<ul className="list-disc pl-5 space-y-0.5">
									{handoffPreview.openTasks.map((task) => (
										<li key={task}>{task}</li>
									))}
								</ul>
							</dd>
						</div>
					) : null}
					{handoffPreview.requiredVerification.length > 0 ? (
						<div>
							<dt className="font-medium text-muted-foreground">
								{t("gbAgentHandoffRequiredVerification")}
							</dt>
							<dd>
								<ul className="list-disc pl-5 space-y-0.5">
									{handoffPreview.requiredVerification.map((item) => (
										<li key={item}>{item}</li>
									))}
								</ul>
							</dd>
						</div>
					) : null}
					{handoffPreview.dryRunBoundary.length > 0 ? (
						<div>
							<dt className="font-medium text-muted-foreground">
								{t("gbAgentHandoffDryRunBoundary")}
							</dt>
							<dd>
								<ul className="list-disc pl-5 space-y-0.5">
									{handoffPreview.dryRunBoundary.map((item) => (
										<li key={item}>{item}</li>
									))}
								</ul>
							</dd>
						</div>
					) : null}
				</dl>
			) : null}

			{proposedActions.length > 0 ? (
				<div className="space-y-1">
					<div className="text-[11px] font-medium text-muted-foreground">
						{t("gbAgentHandoffProposedActions")}
					</div>
					<ul className="flex flex-wrap gap-1.5">
						{proposedActions.map((action) => (
							<li
								key={`${action.type}:${action.label ?? ""}`}
								className="inline-flex flex-col rounded border border-muted-foreground/20 bg-muted/40 px-2 py-1 text-[11px] text-muted-foreground"
							>
								<span className="font-medium text-foreground">
									{action.label ?? action.type}
								</span>
								<span className="text-[10px] text-muted-foreground">
									{t("gbAgentHandoffProposedActionsReviewOnly")}
								</span>
							</li>
						))}
					</ul>
				</div>
			) : null}

			{visibleEvidence.length > 0 ? (
				<div className="space-y-1">
					<div className="text-[11px] font-medium text-muted-foreground">
						{t("gbAgentHandoffEvidence")}
					</div>
					<ul className="space-y-0.5 text-[11px]">
						{visibleEvidence.map((item) => {
							const key = `${item.type}:${item.id}`;
							if (item.type === "message") {
								return (
									<li key={key} className="font-mono text-muted-foreground">
										{item.id}
									</li>
								);
							}
							if (item.type === "connector" || item.url !== undefined) {
								const isSafeLink = item.url?.startsWith("https://") === true;
								const label =
									item.type === "connector"
										? t("gbAgentHandoffEvidenceConnectorLabel", { id: item.id })
										: (item.quote ?? item.id);
								return (
									<li key={key} className="text-muted-foreground">
										{isSafeLink ? (
											<a
												href={item.url}
												className="underline underline-offset-2 hover:text-foreground"
												rel="noreferrer noopener"
												target="_blank"
											>
												{label}
											</a>
										) : (
											<span>{label}</span>
										)}
									</li>
								);
							}
							return (
								<li key={key} className="text-muted-foreground">
									{item.quote ?? item.id}
								</li>
							);
						})}
					</ul>
					{hiddenEvidenceCount > 0 ? (
						<div className="text-[10px] text-muted-foreground">
							{t("gbAgentHandoffEvidenceMore", { count: hiddenEvidenceCount })}
						</div>
					) : null}
				</div>
			) : null}

			{agentNote && agentNote.trim().length > 0 ? (
				<div className="rounded border border-muted-foreground/20 bg-muted/40 p-2 text-[11px] text-muted-foreground">
					<div className="font-medium text-foreground">
						{t("gbAgentHandoffAgentNote")}
					</div>
					<div className="whitespace-pre-wrap">{agentNote}</div>
				</div>
			) : null}

			<div className="flex flex-wrap items-center gap-2 pt-1">
				<Button
					size="sm"
					variant="outline"
					className="gap-1 text-muted-foreground"
					onClick={onDismiss}
					data-testid="gb-agent-handoff-preview-dismiss"
				>
					{t("gbAgentHandoffDismiss")}
				</Button>
			</div>
		</div>
	);
}
