"use client";

import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import { Checkbox } from "@repo/design-system/components/ui/checkbox";
import { Input } from "@repo/design-system/components/ui/input";
import { Label } from "@repo/design-system/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@repo/design-system/components/ui/select";
import { TagInput } from "@repo/design-system/components/ui/tag-input";
import type {
	Campaign,
	CampaignAudienceDefinition,
	CampaignMetadataV1,
	SegmentDefinition,
	Tag,
	Template,
} from "@repo/domain";
import {
	CheckCircle2Icon,
	EyeIcon,
	FileTextIcon,
	RocketIcon,
	ShieldCheckIcon,
	UsersIcon,
} from "lucide-react";
import { useCallback, useId, useMemo, useState } from "react";

import { AudiencePreview } from "./audience-preview";
import { SegmentBuilder } from "./segment-builder";
import { TemplateHeaderMediaAssetPicker } from "./template-header-media-asset-picker";
import { templateRequiresImageHeader } from "./template-image-header";

interface BroadcastComposerProps {
	/** Available templates for the broadcast */
	templates: Template[];
	/** All tags in the workspace (for TagInput suggestions and audience count) */
	tags: Tag[];
	/** Callback when broadcast is successfully created */
	onCreated?: () => void;
}

type MaterializationSummary = {
	materializedCount: number;
	skippedOptOutCount: number;
	invalidCount?: number;
	duplicateCount: number;
	materializedAt?: string;
};

type CampaignPreview = {
	eligibleCount: number;
	suppressedCount: number;
	invalidCount: number;
	duplicateCount: number;
	queuedRecipientCount: number;
	sampleRecipients: Array<{
		contactId: string;
		name: string | null;
		phoneE164: string | null;
		locale: string | null;
		consentState: string | null;
		subscriberStatus: string | null;
		templateName: string | null;
		templateLocale: string | null;
		templateComponents: unknown[];
		renderedBody: string;
	}>;
};

const FUTURA_RESPONSE_ROUTES: NonNullable<
	CampaignMetadataV1["responseRoutes"]
> = {
	futura_not_booked: {
		label: "Non ho ancora prenotato",
		actions: [
			{ type: "tag_contact", tagLabel: "futura_not_booked" },
			{ type: "open_conversation", queue: "sales" },
		],
	},
	futura_already_booked: {
		label: "Ho già prenotato",
		actions: [{ type: "tag_contact", tagLabel: "futura_already_booked" }],
	},
	marketing_opt_out: {
		label: "Non contattatemi più",
		actions: [{ type: "record_opt_out", reason: "marketing_button" }],
	},
};

const DEFAULT_MAX_RECIPIENTS = 500;

const selectedTemplateName = (templates: Template[], templateId: string) =>
	templates.find((template) => template.id === templateId)?.name ?? templateId;

export const BroadcastComposer = ({
	templates,
	tags,
	onCreated,
}: BroadcastComposerProps) => {
	const nameId = useId();
	const templateId = useId();
	const tagsId = useId();
	const maxRecipientsId = useId();
	const confirmId = useId();

	// Form state
	const [name, setName] = useState("");
	const [selectedTemplateId, setSelectedTemplateId] = useState<string>("");
	const [selectedTagLabels, setSelectedTagLabels] = useState<string[]>([]);
	const [maxRecipients, setMaxRecipients] = useState(DEFAULT_MAX_RECIPIENTS);
	const [headerImageUrl, setHeaderImageUrl] = useState<string | undefined>(
		undefined,
	);

	// BORD-90: Audience segmentation state
	const [segment, setSegment] = useState<SegmentDefinition>({
		filters: [],
		logic: "and",
	});

	// Safe launch state
	const [draftCampaign, setDraftCampaign] = useState<Campaign | null>(null);
	const [materialization, setMaterialization] =
		useState<MaterializationSummary | null>(null);
	const [preview, setPreview] = useState<CampaignPreview | null>(null);
	const [confirmationChecked, setConfirmationChecked] = useState(false);
	const [confirmationText, setConfirmationText] = useState("");
	const [busyStep, setBusyStep] = useState<
		"draft" | "materialize" | "preview" | "launch" | null
	>(null);
	const [error, setError] = useState<string | null>(null);

	// Resolve selected tag labels to tag IDs for the API
	const selectedTagIds = useMemo(() => {
		return selectedTagLabels
			.map((label) => {
				const tag = tags.find(
					(t) => t.label.toLowerCase() === label.toLowerCase(),
				);
				return tag?.id;
			})
			.filter((id): id is string => id !== undefined);
	}, [selectedTagLabels, tags]);

	// Determine the audience display name
	const audienceName = useMemo(() => {
		if (segment.filters.length > 0) return "Custom segment";
		if (selectedTagLabels.length > 0) return selectedTagLabels.join(", ");
		return "All contacts";
	}, [segment, selectedTagLabels]);

	const audienceDefinition = useMemo<CampaignAudienceDefinition>(() => {
		if (segment.filters.length > 0) {
			return {
				kind: "segment",
				segment,
				snapshotAt: new Date().toISOString(),
			};
		}
		if (selectedTagIds.length > 0 || selectedTagLabels.length > 0) {
			return {
				kind: "tags",
				tagIds: selectedTagIds,
				tagLabels: selectedTagLabels,
				snapshotAt: new Date().toISOString(),
			};
		}
		return { kind: "all", snapshotAt: new Date().toISOString() };
	}, [segment, selectedTagIds, selectedTagLabels]);

	// The segment definition used for audience preview
	// If segment has filters, use it; otherwise, generate one from tags
	const previewSegment = useMemo<SegmentDefinition>(() => {
		if (segment.filters.length > 0) return segment;
		if (selectedTagIds.length > 0) {
			return {
				filters: [{ field: "tags", operator: "in", value: selectedTagLabels }],
				logic: "and",
			};
		}
		return { filters: [], logic: "and" };
	}, [segment, selectedTagIds, selectedTagLabels]);

	const selectedTemplate = useMemo(
		() => templates.find((t) => t.id === selectedTemplateId),
		[templates, selectedTemplateId],
	);
	const requiresImageHeader = useMemo(
		() =>
			selectedTemplate ? templateRequiresImageHeader(selectedTemplate) : false,
		[selectedTemplate],
	);

	const canCreateDraft = useMemo(() => {
		if (draftCampaign) return false;
		if (!name.trim() || !selectedTemplateId) return false;
		if (requiresImageHeader && !headerImageUrl) return false;
		return maxRecipients > 0;
	}, [
		draftCampaign,
		name,
		selectedTemplateId,
		maxRecipients,
		requiresImageHeader,
		headerImageUrl,
	]);

	const canLaunch =
		Boolean(preview) &&
		preview?.queuedRecipientCount !== undefined &&
		preview.queuedRecipientCount > 0 &&
		preview.queuedRecipientCount <= maxRecipients &&
		preview.invalidCount === 0 &&
		confirmationChecked &&
		confirmationText === "LAUNCH";

	const resetForm = useCallback(() => {
		setName("");
		setSelectedTemplateId("");
		setSelectedTagLabels([]);
		setSegment({ filters: [], logic: "and" });
		setMaxRecipients(DEFAULT_MAX_RECIPIENTS);
		setHeaderImageUrl(undefined);
		setDraftCampaign(null);
		setMaterialization(null);
		setPreview(null);
		setConfirmationChecked(false);
		setConfirmationText("");
		setError(null);
	}, []);

	const createDraft = useCallback(async () => {
		if (!canCreateDraft) return;
		setBusyStep("draft");
		setError(null);

		try {
			const metadata: CampaignMetadataV1 = {
				audienceDefinition,
				templateBinding: {
					templateId: selectedTemplateId,
					templateName: selectedTemplate?.name,
					locale: selectedTemplate?.locale ?? "it",
					variables: [
						{
							component: "body",
							index: 0,
							source: "contact.first_name",
							fallback: "cliente",
						},
					],
					...(headerImageUrl
						? {
								runtimeComponents: [
									{
										type: "header",
										parameters: [
											{ type: "image", image: { link: headerImageUrl } },
										],
									},
								],
							}
						: {}),
				},
				responseRoutes: FUTURA_RESPONSE_ROUTES,
				launchSafety: {
					requireDryRun: true,
					maxRecipients,
					requireOptOutFooter: true,
				},
			};

			const response = await fetch("/api/campaigns", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					name: name.trim(),
					templateId: selectedTemplateId,
					audience: audienceName,
					scheduledAt: null,
					...metadata,
				}),
			});

			if (!response.ok) {
				const data = await response.json().catch(() => ({}));
				throw new Error(
					data.detail ?? data.error ?? "Failed to create campaign draft",
				);
			}

			const data = (await response.json()) as { campaign: Campaign };
			setDraftCampaign(data.campaign);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Unknown error");
		} finally {
			setBusyStep(null);
		}
	}, [
		audienceDefinition,
		audienceName,
		canCreateDraft,
		headerImageUrl,
		maxRecipients,
		name,
		selectedTemplate,
		selectedTemplateId,
	]);

	const materializeDraft = useCallback(async () => {
		if (!draftCampaign) return;
		setBusyStep("materialize");
		setError(null);
		try {
			const response = await fetch(
				`/api/campaigns/${draftCampaign.id}/materialize`,
				{ method: "POST" },
			);
			if (!response.ok) {
				const data = await response.json().catch(() => ({}));
				throw new Error(
					data.detail ?? data.error ?? "Failed to materialize recipients",
				);
			}
			const data = (await response.json()) as {
				materialization: MaterializationSummary;
			};
			setMaterialization(data.materialization);
			setPreview(null);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Unknown error");
		} finally {
			setBusyStep(null);
		}
	}, [draftCampaign]);

	const previewDraft = useCallback(async () => {
		if (!draftCampaign) return;
		setBusyStep("preview");
		setError(null);
		try {
			const response = await fetch(
				`/api/campaigns/${draftCampaign.id}/preview?sampleLimit=5`,
				{ method: "POST" },
			);
			if (!response.ok) {
				const data = await response.json().catch(() => ({}));
				throw new Error(
					data.detail ?? data.error ?? "Failed to preview campaign",
				);
			}
			const data = (await response.json()) as { preview: CampaignPreview };
			setPreview(data.preview);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Unknown error");
		} finally {
			setBusyStep(null);
		}
	}, [draftCampaign]);

	const launchDraft = useCallback(async () => {
		if (!draftCampaign || !preview || !canLaunch) return;
		setBusyStep("launch");
		setError(null);
		try {
			const response = await fetch(
				`/api/campaigns/${draftCampaign.id}/launch`,
				{
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						confirm: "LAUNCH",
						acknowledgedRecipientCount: preview.queuedRecipientCount,
					}),
				},
			);
			if (!response.ok) {
				const data = await response.json().catch(() => ({}));
				throw new Error(
					data.detail ?? data.error ?? "Failed to launch campaign",
				);
			}
			resetForm();
			onCreated?.();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Unknown error");
		} finally {
			setBusyStep(null);
		}
	}, [canLaunch, draftCampaign, onCreated, preview, resetForm]);

	// Tag label suggestions from workspace tags
	const tagSuggestions = useMemo(() => tags.map((t) => t.label), [tags]);

	return (
		<Card className="border-border/70">
			<CardHeader className="gap-4">
				<CardTitle>New campaign draft</CardTitle>
				<CardDescription>
					Create a Campaigns v1 draft, materialize a recipient snapshot, preview
					counts and sample renders, then explicitly confirm launch. Scheduling
					is disabled for this wave until scheduled launches are wired to the
					same safety gate.
				</CardDescription>
			</CardHeader>
			<CardContent>
				<div className="flex flex-col gap-6">
					<div className="grid gap-3 md:grid-cols-4">
						<FlowStep
							done={Boolean(draftCampaign)}
							icon={<FileTextIcon className="size-4" />}
							label="Draft"
						/>
						<FlowStep
							done={Boolean(materialization)}
							icon={<UsersIcon className="size-4" />}
							label="Materialize"
						/>
						<FlowStep
							done={Boolean(preview)}
							icon={<EyeIcon className="size-4" />}
							label="Preview"
						/>
						<FlowStep
							done={false}
							icon={<RocketIcon className="size-4" />}
							label="Confirm launch"
						/>
					</div>

					{/* Campaign name */}
					<div className="flex flex-col gap-2">
						<Label htmlFor={nameId}>Campaign name</Label>
						<Input
							disabled={Boolean(draftCampaign)}
							id={nameId}
							placeholder="e.g. Futura April reactivation"
							value={name}
							onChange={(e) => setName(e.target.value)}
						/>
					</div>

					{/* Template */}
					<div className="flex flex-col gap-2">
						<Label htmlFor={templateId}>Message template</Label>
						{templates.length === 0 ? (
							<p className="text-sm text-muted-foreground">
								No approved templates available. Create and approve a template
								first.
							</p>
						) : (
							<Select
								disabled={Boolean(draftCampaign)}
								value={selectedTemplateId}
								onValueChange={(next) => {
									setSelectedTemplateId(next);
									// Reset any previously picked header image when the
									// selected template changes — avoids carrying a stale
									// asset across templates with different header shapes.
									setHeaderImageUrl(undefined);
								}}
							>
								<SelectTrigger id={templateId}>
									<SelectValue placeholder="Select a template" />
								</SelectTrigger>
								<SelectContent>
									{templates.map((template) => (
										<SelectItem key={template.id} value={template.id}>
											{template.name} · {template.locale} · {template.status}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						)}
					</div>

					{requiresImageHeader ? (
						<div className="flex flex-col gap-2">
							<Label>Template header image</Label>
							<TemplateHeaderMediaAssetPicker
								disabled={Boolean(draftCampaign)}
								value={headerImageUrl}
								onChange={setHeaderImageUrl}
							/>
							<p className="text-xs text-muted-foreground">
								This template uses an image header. Pick a workspace image (JPEG
								or PNG) to send with every campaign message.
							</p>
						</div>
					) : null}

					{/* Audience tags */}
					<div className="flex flex-col gap-2">
						<Label htmlFor={tagsId}>Audience tags</Label>
						<TagInput
							className={
								draftCampaign ? "pointer-events-none opacity-50" : undefined
							}
							id={tagsId}
							value={selectedTagLabels}
							onChange={draftCampaign ? () => undefined : setSelectedTagLabels}
							suggestions={draftCampaign ? [] : tagSuggestions}
							placeholder="Add tag to filter audience…"
						/>
						<p className="text-xs text-muted-foreground">
							Leave empty to target all contacts. Add tags to filter to contacts
							with matching tags. The chosen tags/segment are persisted as v1
							metadata, not as a legacy segment-only payload.
						</p>
					</div>

					{/* BORD-90: Audience segment builder */}
					{draftCampaign ? null : (
						<SegmentBuilder segment={segment} onSegmentChange={setSegment} />
					)}

					{/* BORD-206: Audience preview with live count */}
					{draftCampaign ? null : (
						<AudiencePreview
							segmentName={audienceName}
							segmentDefinition={previewSegment}
						/>
					)}

					<div className="flex flex-col gap-2">
						<Label htmlFor={maxRecipientsId}>Maximum recipients</Label>
						<Input
							disabled={Boolean(draftCampaign)}
							id={maxRecipientsId}
							min={1}
							type="number"
							value={maxRecipients}
							onChange={(event) =>
								setMaxRecipients(Number(event.target.value) || 0)
							}
						/>
						<p className="text-xs text-muted-foreground">
							Launch is blocked if previewed queued recipients exceed this
							safety limit or resolve to zero.
						</p>
					</div>

					{draftCampaign ? (
						<div className="rounded-xl border border-border/70 p-4 text-sm">
							<div className="flex items-center justify-between gap-3">
								<div>
									<div className="font-medium">Draft saved</div>
									<div className="text-muted-foreground">
										{draftCampaign.name} · {draftCampaign.id}
									</div>
								</div>
								<Badge variant="outline">{draftCampaign.status}</Badge>
							</div>
							<div className="mt-3 grid gap-2 sm:grid-cols-2">
								<div>Audience: {draftCampaign.audience}</div>
								<div>
									Template:{" "}
									{selectedTemplateName(templates, selectedTemplateId)}
								</div>
							</div>
						</div>
					) : null}

					{materialization ? (
						<CountGrid
							counts={{
								Eligible: materialization.materializedCount,
								Suppressed: materialization.skippedOptOutCount,
								Invalid: materialization.invalidCount ?? 0,
								Duplicates: materialization.duplicateCount,
							}}
							title="Materialization snapshot"
						/>
					) : null}

					{preview ? (
						<div className="flex flex-col gap-4 rounded-xl border border-border/70 p-4">
							<CountGrid
								counts={{
									Eligible: preview.eligibleCount,
									Suppressed: preview.suppressedCount,
									Invalid: preview.invalidCount,
									Duplicates: preview.duplicateCount,
									Queued: preview.queuedRecipientCount,
								}}
								title="Server-side launch preview"
							/>
							{preview.queuedRecipientCount === 0 ? (
								<p className="text-sm text-destructive">
									Launch blocked: preview resolved zero queued recipients.
								</p>
							) : null}
							{preview.queuedRecipientCount > maxRecipients ? (
								<p className="text-sm text-destructive">
									Launch blocked: queued recipient count exceeds the configured
									maximum of {maxRecipients.toLocaleString()}.
								</p>
							) : null}
							{preview.invalidCount > 0 ? (
								<p className="text-sm text-destructive">
									Launch blocked: {preview.invalidCount.toLocaleString()}{" "}
									contact(s) are missing a valid E.164 WhatsApp phone number.
								</p>
							) : null}
							<p className="text-xs text-muted-foreground">
								Sample rows below are illustrative; the server validates every
								queued recipient before launch and rejects if the acknowledged
								queued count drifts.
							</p>
							<div className="flex flex-col gap-3">
								<div className="text-sm font-medium">Sample recipients</div>
								{preview.sampleRecipients.length === 0 ? (
									<p className="text-sm text-muted-foreground">
										No eligible sample recipients returned.
									</p>
								) : (
									preview.sampleRecipients.map((recipient) => (
										<div
											className="rounded-lg border border-border/60 p-3 text-sm"
											key={recipient.contactId}
										>
											<div className="font-medium">
												{recipient.name ?? "Unnamed contact"}
											</div>
											<div className="text-xs text-muted-foreground">
												{recipient.phoneE164 ?? "No phone"} ·{" "}
												{recipient.locale ?? "no locale"} ·{" "}
												{recipient.consentState ?? "unknown consent"}
											</div>
											{recipient.renderedBody ? (
												<div className="mt-2 rounded-md bg-muted/50 p-2 text-xs">
													{recipient.renderedBody}
												</div>
											) : (
												<div className="mt-2 text-xs text-muted-foreground">
													Template payload will send with{" "}
													{recipient.templateComponents.length} component
													set(s).
												</div>
											)}
										</div>
									))
								)}
							</div>
						</div>
					) : null}

					{preview ? (
						<div className="flex flex-col gap-3 rounded-xl border border-amber-500/30 bg-amber-500/5 p-4">
							<div className="flex items-start gap-2 text-sm">
								<ShieldCheckIcon className="mt-0.5 size-4 text-amber-600" />
								<span>
									Confirm only after reviewing counts, suppression/duplicate
									totals, template sample rendering, opt-out quick reply, and
									Futura button routes.
								</span>
							</div>
							<label
								className="flex items-center gap-2 text-sm"
								htmlFor={confirmId}
							>
								<Checkbox
									checked={confirmationChecked}
									id={confirmId}
									onCheckedChange={(checked) =>
										setConfirmationChecked(checked === true)
									}
								/>
								I reviewed the preview and approve this launch.
							</label>
							<Input
								placeholder="Type LAUNCH to confirm"
								value={confirmationText}
								onChange={(event) => setConfirmationText(event.target.value)}
							/>
						</div>
					) : null}

					{/* Error display */}
					{error && <p className="text-sm text-destructive">{error}</p>}

					{/* Actions */}
					<div className="grid gap-3 md:grid-cols-4">
						<Button
							disabled={!canCreateDraft || busyStep !== null}
							onClick={createDraft}
						>
							<FileTextIcon className="mr-2 size-4" />
							{busyStep === "draft" ? "Saving…" : "Save draft"}
						</Button>
						<Button
							disabled={!draftCampaign || busyStep !== null}
							onClick={materializeDraft}
							variant="outline"
						>
							<UsersIcon className="mr-2 size-4" />
							{busyStep === "materialize" ? "Materializing…" : "Materialize"}
						</Button>
						<Button
							disabled={!draftCampaign || !materialization || busyStep !== null}
							onClick={previewDraft}
							variant="outline"
						>
							<EyeIcon className="mr-2 size-4" />
							{busyStep === "preview" ? "Previewing…" : "Preview"}
						</Button>
						<Button
							disabled={!canLaunch || busyStep !== null}
							onClick={launchDraft}
						>
							<RocketIcon className="mr-2 size-4" />
							{busyStep === "launch" ? "Launching…" : "Launch"}
						</Button>
					</div>
					{draftCampaign ? (
						<Button onClick={resetForm} variant="ghost">
							Discard local draft state
						</Button>
					) : null}
				</div>
			</CardContent>
		</Card>
	);
};

function FlowStep({
	done,
	icon,
	label,
}: {
	done: boolean;
	icon: React.ReactNode;
	label: string;
}) {
	return (
		<div className="flex items-center gap-2 rounded-lg border border-border/70 px-3 py-2 text-sm">
			{done ? <CheckCircle2Icon className="size-4 text-emerald-500" /> : icon}
			<span className={done ? "font-medium" : "text-muted-foreground"}>
				{label}
			</span>
		</div>
	);
}

function CountGrid({
	counts,
	title,
}: {
	counts: Record<string, number>;
	title: string;
}) {
	return (
		<div className="flex flex-col gap-3 rounded-xl border border-border/70 p-4">
			<div className="text-sm font-medium">{title}</div>
			<div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
				{Object.entries(counts).map(([label, value]) => (
					<div className="rounded-lg bg-muted/40 p-3" key={label}>
						<div className="text-xs text-muted-foreground">{label}</div>
						<div className="text-lg font-semibold">
							{value.toLocaleString()}
						</div>
					</div>
				))}
			</div>
		</div>
	);
}
