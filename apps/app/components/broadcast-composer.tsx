"use client";

import { Button } from "@repo/design-system/components/ui/button";
import { Card } from "@repo/design-system/components/ui/card";
import { Checkbox } from "@repo/design-system/components/ui/checkbox";
import { Input } from "@repo/design-system/components/ui/input";
import { Label } from "@repo/design-system/components/ui/label";
import { cn } from "@repo/design-system/lib/utils";
import {
	type Campaign,
	campaignMetadataV1Schema,
	type Tag,
	type Template,
} from "@repo/domain";
import {
	ArrowLeftIcon,
	ArrowRightIcon,
	CheckIcon,
	RefreshCwIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import {
	type Audience,
	AudienceEditor,
	resolveAudience,
} from "./broadcast-composer-audience";
import { Choice } from "./broadcast-composer-field";
import {
	MessageFields,
	MessagePreview,
	StudioLink,
	TemplateSelector,
} from "./broadcast-composer-message";
import {
	inspectTemplate,
	type MessageInputs,
	prepareMessage,
	readCatalog,
	replyLabels,
	type Sender,
	sourceLabels,
} from "./broadcast-composer-model";

interface BroadcastComposerProps {
	/** Compatibility only. Templates without a sender binding are never selectable. */
	templates: Template[];
	tags: Tag[];
	onCreated?: () => void;
	onDraftCreated?: (campaign: Campaign) => void;
	onSavingChange?: (saving: boolean) => void;
}

const steps = ["Audience", "Template", "Details", "Review"];
const headings = [
	"Sender and audience",
	"Choose an approved template",
	"Personalize the message",
	"Review your draft",
];
const emptyInputs: MessageInputs = { bindings: {}, replies: {} };
const requestTimeoutMs = 30_000;
const catalogUnavailable =
	"Could not load senders and templates. Retry to check availability.";
const unconfirmed = {
	message:
		"We could not confirm the save. Check the campaign list before trying again.",
	uncertain: true,
};

function describeSender(sender: Sender, catalog: Sender[]) {
	const duplicate = catalog.some(
		(s) =>
			s.id !== sender.id &&
			s.label === sender.label &&
			s.wabaId === sender.wabaId,
	);
	const title = `${sender.label} · WABA ${sender.wabaId}`;
	return duplicate ? `${title} · Channel ${sender.id}` : title;
}

function rejection(status: number, code: unknown) {
	if (status === 401 || status === 403)
		return "You need access to campaign settings. Sign in again or ask a workspace admin.";
	if (
		code === "image_header_asset_not_found" ||
		code === "unsupported_image_header_mime"
	)
		return "Go back and choose a JPEG or PNG from this workspace’s image library.";
	return "Draft not saved. Check your choices or refresh the catalog and select the sender and template again.";
}

function draftReceipt(
	campaign: Campaign | undefined,
	name: string,
): campaign is Campaign {
	return Boolean(
		campaign &&
			typeof campaign.id === "string" &&
			campaign.id.trim() &&
			campaign.name === name &&
			campaign.status === "draft" &&
			typeof campaign.audience === "string" &&
			typeof campaign.messageTemplate === "string" &&
			!campaign.metadata?.materialization &&
			!campaign.sendStartAt &&
			(campaign.queuedCount ?? 0) === 0 &&
			campaign.sentCount === 0 &&
			campaign.failedCount === 0 &&
			campaign.deliveredCount === 0 &&
			campaign.readCount === 0,
	);
}

export function BroadcastComposer({
	tags,
	onCreated,
	onDraftCreated,
	onSavingChange,
}: BroadcastComposerProps) {
	const reasonId = useId();
	const heading = useRef<HTMLHeadingElement>(null);
	const [step, setStep] = useState(0);
	const [revision, setRevision] = useState(0);
	const [catalog, setCatalog] = useState<Sender[] | null>(null);
	const [catalogError, setCatalogError] = useState("");
	const [name, setName] = useState("");
	const [channelId, setChannelId] = useState("");
	const [source, setSource] = useState<Audience>({ kind: "tags", ids: [] });
	const [limit, setLimit] = useState("500");
	const [templateId, setTemplateId] = useState("");
	const [inputs, setInputs] = useState(emptyInputs);
	const [labelText, setLabelText] = useState("");
	const [checkedCriteria, setCheckedCriteria] = useState("");
	const [saving, setSaving] = useState(false);
	const [saved, setSaved] = useState(false);
	const [error, setError] = useState<{
		message: string;
		uncertain?: boolean;
	}>();
	const locked = saving || error?.uncertain === true;

	useEffect(() => {
		const controller = new AbortController();
		const timer = setTimeout(() => {
			controller.abort();
			setCatalogError(catalogUnavailable);
		}, requestTimeoutMs);
		async function load() {
			try {
				const response = await fetch("/api/campaigns/catalog", {
					cache: "no-store",
					signal: controller.signal,
				});
				if (response.status !== 200) {
					if (!controller.signal.aborted)
						setCatalogError(
							response.status === 401 || response.status === 403
								? rejection(response.status, null)
								: catalogUnavailable,
						);
					return;
				}
				const senders = readCatalog(await response.json());
				if (controller.signal.aborted) return;
				setCatalog(senders);
				setChannelId((previous) =>
					previous
						? senders.some((s) => s.id === previous)
							? previous
							: ""
						: senders.length === 1
							? senders[0].id
							: "",
				);
			} catch {
				if (!controller.signal.aborted) setCatalogError(catalogUnavailable);
			} finally {
				clearTimeout(timer);
			}
		}
		void load();
		return () => {
			clearTimeout(timer);
			controller.abort();
		};
	}, [revision]);

	const sender = catalog?.find((s) => s.id === channelId);
	const template = sender?.templates.find((t) => t.id === templateId);
	const layout = template && inspectTemplate(template);
	const audience = resolveAudience(source, tags);
	const labels = labelText
		.split(",")
		.map((label) => label.trim())
		.filter(Boolean);
	const validLabels =
		campaignMetadataV1Schema.shape.launchConversationLabels.safeParse(labels)
			.success &&
		new Set(labels.map((label) => label.toLowerCase())).size === labels.length;
	const message =
		template && layout && typeof layout !== "string"
			? prepareMessage(template, layout, inputs)
			: undefined;
	const maxRecipients = Number(limit);
	const reviewing = step === steps.length - 1;
	const selection =
		typeof audience === "string" ? "" : JSON.stringify(audience);
	const checked = Boolean(selection && checkedCriteria === selection);
	const noTemplates = sender && !sender.templates.length;

	function blockedReason() {
		if (catalogError) return catalogError;
		if (!catalog) return "Loading senders and templates…";
		if (!catalog.length)
			return "No WhatsApp senders available. Connect a sender in Settings, then refresh the catalog.";
		if (noTemplates)
			return "No approved templates available for this sender. Choose another sender or create a template.";
		if (!name.trim()) return "Enter a campaign name.";
		if (!sender) return "Select the WhatsApp sender for this campaign.";
		if (typeof audience === "string") return audience;
		if (!/^\d+$/.test(limit) || maxRecipients < 1 || maxRecipients > 100000)
			return "Set a whole-number limit from 1 to 100,000.";
		if (step === 0) return "";
		if (!template || !layout)
			return "Choose an approved template and language.";
		if (typeof layout === "string") return layout;
		if (step === 1) return "";
		if (typeof message === "string") return message;
		if (!validLabels)
			return "Use up to 10 distinct labels of 80 characters each.";
		if (reviewing && !checked)
			return "Check the audience criteria before saving.";
		return "";
	}
	const reason = blockedReason();

	function move(next: number) {
		setCheckedCriteria("");
		setError(undefined);
		setStep(next);
		heading.current?.focus();
	}
	function selectTemplate(id: string) {
		setTemplateId(id);
		setInputs(emptyInputs);
	}
	function refresh() {
		selectTemplate("");
		setCatalog(null);
		setCatalogError("");
		setRevision((v) => v + 1);
		move(0);
	}
	async function save() {
		if (
			!reviewing ||
			locked ||
			saved ||
			reason ||
			!sender ||
			!template ||
			!message ||
			typeof message === "string" ||
			typeof audience === "string"
		)
			return;
		setSaving(true);
		onSavingChange?.(true);
		setError(undefined);
		let receipt: Campaign;
		try {
			const response = await fetch("/api/campaigns", {
				method: "POST",
				signal: AbortSignal.timeout(requestTimeoutMs),
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					name: name.trim(),
					channelId: sender.id,
					selectionToken: template.selectionToken,
					templateId: template.id,
					audience: audience.title,
					audienceDefinition: audience.definition,
					...message,
					...(labels.length ? { launchConversationLabels: labels } : {}),
					launchSafety: {
						maxRecipients,
						requireDryRun: true,
						requireOptOutFooter: true,
					},
				}),
			});
			const result = await response.json().catch(() => null);
			if (!response.ok) {
				setError(
					response.status >= 500
						? unconfirmed
						: { message: rejection(response.status, result?.error) },
				);
				return;
			}
			if (!draftReceipt(result?.campaign, name.trim())) {
				setError(unconfirmed);
				return;
			}
			receipt = result.campaign;
			setSaved(true);
		} catch {
			setError(unconfirmed);
			return;
		} finally {
			setSaving(false);
			onSavingChange?.(false);
		}
		if (onDraftCreated) onDraftCreated(receipt);
		else onCreated?.();
	}

	if (saved)
		return (
			<Card className="p-4 text-sm" role="status">
				Draft saved. No recipients staged or messages sent.
			</Card>
		);
	return (
		<Card className="@container min-w-0 gap-4 border-border/70 p-4">
			<ol className="grid grid-cols-4 gap-1" aria-label="Draft progress">
				{steps.map((label, i) => (
					<li key={label} aria-current={i === step ? "step" : undefined}>
						<button
							className={cn(
								"flex w-full flex-col items-center justify-center gap-1 rounded-md py-2 text-xs @lg:flex-row @lg:gap-2 @lg:text-sm",
								i === step
									? "bg-primary/10 font-medium text-foreground"
									: "text-muted-foreground enabled:hover:bg-muted",
							)}
							type="button"
							disabled={locked || i >= step}
							onClick={() => move(i)}
						>
							<span
								className="grid size-5 place-items-center rounded-full border border-current text-xs"
								aria-hidden="true"
							>
								{i < step ? <CheckIcon className="size-3" /> : i + 1}
							</span>
							{label}
						</button>
					</li>
				))}
			</ol>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h3
					ref={heading}
					className="font-semibold text-base outline-none"
					tabIndex={-1}
				>
					{headings[step]}
				</h3>
				{(step < 2 || error) && (catalog || catalogError) && (
					<Button
						type="button"
						variant="ghost"
						size="sm"
						disabled={locked}
						onClick={refresh}
					>
						<RefreshCwIcon />
						{catalogError ? "Retry" : "Refresh catalog"}
					</Button>
				)}
			</div>
			{step === 0 ? (
				<div className="grid min-w-0 gap-4 @2xl:grid-cols-2">
					<div className="grid min-w-0 content-start gap-3">
						<Label className="grid min-w-0 gap-1.5 font-medium text-sm">
							Campaign name
							<Input
								value={name}
								onChange={(e) => setName(e.target.value)}
								maxLength={200}
								placeholder="Internal name for this draft"
							/>
						</Label>
						<Choice
							label="WhatsApp sender"
							value={channelId}
							disabled={!catalog?.length}
							onChange={(e) => {
								setChannelId(e.target.value);
								selectTemplate("");
							}}
						>
							<option value="">Choose a sender</option>
							{catalog?.map((s) => (
								<option key={s.id} value={s.id}>
									{describeSender(s, catalog)}
								</option>
							))}
						</Choice>
						{sender && (
							<p
								className="min-w-0 text-muted-foreground text-xs [overflow-wrap:anywhere]"
								aria-live="polite"
							>
								{sender.label} · <span>WABA {sender.wabaId}</span>
							</p>
						)}
						{noTemplates && <StudioLink />}
						<Label className="grid min-w-0 gap-1.5 font-medium text-sm">
							Maximum recipients
							<Input
								type="number"
								min="1"
								max="100000"
								step="1"
								value={limit}
								onChange={(e) => setLimit(e.target.value)}
							/>
						</Label>
						<p className="text-muted-foreground text-xs">
							A safety limit, not a sample size. An audience above it blocks
							launch.
						</p>
					</div>
					<div className="grid min-w-0 content-start gap-3">
						<AudienceEditor source={source} tags={tags} onChange={setSource} />
						<div className="grid gap-1 rounded-lg bg-muted/50 p-3 text-xs leading-relaxed">
							<p className="font-medium [overflow-wrap:anywhere]">
								{typeof audience === "string"
									? "No complete criteria yet"
									: audience.criteria}
							</p>
							<p className="text-muted-foreground">
								Switching sources clears these criteria. Tags and filters aren’t
								proof of consent. Review eligible recipients after saving.
							</p>
						</div>
					</div>
				</div>
			) : (
				<div className="grid min-w-0 items-start gap-4 @2xl:grid-cols-[minmax(0,1fr)_minmax(15rem,20rem)]">
					{step === 1 && sender && (
						<TemplateSelector
							sender={sender}
							selected={template}
							onSelect={selectTemplate}
						/>
					)}
					{step === 2 && layout && typeof layout !== "string" && (
						<div className="grid min-w-0 gap-4">
							<MessageFields
								layout={layout}
								inputs={inputs}
								onChange={setInputs}
							/>
							<div className="grid gap-1.5 border-t pt-3">
								<Label className="grid gap-1.5 font-medium text-sm">
									Conversation labels (optional)
									<Input
										value={labelText}
										onChange={(e) => setLabelText(e.target.value)}
										placeholder="Separate labels with commas"
										aria-invalid={!validLabels}
									/>
								</Label>
								<p className="text-muted-foreground text-xs">
									Applied to inbox conversations on dispatch, not to contacts.
									Up to 10 labels, 80 characters each.
								</p>
							</div>
						</div>
					)}
					{reviewing && sender && template && (
						<div className="grid min-w-0 gap-3 text-sm [overflow-wrap:anywhere]">
							<dl className="grid gap-2 [&_dt]:text-muted-foreground [&_dt]:text-xs">
								<div>
									<dt>Campaign</dt>
									<dd className="font-medium">{name.trim()}</dd>
								</div>
								<div>
									<dt>Sender</dt>
									<dd>{describeSender(sender, catalog ?? [])}</dd>
								</div>
								<div>
									<dt>Audience · limit {maxRecipients}</dt>
									<dd>
										{typeof audience === "string"
											? audience
											: audience.criteria}
									</dd>
								</div>
								<div>
									<dt>Template</dt>
									<dd>
										{template.name} · {template.locale} · {template.category}
									</dd>
									<dd className="text-muted-foreground text-xs">
										ID: {template.id}
									</dd>
								</div>
								{message &&
									typeof message !== "string" &&
									message.templateBinding?.variables.map((v) => (
										<div key={v.index}>
											<dt>{`{{${v.index + 1}}} · ${sourceLabels[v.source]}`}</dt>
											<dd>
												{v.source === "literal"
													? v.value
													: v.fallback
														? `Fallback: ${v.fallback}`
														: "No fallback"}
											</dd>
										</div>
									))}
								{layout &&
									typeof layout !== "string" &&
									layout.buttons
										.filter((b) => b.type === "QUICK_REPLY")
										.map((b) => (
											<div key={b.index}>
												<dt>Reply to {b.text}</dt>
												<dd>{replyLabels[inputs.replies[b.index]]}</dd>
											</div>
										))}
								{labels.length > 0 && (
									<div>
										<dt>Conversation labels on dispatch</dt>
										<dd>{labels.join(", ")}</dd>
									</div>
								)}
							</dl>
							{!Object.values(inputs.replies).includes("marketing_opt_out") && (
								<p className="rounded-lg border p-3 text-sm">
									Draft only: this template has no supported opt-out button. To
									launch, choose an approved template with a STOP quick reply
									and route it to Record marketing opt-out.
								</p>
							)}
							<Label className="flex items-center gap-2 border-t pt-3 font-medium">
								<Checkbox
									checked={checked}
									disabled={locked || !selection}
									onCheckedChange={(yes) =>
										setCheckedCriteria(yes === true ? selection : "")
									}
								/>
								I checked the audience criteria
							</Label>
							<p className="text-muted-foreground text-xs">
								Saving only creates a draft. It doesn’t stage recipients,
								schedule or send messages.
							</p>
						</div>
					)}
					{template && layout && typeof layout !== "string" ? (
						<MessagePreview
							layout={layout}
							inputs={inputs}
							template={template}
						/>
					) : (
						<div className="hidden min-h-48 place-items-center rounded-lg border border-dashed p-4 text-center text-muted-foreground text-sm @2xl:grid">
							Select a supported template to preview the message.
						</div>
					)}
				</div>
			)}
			<div className="flex flex-wrap items-center justify-end gap-2 border-t pt-3">
				<p
					className={cn(
						"w-full text-xs @lg:min-w-0 @lg:flex-1",
						error || catalogError || typeof layout === "string"
							? "text-destructive"
							: "text-muted-foreground",
					)}
					id={reasonId}
					aria-live="polite"
					role={
						error || catalogError || typeof layout === "string"
							? "alert"
							: undefined
					}
				>
					{error?.message || reason}
				</p>
				{error?.uncertain && (
					<Button type="button" variant="outline" onClick={() => move(step)}>
						I checked the list · allow retry
					</Button>
				)}
				{step > 0 && (
					<Button
						variant="outline"
						disabled={locked}
						type="button"
						onClick={() => move(step - 1)}
					>
						<ArrowLeftIcon /> Back
					</Button>
				)}
				{reviewing ? (
					<Button
						aria-describedby={reasonId}
						disabled={!!reason || locked}
						type="button"
						onClick={save}
					>
						{saving ? "Saving…" : "Save draft"}
					</Button>
				) : (
					<Button
						aria-describedby={reasonId}
						disabled={!!reason}
						type="button"
						onClick={() => move(step + 1)}
					>
						Continue <ArrowRightIcon />
					</Button>
				)}
			</div>
		</Card>
	);
}
