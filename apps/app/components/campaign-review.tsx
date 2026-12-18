import {
	Alert,
	AlertDescription,
	AlertTitle,
} from "@repo/design-system/components/ui/alert";
import { Button } from "@repo/design-system/components/ui/button";
import { Input } from "@repo/design-system/components/ui/input";
import { Label } from "@repo/design-system/components/ui/label";
import {
	type Campaign,
	campaignMaterializationMetadataSchema,
	campaignMetadataV1Schema,
	isCampaignOptOutLabel,
} from "@repo/domain";
import { AlertTriangleIcon } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { z } from "zod";
import { formatDateTime } from "@/lib/format-date";

const SAMPLE_LIMIT = 5;
const CONFIRMATION = "LAUNCH";
const count = z.number().int().nonnegative();
const previewSchema = z.object({
	eligibleCount: count,
	suppressedCount: count,
	invalidCount: count,
	duplicateCount: count,
	duplicatePhoneCount: count.optional(),
	stagedCount: count.optional(),
	queuedRecipientCount: count,
	reviewToken: z.string().nullish(),
	sampleRecipients: z
		.array(
			z.object({
				contactId: z.string().min(1),
				phoneE164: z.string().nullable(),
				consentState: z.string().nullable(),
				subscriberStatus: z.string().nullable(),
				templateName: z.string().nullable(),
				templateLocale: z.string().nullable(),
				renderedBody: z.string(),
			}),
		)
		.max(SAMPLE_LIMIT)
		.refine(
			(samples) =>
				new Set(samples.map((sample) => sample.contactId)).size ===
				samples.length,
		),
});
type Preview = z.infer<typeof previewSchema>;

// A launch response may have only the row, not hydrated metadata/counters.
// Keep the reviewed binding until the refreshed workspace snapshot arrives.
const launchedSchema = z.object({
	id: z.string(),
	status: z.literal("running"),
	queuedCount: count.optional(),
	sentCount: count,
	deliveredCount: count,
	readCount: count,
	failedCount: count,
});

const optOutButton = z.object({
	type: z.literal("button"),
	sub_type: z.literal("quick_reply"),
	index: z.int().min(0).max(9),
	parameters: z.tuple([
		z.object({
			type: z.literal("payload"),
			payload: z.literal("marketing_opt_out"),
		}),
	]),
});

// No inference from the audience label, a historic insertion count or an
// arbitrary set of queued rows. The server independently checks provenance.
function draftBlock(campaign: Campaign) {
	const { metadata, queuedCount } = campaign;
	const source = metadata?.audienceDefinition;
	const binding = metadata?.templateBinding;
	if (
		!metadata ||
		!source ||
		campaign.isCustomBatch ||
		"batchKey" in metadata ||
		binding?.sourceFirstNameColumn ||
		!campaignMetadataV1Schema.safeParse(metadata).success ||
		(source.kind !== "tags" &&
			(source.tagIds?.length || source.tagLabels?.length)) ||
		(source.kind !== "segment" && source.segment) ||
		(source.kind === "tags" &&
			(!source.tagIds?.length || source.tagIds.some((id) => !id.trim()))) ||
		(source.kind === "segment" &&
			(!source.segment?.filters.length ||
				source.segment.filters.some(
					({ field, operator, value }) =>
						field === "tags" ||
						(field === "tag_ids" &&
							(operator !== "in" ||
								!Array.isArray(value) ||
								!value.length ||
								value.some((id) => !id.trim()))),
				)))
	) {
		return "Legacy or custom audience. Reconcile this draft with its original source or create a new draft. No recipients will be added here.";
	}
	if (campaign.sendStartAt)
		return "This draft has a start time. Check its schedule before taking any action.";
	if (
		!binding?.templateId?.trim() ||
		!binding.templateName?.trim() ||
		!binding.locale.trim() ||
		binding.templateName !== campaign.messageTemplate
	) {
		return "The exact template and locale could not be verified. Refresh or create a new draft with an approved template.";
	}
	if (
		campaign.status !== "draft" ||
		[
			campaign.sentCount,
			campaign.deliveredCount,
			campaign.readCount,
			campaign.failedCount,
		].some((n) => n !== 0) ||
		queuedCount === undefined ||
		!count.safeParse(queuedCount).success
	) {
		return "Recipient outcomes or the queue count are unknown. Refresh to check the latest totals.";
	}
	if (metadata.launchSafety?.requireOptOutFooter) {
		const stop = metadata.responseRoutes?.marketing_opt_out;
		if (
			!stop ||
			!isCampaignOptOutLabel(stop.label) ||
			stop.actions.length !== 1 ||
			stop.actions[0].type !== "record_opt_out" ||
			!binding.runtimeComponents?.some(
				(component) => optOutButton.safeParse(component).success,
			)
		) {
			return "Draft only: this template has no supported opt-out button linked to Record marketing opt-out. Create a draft with an approved STOP quick reply to stage recipients.";
		}
	}
	if ((metadata.materialization?.materializedCount ?? 0) !== queuedCount) {
		return "The queue does not match the recorded stage. Refresh and reconcile before continuing.";
	}
	return null;
}

function duplicateLabel({
	duplicatePhoneCount,
	duplicateCount,
}: {
	duplicatePhoneCount?: number;
	duplicateCount: number;
}) {
	if (duplicatePhoneCount !== undefined)
		return `${duplicatePhoneCount} duplicate ${duplicatePhoneCount === 1 ? "phone" : "phones"}`;
	return `${duplicateCount} ${duplicateCount === 1 ? "duplicate" : "duplicates"}`;
}

function releaseBlock(campaign: Campaign, preview: Preview) {
	const queued = preview.queuedRecipientCount;
	if (
		!queued ||
		queued !== campaign.queuedCount ||
		(preview.stagedCount !== undefined && preview.stagedCount !== queued) ||
		preview.eligibleCount !== queued
	) {
		return "The preview does not match the queued recipients. Refresh and reconcile the audience.";
	}
	if (
		preview.invalidCount ||
		campaign.metadata?.materialization?.invalidCount !== 0
	) {
		return "Invalid or unchecked recipients. Resolve the audience issues before launch.";
	}
	const limit = campaign.metadata?.launchSafety?.maxRecipients;
	if (limit !== undefined && queued > limit)
		return "The queue exceeds this draft’s recipient limit.";
	const binding = campaign.metadata?.templateBinding;
	if (
		!preview.sampleRecipients.length ||
		preview.sampleRecipients.length > queued ||
		preview.sampleRecipients.some(
			(sample) =>
				sample.consentState !== "opted_in" ||
				sample.subscriberStatus !== "subscribed" ||
				!/^\+[1-9]\d{6,14}$/.test(sample.phoneE164 ?? "") ||
				!sample.renderedBody.trim() ||
				/[{}]/.test(sample.renderedBody) ||
				sample.templateName !== binding?.templateName ||
				sample.templateLocale !== binding?.locale,
		)
	) {
		return "The sample is incomplete or inconsistent. Check consent, template and rendered text before launch.";
	}
	if (!/^[a-f0-9]{64}$/.test(preview.reviewToken ?? ""))
		return "The server could not verify this staged audience. Check the safety requirements and preview again.";
	return null;
}

type Step = "materialize" | "preview" | "launch";
const failure = {
	materialize:
		"Staging could not be confirmed. Check the refreshed queue before staging again.",
	preview:
		"Preview unavailable. Verify the audience, approved template and sender, then try again.",
	launch:
		"Launch could not be confirmed. Check status and safety requirements before reviewing again. Do not repeat a send.",
};

export function CampaignReview({
	campaign,
	canLaunch,
	refreshing,
	onRefresh,
	onLaunched,
	onWriting,
}: {
	campaign: Campaign;
	canLaunch: boolean;
	refreshing: boolean;
	onRefresh: () => void;
	onLaunched: (campaign: Campaign) => void;
	onWriting: (writing: boolean) => void;
}) {
	const [busy, setBusy] = useState<Step | null>(null);
	const [error, setError] = useState<string | null>(null);
	// Each visit to a snapshot has a distinct identity. Even an out-of-order
	// response for a previously selected object cannot revive a confirmation.
	const snapshot = useMemo(() => ({ campaign }), [campaign]);
	const [receipt, setReceipt] = useState<{
		snapshot: typeof snapshot;
		preview: Preview;
	} | null>(null);
	const [pendingRefresh, setPendingRefresh] = useState<Campaign | null>(null);
	const preview = receipt?.snapshot === snapshot ? receipt.preview : null;
	const blocked = draftBlock(campaign);
	const releaseProblem = preview && releaseBlock(campaign, preview);
	const staged = Boolean(campaign.queuedCount);
	const disabled = refreshing || busy !== null || pendingRefresh === campaign;
	const safety = campaign.metadata?.launchSafety;
	const stage = campaign.metadata?.materialization;

	async function request(
		step: Step,
		confirmation?: { word: string; recipients: string },
	) {
		if (disabled || blocked) return;
		if (step === "materialize" ? staged || stage : !staged) return;
		let body: string | undefined;
		if (step === "launch") {
			if (
				!canLaunch ||
				!preview ||
				releaseProblem ||
				confirmation?.word !== CONFIRMATION ||
				confirmation.recipients !== String(preview.queuedRecipientCount)
			)
				return;
			body = JSON.stringify({
				confirm: confirmation.word,
				acknowledgedRecipientCount: preview.queuedRecipientCount,
				reviewToken: preview.reviewToken,
			});
		}
		setReceipt(null);
		setBusy(step);
		setError(null);
		if (step !== "preview") onWriting(true);
		try {
			const path =
				step === "preview" ? `preview?sampleLimit=${SAMPLE_LIMIT}` : step;
			const response = await fetch(
				`/api/campaigns/${encodeURIComponent(campaign.id)}/${path}`,
				{
					method: "POST",
					cache: "no-store",
					signal: AbortSignal.timeout(60_000),
					...(body
						? { body, headers: { "Content-Type": "application/json" } }
						: {}),
				},
			);
			if (response.status !== 200) throw response;
			const data = await response.json();
			if (step === "preview") {
				setReceipt({ snapshot, preview: previewSchema.parse(data.preview) });
				return;
			}
			if (step === "materialize") {
				// materializedCount counts inserts, not the current queue. Only a
				// new server snapshot can advance the draft to preview.
				campaignMaterializationMetadataSchema.parse(data.materialization);
				setPendingRefresh(campaign);
			} else {
				const result = launchedSchema.parse(data.campaign);
				if (result.id !== campaign.id) throw new Error("Campaign mismatch");
				onLaunched({ ...campaign, ...result });
			}
			onRefresh();
		} catch (reason) {
			setError(
				reason instanceof Response && [401, 403].includes(reason.status)
					? "Access denied. Refresh your session and check your workspace permissions."
					: failure[step],
			);
			if (step !== "preview") setPendingRefresh(campaign);
			onRefresh();
		} finally {
			setBusy(null);
			if (step !== "preview") onWriting(false);
		}
	}

	if (blocked) return <ReviewAlert message={blocked} />;
	return (
		<div className="space-y-4 text-sm">
			<section className="space-y-2 rounded-xl border bg-card p-4">
				<h3 className="font-semibold">
					{staged
						? `Staged · ${campaign.queuedCount} queued`
						: stage
							? "No eligible recipients"
							: "Stage the audience"}
				</h3>
				{stage && (
					<p className="text-muted-foreground">
						{formatDateTime(stage.materializedAt)} · {stage.materializedCount}{" "}
						added · {stage.skippedOptOutCount} opt-outs skipped ·{" "}
						{duplicateLabel(stage)} · {stage.invalidCount ?? "Unknown"} invalid
					</p>
				)}
				{stage && stage.sourceCount !== undefined && (
					<div className="flex flex-wrap gap-x-4 gap-y-1 tabular-nums text-muted-foreground">
						<span>{stage.sourceCount} source contacts</span>
						{stage.skippedMissingOptInCount !== undefined && (
							<span>
								{stage.skippedMissingOptInCount} without verified permission
							</span>
						)}
						{stage.skippedDeletedCount !== undefined && (
							<span>
								{stage.skippedDeletedCount} deleted or pending deletion
							</span>
						)}
					</div>
				)}
				{stage && !staged && (
					<p>
						No recipients were staged. Verify permission and correct the source,
						then create a new draft. This snapshot cannot be changed.
					</p>
				)}
				{campaign.metadata?.launchConversationLabels?.length ? (
					<p>
						Conversation labels:{" "}
						{campaign.metadata.launchConversationLabels.join(", ")}
					</p>
				) : null}
				{safety?.maxRecipients !== undefined && (
					<p>Recipient limit: {safety.maxRecipients}</p>
				)}
				{safety?.requireSafetyPreflight && (
					<p>A matching safety audit is required. A sample is not an audit.</p>
				)}
				{safety?.requireOptOutFooter && (
					<p>
						Check that the message includes the required opt-out instructions.
					</p>
				)}
				<p className="text-muted-foreground">
					{staged
						? "Preview the queue and sample messages before launch. This does not send anything."
						: "Staging saves recipients to this draft. It does not send or schedule messages."}
				</p>
				{staged ? (
					<Button
						type="button"
						disabled={disabled}
						onClick={() => request("preview")}
					>
						{busy === "preview" ? "Loading preview…" : "Preview recipients"}
					</Button>
				) : !stage ? (
					<Button
						type="button"
						disabled={disabled}
						onClick={() => request("materialize")}
					>
						{busy === "materialize" ? "Staging…" : "Stage recipients"}
					</Button>
				) : null}
				{!canLaunch && (
					<p>Only a workspace owner or admin can launch this campaign.</p>
				)}
			</section>
			{busy === "launch" && <p role="status">Requesting launch…</p>}
			{!error && pendingRefresh === campaign && (
				<p role="status">
					Waiting for the current queue. Refresh the campaign if the count does
					not update.
				</p>
			)}
			{error && <ReviewAlert message={error} />}
			{preview && (
				<>
					<section className="space-y-3">
						<h3 className="font-semibold" aria-live="polite">
							Preview · {preview.queuedRecipientCount} queued
						</h3>
						<div className="flex flex-wrap gap-x-4 gap-y-1 tabular-nums text-muted-foreground">
							<span>{preview.eligibleCount} eligible</span>
							<span>{preview.suppressedCount} suppressed</span>
							<span>{duplicateLabel(preview)}</span>
							<span>{preview.invalidCount} invalid</span>
						</div>
						<p>
							Sample message bodies ({preview.sampleRecipients.length}). Check
							names, wording and language. Verify media, buttons and routing
							separately. This is not a test send or a full audit.
						</p>
						{preview.sampleRecipients.map((sample) => (
							<div
								key={sample.contactId}
								className="space-y-2 rounded-lg border bg-card p-3"
							>
								<div className="text-xs text-muted-foreground">
									{sample.phoneE164
										? `•••• ${sample.phoneE164.slice(-4)}`
										: "No number"}{" "}
									· {sample.templateName} ({sample.templateLocale}) ·{" "}
									{sample.consentState === "opted_in" &&
									sample.subscriberStatus === "subscribed"
										? "Opted in"
										: "Consent not verified"}
								</div>
								<p className="whitespace-pre-wrap">{sample.renderedBody}</p>
							</div>
						))}
					</section>
					{releaseProblem ? (
						<ReviewAlert message={releaseProblem} />
					) : (
						canLaunch && (
							<ConfirmLaunch
								count={preview.queuedRecipientCount}
								disabled={disabled}
								onConfirm={(word, recipients) =>
									request("launch", { word, recipients })
								}
							/>
						)
					)}
				</>
			)}
		</div>
	);
}

function ReviewAlert({ message }: { message: string }) {
	return (
		<Alert variant="destructive">
			<AlertTriangleIcon />
			<AlertTitle>Review on hold</AlertTitle>
			<AlertDescription>{message}</AlertDescription>
		</Alert>
	);
}

function ConfirmLaunch({
	count,
	disabled,
	onConfirm,
}: {
	count: number;
	disabled: boolean;
	onConfirm: (word: string, recipients: string) => void;
}) {
	const [word, setWord] = useState("");
	const [recipients, setRecipients] = useState("");
	const id = useId();
	return (
		<section className="space-y-4 rounded-xl border bg-card p-4">
			<h3 className="font-semibold">Confirm launch</h3>
			<p>
				This requests dispatch to {count} queued{" "}
				{count === 1 ? "recipient" : "recipients"}. To keep the draft on hold,
				close this review.
			</p>
			<div className="grid gap-3 sm:grid-cols-2">
				<div className="space-y-2">
					<Label htmlFor={`${id}-count`}>Enter recipient count</Label>
					<Input
						autoComplete="off"
						id={`${id}-count`}
						inputMode="numeric"
						value={recipients}
						onChange={(event) => setRecipients(event.target.value)}
					/>
				</div>
				<div className="space-y-2">
					<Label htmlFor={`${id}-word`}>Type {CONFIRMATION}</Label>
					<Input
						autoComplete="off"
						id={`${id}-word`}
						spellCheck={false}
						value={word}
						onChange={(event) => setWord(event.target.value)}
					/>
				</div>
			</div>
			<Button
				type="button"
				disabled={
					disabled || word !== CONFIRMATION || recipients !== String(count)
				}
				onClick={() => onConfirm(word, recipients)}
			>
				Launch for {count} {count === 1 ? "recipient" : "recipients"}
			</Button>
		</section>
	);
}
