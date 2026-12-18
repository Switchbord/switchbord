"use client";

import { EmptyState } from "@repo/design-system/components/empty-state";
import {
	Alert,
	AlertDescription,
	AlertTitle,
} from "@repo/design-system/components/ui/alert";
import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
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
import { Separator } from "@repo/design-system/components/ui/separator";
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
} from "@repo/design-system/components/ui/sheet";
import {
	Tabs,
	TabsContent,
	TabsList,
	TabsTrigger,
} from "@repo/design-system/components/ui/tabs";
import type {
	Campaign,
	CampaignButtonReplyAutomation,
	CampaignResponderAutomation,
	Tag,
	Template,
	WorkspaceMemberRole,
} from "@repo/domain";
import {
	AlertTriangleIcon,
	ChevronLeftIcon,
	ChevronRightIcon,
	FolderKanbanIcon,
	PlusIcon,
	RefreshCwIcon,
	XIcon,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { FilterTabs } from "@/components/ui/filter-tabs";
import { PageHeader } from "@/components/ui/page-header";
import { usePublishMargaretContext } from "@/hooks/use-publish-margaret-context";
import { formatDateTime } from "@/lib/format-date";
import { hasWorkspaceFeatureAccess } from "@/lib/workspace-role-access";
import { BroadcastComposer } from "./broadcast-composer";
import {
	CampaignDeliveryAnalytics,
	campaignReadRate,
	formatPercent,
} from "./campaign-delivery-analytics";
import { CampaignReview } from "./campaign-review";

const PAGE_SIZE = 20;

const campaignStatusVariant = (status: Campaign["status"]) => {
	switch (status) {
		case "running":
			return "secondary";
		case "paused":
			return "destructive";
		case "completed":
			return "outline";
		default:
			return "outline";
	}
};

const campaignFilters = [
	{ label: "All", value: "all" },
	{ label: "Draft", value: "draft" },
	{ label: "Scheduled", value: "scheduled" },
	{ label: "Running", value: "running" },
	{ label: "Paused", value: "paused" },
	{ label: "Completed", value: "completed" },
] as const;

type CampaignFilter = (typeof campaignFilters)[number]["value"];

export const isPartiallySentDraftCampaign = (campaign: Campaign): boolean =>
	campaign.status === "draft" &&
	[
		campaign.sentCount,
		campaign.deliveredCount,
		campaign.readCount,
		campaign.failedCount,
	].some((count) => count > 0);

type CampaignAudienceSummary = {
	kindLabel: string;
	label: string;
	tagLabels: string[];
	tagIds: string[];
	materializationStats: string[];
	segmentLogic?: string;
	segmentFilterCount?: number;
	segmentFields: string[];
	segmentFilters: string[];
};

type TemplateVariableSummary = {
	label: string;
	source: string;
	fallback?: string;
	value?: string;
};

type CampaignTemplateBindingSummary = {
	templateName: string;
	locale?: string;
	variables: TemplateVariableSummary[];
	hasRuntimeHeaderImage: boolean;
	responseRouteCount: number;
	responseActionCount: number;
	responseRouteLabels: string[];
};

const formatSegmentFilterValue = (value: string | string[]) =>
	Array.isArray(value) ? value.join(", ") : value;

const hasRuntimeHeaderImage = (
	runtimeComponents: Record<string, unknown>[] | undefined,
): boolean =>
	Array.isArray(runtimeComponents) &&
	runtimeComponents.some((component) => {
		const type = String(component.type ?? "").toLowerCase();
		const parameters = component.parameters;
		return (
			type === "header" &&
			Array.isArray(parameters) &&
			parameters.some(
				(parameter) =>
					typeof parameter === "object" &&
					parameter !== null &&
					("image" in parameter ||
						String(
							(parameter as Record<string, unknown>).type ?? "",
						).toLowerCase() === "image"),
			)
		);
	});

export const summarizeCampaignAudience = (
	campaign: Campaign,
): CampaignAudienceSummary => {
	const definition = campaign.metadata?.audienceDefinition;
	const materialization = campaign.metadata?.materialization;
	const materializationStats = materialization
		? [
				`${materialization.materializedCount} materialized`,
				`${materialization.skippedOptOutCount} opt-out skipped`,
				`${materialization.duplicatePhoneCount ?? materialization.duplicateCount} duplicates skipped`,
				...(typeof materialization.invalidCount === "number"
					? [`${materialization.invalidCount} invalid skipped`]
					: []),
			]
		: [];

	if (definition?.kind === "tags") {
		return {
			kindLabel: "Tag audience",
			label: campaign.audience,
			tagLabels: definition.tagLabels ?? [],
			tagIds: definition.tagIds ?? [],
			materializationStats,
			segmentFields: [],
			segmentFilters: [],
		};
	}

	if (definition?.kind === "segment") {
		const filters = definition.segment?.filters ?? [];
		return {
			kindLabel: "Segment audience",
			label: campaign.audience,
			tagLabels: [],
			tagIds: [],
			materializationStats,
			segmentLogic: definition.segment?.logic?.toUpperCase(),
			segmentFilterCount: filters.length,
			segmentFields: Array.from(new Set(filters.map((filter) => filter.field))),
			segmentFilters: filters.map(
				(filter) =>
					`${filter.field} ${filter.operator} ${formatSegmentFilterValue(filter.value)}`,
			),
		};
	}

	return {
		kindLabel:
			definition?.kind === "all" ? "All contacts audience" : "Audience",
		label: campaign.audience,
		tagLabels: [],
		tagIds: [],
		materializationStats,
		segmentFields: [],
		segmentFilters: [],
	};
};

export const summarizeCampaignTemplateBinding = (
	campaign: Campaign,
): CampaignTemplateBindingSummary => {
	const binding = campaign.metadata?.templateBinding;
	const responseRoutes = Object.values(
		campaign.metadata?.responseRoutes ?? {},
	).filter((route): route is NonNullable<typeof route> => Boolean(route));

	return {
		templateName: binding?.templateName ?? campaign.messageTemplate,
		locale: binding?.locale,
		variables:
			binding?.variables?.map((variable) => ({
				label: `${variable.component === "body" ? "Body" : variable.component} variable ${variable.index + 1}`,
				source: variable.source,
				fallback: variable.fallback,
				value: variable.value,
			})) ?? [],
		hasRuntimeHeaderImage: hasRuntimeHeaderImage(binding?.runtimeComponents),
		responseRouteCount: responseRoutes.length,
		responseActionCount: responseRoutes.reduce(
			(total, route) => total + route.actions.length,
			0,
		),
		responseRouteLabels: responseRoutes.map((route) => route.label),
	};
};

const PARTIAL_SEND_DRAFT_WARNING_TITLE = "Partial send detected";
const PARTIAL_SEND_DRAFT_WARNING_DESCRIPTION =
	"This draft already has sent outcomes and needs reconciliation before it can be launched again.";

export const CampaignsWorkspace = ({
	initialCampaigns,
	templates = [],
	tags,
	currentRole,
}: {
	initialCampaigns: Campaign[];
	templates?: Template[];
	tags: Tag[];
	currentRole: WorkspaceMemberRole;
}) => {
	const router = useRouter();
	const [refreshing, startTransition] = useTransition();
	const refresh = () => startTransition(() => router.refresh());
	const [query, setQuery] = useState("");
	const [statusFilter, setStatusFilter] = useState<CampaignFilter>("all");
	const [page, setPage] = useState(1);
	const [showComposer, setShowComposer] = useState(false);
	const [savingDraft, setSavingDraft] = useState(false);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [open, setOpen] = useState(false);
	const [writing, setWriting] = useState(false);
	const [reviewVersion, setReviewVersion] = useState(0);
	const search = useRef<HTMLInputElement>(null);
	const opener = useRef<HTMLButtonElement | null>(null);
	const title = useRef<HTMLHeadingElement>(null);
	const canLaunch = hasWorkspaceFeatureAccess(currentRole, "campaignLaunch");

	// Show create/launch receipts immediately without losing list position. The
	// next server snapshot replaces them, including all actual queue counters.
	const [latest, setLatest] = useState<{
		source: Campaign[];
		campaign: Campaign;
	} | null>(null);
	const campaigns = useMemo(() => {
		if (latest?.source !== initialCampaigns) return initialCampaigns;
		const { campaign } = latest;
		if (!initialCampaigns.some((row) => row.id === campaign.id))
			return [campaign, ...initialCampaigns];
		return initialCampaigns.map((row) =>
			row.id === campaign.id ? campaign : row,
		);
	}, [initialCampaigns, latest]);

	// The server supplies the complete workspace list, not a first-page slice.
	const filteredCampaigns = useMemo(() => {
		const term = query.trim().toLowerCase();
		return campaigns.filter((campaign) => {
			if (statusFilter !== "all" && statusFilter !== campaign.status)
				return false;
			return (
				!term ||
				[
					campaign.name,
					campaign.id,
					campaign.audience,
					campaign.messageTemplate,
					campaign.status,
				]
					.join(" ")
					.toLowerCase()
					.includes(term)
			);
		});
	}, [query, campaigns, statusFilter]);
	const pageCount = Math.max(
		1,
		Math.ceil(filteredCampaigns.length / PAGE_SIZE),
	);
	const currentPage = Math.min(page, pageCount);
	const offset = (currentPage - 1) * PAGE_SIZE;
	const rows = filteredCampaigns.slice(offset, offset + PAGE_SIZE);
	// Never silently switch the inspector to the first match after a refresh
	// or a status change (notably a launch from the Draft filter).
	const selected = campaigns.find((row) => row.id === selectedId);
	const inspect = (campaign: Campaign, trigger: HTMLButtonElement | null) => {
		opener.current = trigger;
		setReviewVersion((version) => version + 1);
		setSelectedId(campaign.id);
		setOpen(true);
	};
	usePublishMargaretContext({
		kind: "campaign-composer",
		campaignId: selected?.id,
		draft: selected
			? { name: selected.name, templateName: selected.messageTemplate }
			: {},
	});

	const handleDraftCreated = (campaign: Campaign) => {
		setShowComposer(false);
		setLatest({ source: initialCampaigns, campaign });
		inspect(campaign, null);
		refresh();
	};
	const metrics = [
		[
			"Running status",
			campaigns.filter((row) => row.status === "running").length,
		],
		[
			"Scheduled status",
			campaigns.filter((row) => row.status === "scheduled").length,
		],
		[
			"Accepted or sent",
			campaigns.reduce((sum, row) => sum + row.sentCount, 0),
		],
		["Failed", campaigns.reduce((sum, row) => sum + row.failedCount, 0)],
	] as const;

	const saveSettings = async (patch: CampaignPatch) => {
		if (!selected || writing || refreshing) return false;
		setWriting(true);
		try {
			const response = await fetch(
				`/api/campaigns/${encodeURIComponent(selected.id)}`,
				{
					method: "PATCH",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(patch),
					signal: AbortSignal.timeout(60_000),
				},
			);
			// PATCH returns an unhydrated row with default zero counters. Never
			// let those replace outcomes or clear a partial-send warning.
			return (
				response.status === 200 &&
				(await response.json()).campaign?.id === selected.id
			);
		} catch {
			return false;
		} finally {
			setWriting(false);
			refresh();
		}
	};

	return (
		<section className="flex min-w-0 flex-col gap-4">
			<PageHeader
				title="Campaign runs"
				className="mb-0 flex-wrap [&>div]:flex-wrap"
				actions={
					<>
						<Button asChild variant="outline" size="sm">
							<Link href="/campaigns/compare" prefetch={false}>
								Compare
							</Link>
						</Button>
						<Button asChild variant="outline" size="sm">
							<Link href="/campaigns/performance" prefetch={false}>
								Performance
							</Link>
						</Button>
						<Button
							size="sm"
							disabled={savingDraft}
							aria-expanded={showComposer}
							onClick={() => setShowComposer(!showComposer)}
						>
							{showComposer ? <XIcon /> : <PlusIcon />}
							{showComposer ? "Hide composer" : "New campaign draft"}
						</Button>
					</>
				}
			/>
			{showComposer && (
				<BroadcastComposer
					templates={templates}
					tags={tags}
					onDraftCreated={handleDraftCreated}
					onSavingChange={setSavingDraft}
				/>
			)}
			<dl
				aria-label="Workspace snapshot"
				className="grid grid-cols-2 gap-3 lg:grid-cols-4"
			>
				{metrics.map(([label, value]) => (
					<div
						key={label}
						className="rounded-xl border border-border/70 bg-card px-4 py-3"
					>
						<dt className="text-xs text-muted-foreground">{label}</dt>
						<dd className="mt-1 text-xl font-semibold tabular-nums">{value}</dd>
					</div>
				))}
			</dl>
			<div className="flex flex-wrap items-center justify-between gap-3">
				<div className="flex min-w-0 flex-1 basis-64 items-center gap-2">
					<Input
						ref={search}
						type="search"
						aria-label="Search campaigns, audiences, or templates"
						placeholder="Search campaigns"
						value={query}
						onChange={(event) => {
							setQuery(event.target.value);
							setPage(1);
						}}
					/>
					<Button
						variant="outline"
						size="icon"
						aria-label="Refresh campaigns"
						title="Refresh campaigns"
						disabled={refreshing}
						onClick={refresh}
					>
						<RefreshCwIcon
							className={refreshing ? "animate-spin" : undefined}
						/>
					</Button>
				</div>
				<FilterTabs
					ariaLabel="Status filter"
					options={campaignFilters}
					value={statusFilter}
					className="flex-wrap rounded-xl sm:rounded-full"
					onChange={(next) => {
						setStatusFilter(next);
						setPage(1);
					}}
				/>
			</div>
			{rows.length === 0 ? (
				<EmptyState
					className="rounded-xl border px-4 text-center"
					icon={FolderKanbanIcon}
					title={
						campaigns.length
							? "No campaigns match this view"
							: "No campaigns yet"
					}
					description={
						campaigns.length
							? "Try a different search or status filter."
							: "Save a draft to start reviewing an audience."
					}
				/>
			) : (
				<>
					<nav
						aria-label="Campaign pages"
						className="flex flex-wrap items-center justify-between gap-2 text-sm"
					>
						<span
							aria-live="polite"
							className="tabular-nums text-muted-foreground"
						>
							{offset + 1}–{offset + rows.length} of {filteredCampaigns.length}
						</span>
						<div className="flex items-center gap-1">
							<Button
								variant="outline"
								size="icon"
								aria-label="Previous page"
								disabled={currentPage === 1}
								onClick={() => setPage(currentPage - 1)}
							>
								<ChevronLeftIcon />
							</Button>
							<select
								className="h-9 rounded-md border bg-background px-2 text-sm"
								aria-label="Campaign page"
								value={currentPage}
								onChange={(event) => setPage(Number(event.target.value))}
							>
								{Array.from({ length: pageCount }, (_, i) => i + 1).map(
									(number) => (
										<option key={number} value={number}>
											Page {number} of {pageCount}
										</option>
									),
								)}
							</select>
							<Button
								variant="outline"
								size="icon"
								aria-label="Next page"
								disabled={currentPage === pageCount}
								onClick={() => setPage(currentPage + 1)}
							>
								<ChevronRightIcon />
							</Button>
						</div>
					</nav>
					<ul
						aria-label="Campaigns"
						className="divide-y rounded-xl border border-border/70 bg-card"
					>
						{rows.map((campaign) => {
							const partial = isPartiallySentDraftCampaign(campaign);
							return (
								<li key={campaign.id}>
									<button
										type="button"
										aria-haspopup="dialog"
										aria-current={campaign.id === selectedId || undefined}
										onClick={(event) => inspect(campaign, event.currentTarget)}
										className="grid w-full min-w-0 gap-2 rounded-lg px-4 py-3 text-left text-sm hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring aria-current:bg-muted lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_19rem] lg:items-center lg:gap-4"
									>
										<span className="min-w-0 space-y-1">
											<span className="flex flex-wrap items-center gap-2">
												<span className="truncate font-medium">
													{campaign.name}
												</span>
												<Badge
													variant={
														partial
															? "destructive"
															: campaignStatusVariant(campaign.status)
													}
												>
													{partial
														? PARTIAL_SEND_DRAFT_WARNING_TITLE
														: campaign.status}
												</Badge>
											</span>
											{campaign.sendStartAt && (
												<span className="block text-xs text-muted-foreground">
													Scheduled start:{" "}
													{formatDateTime(campaign.sendStartAt)}
												</span>
											)}
										</span>
										<span className="min-w-0 text-muted-foreground">
											<span className="block truncate">
												{campaign.audience}
											</span>
											<span className="block truncate text-xs">
												{campaign.messageTemplate}
											</span>
										</span>
										<span className="flex flex-wrap items-center justify-between gap-2 text-xs lg:justify-end lg:gap-6">
											<span className="tabular-nums text-muted-foreground">
												{partial
													? "Needs reconciliation before launch."
													: campaign.status === "draft"
														? `${campaign.queuedCount ?? "—"} queued`
														: `${campaign.sentCount} accepted or sent · ${campaign.deliveredCount} delivered`}
											</span>
											<span className="inline-flex items-center gap-1 font-medium">
												{campaign.status === "draft" ? "Review" : "Monitor"}
												<ChevronRightIcon className="size-4" />
											</span>
										</span>
									</button>
								</li>
							);
						})}
					</ul>
				</>
			)}
			<Sheet
				open={open && Boolean(selected)}
				onOpenChange={(next) => {
					if (!writing) setOpen(next);
				}}
			>
				{selected && (
					<SheetContent
						className="h-dvh w-full gap-0 sm:max-w-2xl [overflow-wrap:anywhere]"
						onOpenAutoFocus={(event) => {
							event.preventDefault();
							title.current?.focus();
						}}
						onCloseAutoFocus={(event) => {
							event.preventDefault();
							(opener.current?.isConnected
								? opener.current
								: search.current
							)?.focus();
						}}
					>
						<SheetHeader className="pr-12 pb-2">
							<SheetTitle
								className="line-clamp-2 text-lg outline-none"
								tabIndex={-1}
								ref={title}
							>
								{selected.name}
							</SheetTitle>
							<SheetDescription>
								{selected.status} · {selected.queuedCount ?? "—"} queued
								{selected.sendStartAt
									? ` · Scheduled start: ${formatDateTime(selected.sendStartAt)}`
									: ""}
							</SheetDescription>
						</SheetHeader>
						<Tabs
							defaultValue="overview"
							key={selected.id}
							className="min-h-0 flex-1"
						>
							<div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 pb-3">
								<TabsList aria-label="Campaign details">
									<TabsTrigger value="overview" disabled={writing}>
										{selected.status === "draft" ? "Review" : "Monitor"}
									</TabsTrigger>
									<TabsTrigger value="settings" disabled={writing}>
										Settings
									</TabsTrigger>
								</TabsList>
								<Button
									variant="outline"
									size="sm"
									disabled={refreshing || writing}
									aria-label="Refresh campaign"
									onClick={() => {
										setReviewVersion((version) => version + 1);
										refresh();
									}}
								>
									<RefreshCwIcon
										className={refreshing ? "animate-spin" : undefined}
									/>
									Refresh
								</Button>
							</div>
							<TabsContent
								value="overview"
								className="min-h-0 space-y-4 overflow-y-auto overscroll-contain px-4 pt-2 pb-8"
							>
								{isPartiallySentDraftCampaign(selected) && (
									<Alert variant="destructive">
										<AlertTriangleIcon />
										<AlertTitle>{PARTIAL_SEND_DRAFT_WARNING_TITLE}</AlertTitle>
										<AlertDescription>
											{PARTIAL_SEND_DRAFT_WARNING_DESCRIPTION}
										</AlertDescription>
									</Alert>
								)}
								<CampaignPreviewDrilldowns campaign={selected} />
								{selected.status === "draft" &&
								!isPartiallySentDraftCampaign(selected) ? (
									<CampaignReview
										key={`${currentRole}:${reviewVersion}`}
										campaign={selected}
										canLaunch={canLaunch}
										refreshing={refreshing}
										onWriting={setWriting}
										onRefresh={refresh}
										onLaunched={(campaign) =>
											setLatest({ source: initialCampaigns, campaign })
										}
									/>
								) : (
									<>
										<p className="text-sm text-muted-foreground">
											Campaign status is not proof of delivery. Accepted or sent
											includes provider acceptance. Delivered includes reads.
										</p>
										{(selected.status === "running" ||
											selected.status === "completed") && (
											<LowReadRateBanner campaign={selected} />
										)}
										<CampaignDeliveryAnalytics campaign={selected} />
									</>
								)}
							</TabsContent>
							<TabsContent
								value="settings"
								className="min-h-0 overflow-y-auto overscroll-contain px-4 pt-2 pb-8"
							>
								<fieldset
									disabled={refreshing || writing}
									className="min-w-0 space-y-6"
								>
									<CampaignAutoArchiveSettings
										campaign={selected}
										onSave={saveSettings}
									/>
									<Separator />
									<CampaignButtonReplyAutomationSettings
										campaign={selected}
										onSave={saveSettings}
									/>
									<Separator />
									<CampaignResponderAutomationSettings
										campaign={selected}
										onSave={saveSettings}
									/>
								</fieldset>
							</TabsContent>
						</Tabs>
					</SheetContent>
				)}
			</Sheet>
		</section>
	);
};

// ── Campaign Preview Drilldowns ──────────────────────────────────────────────

function CampaignPreviewDrilldowns({ campaign }: { campaign: Campaign }) {
	const [expandedPanel, setExpandedPanel] = useState<
		"audience" | "template" | null
	>(null);
	const audience = summarizeCampaignAudience(campaign);
	const template = summarizeCampaignTemplateBinding(campaign);

	return (
		<div className="grid gap-3 sm:grid-cols-2">
			<div className="min-w-0 rounded-xl border border-border/70 p-4">
				<button
					type="button"
					aria-expanded={expandedPanel === "audience"}
					className="flex w-full flex-col items-start gap-2 text-left"
					onClick={() =>
						setExpandedPanel((current) =>
							current === "audience" ? null : "audience",
						)
					}
				>
					<span>
						<span className="block text-xs uppercase tracking-[0.28em] text-muted-foreground">
							Audience
						</span>
						<span className="mt-2 block text-base font-semibold">
							{audience.label}
						</span>
					</span>
					<span className="text-xs font-medium text-primary">
						{expandedPanel === "audience" ? "Hide" : "Audience drilldown"}
					</span>
				</button>
				{expandedPanel === "audience" ? (
					<div className="mt-4 flex flex-col gap-3 text-sm">
						<Badge variant="outline" className="w-fit">
							{audience.kindLabel}
						</Badge>
						{audience.tagLabels.length > 0 ? (
							<div className="flex flex-wrap gap-2">
								{audience.tagLabels.map((label) => (
									<Badge key={label} variant="secondary">
										{label}
									</Badge>
								))}
							</div>
						) : null}
						{audience.tagIds.length > 0 ? (
							<div className="flex flex-col gap-1 text-xs text-muted-foreground">
								<div className="font-medium text-foreground">Tag IDs</div>
								{audience.tagIds.map((tagId) => (
									<div key={tagId}>{tagId}</div>
								))}
							</div>
						) : null}
						{audience.segmentLogic ? (
							<div className="flex flex-col gap-1 text-xs text-muted-foreground">
								<div>Logic: {audience.segmentLogic}</div>
								<div>Filters: {audience.segmentFilterCount}</div>
								{audience.segmentFields.length > 0 ? (
									<div>Fields: {audience.segmentFields.join(", ")}</div>
								) : null}
								{audience.segmentFilters.map((filter) => (
									<div key={filter}>{filter}</div>
								))}
							</div>
						) : null}
						{audience.materializationStats.length > 0 ? (
							<div className="grid gap-2 text-xs text-muted-foreground">
								{audience.materializationStats.map((stat) => (
									<div key={stat}>{stat}</div>
								))}
							</div>
						) : null}
					</div>
				) : null}
			</div>
			<div className="min-w-0 rounded-xl border border-border/70 p-4">
				<button
					type="button"
					aria-expanded={expandedPanel === "template"}
					className="flex w-full flex-col items-start gap-2 text-left"
					onClick={() =>
						setExpandedPanel((current) =>
							current === "template" ? null : "template",
						)
					}
				>
					<span>
						<span className="block text-xs uppercase tracking-[0.28em] text-muted-foreground">
							Template
						</span>
						<span className="mt-2 block text-base font-semibold">
							{template.templateName}
						</span>
					</span>
					<span className="text-xs font-medium text-primary">
						{expandedPanel === "template" ? "Hide" : "Template drilldown"}
					</span>
				</button>
				{expandedPanel === "template" ? (
					<div className="mt-4 flex flex-col gap-3 text-sm">
						{campaign.metadata?.templateBinding?.templateId && (
							<div className="text-xs text-muted-foreground">
								Template ID: {campaign.metadata.templateBinding.templateId}
							</div>
						)}
						{template.locale ? (
							<div className="text-xs text-muted-foreground">
								Locale: {template.locale}
							</div>
						) : null}
						{template.variables.length > 0 ? (
							<div className="flex flex-col gap-2">
								{template.variables.map((variable) => (
									<div
										key={`${variable.label}-${variable.source}`}
										className="rounded-lg border border-border/60 p-3"
									>
										<div className="font-medium">{variable.label}</div>
										<div className="text-xs text-muted-foreground">
											Source: {variable.source}
										</div>
										{variable.fallback ? (
											<div className="text-xs text-muted-foreground">
												Fallback: {variable.fallback}
											</div>
										) : null}
										{variable.value ? (
											<div className="text-xs text-muted-foreground">
												Value: {variable.value}
											</div>
										) : null}
									</div>
								))}
							</div>
						) : null}
						{template.hasRuntimeHeaderImage ? (
							<Badge variant="outline" className="w-fit">
								Runtime header image configured
							</Badge>
						) : null}
						{template.responseRouteCount > 0 ? (
							<div className="flex flex-col gap-2 text-xs text-muted-foreground">
								<div>
									Response routes: {template.responseRouteCount} labels /{" "}
									{template.responseActionCount} actions
								</div>
								<div className="flex flex-wrap gap-2">
									{template.responseRouteLabels.map((label) => (
										<Badge key={label} variant="secondary">
											{label}
										</Badge>
									))}
								</div>
							</div>
						) : null}
					</div>
				) : null}
			</div>
		</div>
	);
}

type CampaignPatch = {
	autoArchiveAfterHours?: number | null;
	buttonReplyAutomation?: CampaignButtonReplyAutomation;
	responderAutomation?: CampaignResponderAutomation;
};

type SettingsProps = {
	campaign: Campaign;
	onSave: (patch: CampaignPatch) => Promise<boolean>;
};

function useSaveSetting(onSave: SettingsProps["onSave"]) {
	const [saving, setSaving] = useState(false);
	const [saveError, setSaveError] = useState<string | null>(null);
	const [saveSuccess, setSaveSuccess] = useState(false);
	useEffect(() => {
		if (!saveSuccess) return;
		const timer = setTimeout(() => setSaveSuccess(false), 3000);
		return () => clearTimeout(timer);
	}, [saveSuccess]);
	const save = async (patch: CampaignPatch) => {
		setSaving(true);
		setSaveError(null);
		setSaveSuccess(false);
		const saved = await onSave(patch);
		setSaving(false);
		if (saved) setSaveSuccess(true);
		else
			setSaveError(
				"Could not confirm this change. Check the refreshed settings before retrying.",
			);
	};
	return { saving, saveError, saveSuccess, save };
}

const DEFAULT_CAMPAIGN_RESPONDER_AUTOMATION: CampaignResponderAutomation = {
	enabled: false,
	agentVersion: "futura-pilot:v1",
	modelProvider: "anthropic",
	modelId: "claude-3-5-haiku-20241022",
	runtimeKind: "internal",
	mode: "campaign_replies",
	draftOnly: true,
};

// ── Campaign Auto-Archive Settings ───────────────────────────────────────────

function CampaignAutoArchiveSettings({ campaign, onSave }: SettingsProps) {
	const autoArchiveId = `auto-archive-${campaign.id}`;
	const configuredHours = campaign.autoArchiveAfterHours?.toString() ?? "";
	const [hours, setHours] = useState(configuredHours);
	useEffect(() => {
		setHours(configuredHours);
	}, [configuredHours]);
	const { saving, saveError, saveSuccess, save } = useSaveSetting(onSave);
	const parsed = hours.trim() ? Number(hours) : null;
	const invalidHours =
		parsed !== null &&
		(!Number.isInteger(parsed) || parsed < 1 || parsed > 720);
	const handleSave = () => {
		if (!invalidHours) void save({ autoArchiveAfterHours: parsed });
	};

	return (
		<div className="flex flex-col gap-3">
			<div className="text-xs uppercase tracking-[0.28em] text-muted-foreground font-medium">
				Auto-archive settings
			</div>
			<div className="flex flex-col gap-1.5">
				<Label htmlFor={autoArchiveId} className="text-sm font-medium">
					Auto-archive unreplied conversations
				</Label>
				<div className="flex flex-wrap items-center gap-2">
					<Input
						id={autoArchiveId}
						type="number"
						min={1}
						max={720}
						placeholder="e.g. 48"
						className="w-32"
						value={hours}
						onChange={(e) => setHours(e.target.value)}
					/>
					<span className="text-sm text-muted-foreground">hours</span>
					<Button
						size="sm"
						variant="outline"
						onClick={handleSave}
						disabled={saving || invalidHours}
					>
						{saving ? "Saving…" : "Save"}
					</Button>
				</div>
				<p className="text-xs text-muted-foreground">
					Conversations where the contact never replied will be automatically
					archived after this many hours. Leave empty to never auto-archive.
				</p>
				{invalidHours && (
					<p className="text-xs text-destructive">
						Enter a whole number from 1 to 720, or clear the field.
					</p>
				)}
				{saveError ? (
					<p role="alert" className="text-xs text-destructive">
						{saveError}
					</p>
				) : null}
				{saveSuccess ? (
					<p className="text-xs text-green-600 dark:text-green-400">
						Setting saved.
					</p>
				) : null}
			</div>
		</div>
	);
}

// ── Campaign Button Reply Automation Settings ───────────────────────────────

function CampaignButtonReplyAutomationSettings({
	campaign,
	onSave,
}: SettingsProps) {
	const current = campaign.metadata?.buttonReplyAutomation;
	const configFromCampaign = useMemo<CampaignButtonReplyAutomation>(
		() => ({ enabled: current?.enabled === true }),
		[current],
	);
	const [config, setConfig] =
		useState<CampaignButtonReplyAutomation>(configFromCampaign);
	const { saving, saveError, saveSuccess, save } = useSaveSetting(onSave);
	const enabled = config.enabled === true;
	useEffect(() => {
		setConfig(configFromCampaign);
	}, [configFromCampaign]);
	const handleSave = () => save({ buttonReplyAutomation: { enabled } });

	return (
		<div className="flex flex-col gap-3">
			<div className="text-xs uppercase tracking-[0.28em] text-muted-foreground font-medium">
				Button reply automation
			</div>
			<div className="rounded-xl border border-border/70 p-4">
				<div className="flex items-start justify-between gap-3">
					<div className="flex flex-col gap-1">
						<div className="text-sm font-medium">
							Ack and archive negative replies
						</div>
						<p className="text-xs text-muted-foreground">
							When enabled, configured campaign button routes can send a final
							acknowledgement and archive the conversation after a negative
							reply. Consent changes still run even when this is off.
						</p>
					</div>
					<Badge
						variant={enabled ? "secondary" : "outline"}
						className={
							enabled
								? "border border-emerald-500/20 bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300"
								: undefined
						}
					>
						{enabled ? "Automation on" : "Off"}
					</Badge>
				</div>
				<div className="mt-4 space-y-3">
					<div className="flex items-start gap-3 text-sm">
						<Checkbox
							checked={enabled}
							className="mt-1"
							id={`campaign-button-reply-enabled-${campaign.id}`}
							onCheckedChange={(checked) =>
								setConfig({ enabled: checked === true })
							}
						/>
						<Label
							className="flex flex-col gap-1 text-sm font-normal"
							htmlFor={`campaign-button-reply-enabled-${campaign.id}`}
						>
							<span className="font-medium">
								Enable ack/archive automations for this campaign
							</span>
							<span className="text-xs text-muted-foreground">
								Use this for negative buttons such as “Non contattatemi” or “Non
								mi interessa”.
							</span>
						</Label>
					</div>
					<div className="flex items-center justify-end gap-2">
						<Button
							type="button"
							variant="outline"
							onClick={handleSave}
							disabled={saving}
						>
							{saving ? "Saving…" : "Save"}
						</Button>
					</div>
					{saveError ? (
						<p role="alert" className="text-xs text-destructive">
							{saveError}
						</p>
					) : null}
					{saveSuccess ? (
						<p className="text-xs text-green-600 dark:text-green-400">
							Setting saved.
						</p>
					) : null}
				</div>
			</div>
		</div>
	);
}

// ── Campaign Responder Automation Settings ──────────────────────────────────

function CampaignResponderAutomationSettings({
	campaign,
	onSave,
}: SettingsProps) {
	const current = campaign.metadata?.responderAutomation;
	const configFromCampaign = useMemo<CampaignResponderAutomation>(
		() => ({
			...DEFAULT_CAMPAIGN_RESPONDER_AUTOMATION,
			...current,
			enabled: current?.enabled === true,
			draftOnly: true,
		}),
		[current],
	);
	const [config, setConfig] =
		useState<CampaignResponderAutomation>(configFromCampaign);
	const { saving, saveError, saveSuccess, save } = useSaveSetting(onSave);
	const enabled = config.enabled === true;
	useEffect(() => {
		setConfig(configFromCampaign);
	}, [configFromCampaign]);
	const handleSave = () =>
		save({ responderAutomation: { ...config, draftOnly: true } });

	return (
		<div className="flex flex-col gap-3">
			<div className="text-xs uppercase tracking-[0.28em] text-muted-foreground font-medium">
				Responder automation
			</div>
			<div className="rounded-xl border border-border/70 p-4">
				<div className="flex items-start justify-between gap-3">
					<div className="flex flex-col gap-1">
						<div className="text-sm font-medium">Outbound reply drafts</div>
						<p className="text-xs text-muted-foreground">
							When enabled, first replies to this campaign can queue a
							draft-only responder job. Switchbord keeps attribution, consent,
							opt-out, and human review boundaries.
						</p>
					</div>
					<Badge
						variant={enabled ? "secondary" : "outline"}
						className={
							enabled
								? "border border-emerald-500/20 bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300"
								: undefined
						}
					>
						{enabled ? "Drafts on" : "Off"}
					</Badge>
				</div>
				<div className="mt-4 space-y-3">
					<div className="flex items-start gap-3 text-sm">
						<Checkbox
							checked={enabled}
							className="mt-1"
							id={`campaign-responder-enabled-${campaign.id}`}
							onCheckedChange={(checked) =>
								setConfig((value) => ({
									...value,
									enabled: checked === true,
									draftOnly: true,
								}))
							}
						/>
						<Label
							className="flex flex-col gap-1 text-sm font-normal"
							htmlFor={`campaign-responder-enabled-${campaign.id}`}
						>
							<span className="font-medium">
								Enable reply drafts for this campaign
							</span>
							<span className="text-xs text-muted-foreground">
								Does not auto-send WhatsApp messages.
							</span>
						</Label>
					</div>
					<div className="grid gap-3 md:grid-cols-2">
						<div className="space-y-1.5">
							<Label htmlFor={`campaign-responder-agent-${campaign.id}`}>
								Agent ID
							</Label>
							<Input
								id={`campaign-responder-agent-${campaign.id}`}
								placeholder="agent UUID"
								value={config.agentId ?? ""}
								onChange={(event) =>
									setConfig((value) => ({
										...value,
										agentId: event.target.value || null,
										draftOnly: true,
									}))
								}
							/>
						</div>
						<div className="space-y-1.5">
							<Label htmlFor={`campaign-responder-runtime-${campaign.id}`}>
								Runtime
							</Label>
							<Select
								value={config.runtimeKind ?? "internal"}
								onValueChange={(value) =>
									setConfig((currentValue) => ({
										...currentValue,
										runtimeKind:
											value as CampaignResponderAutomation["runtimeKind"],
										draftOnly: true,
									}))
								}
							>
								<SelectTrigger
									id={`campaign-responder-runtime-${campaign.id}`}
									className="w-full"
								>
									<SelectValue placeholder="Choose runtime" />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value="internal">Switchbord internal</SelectItem>
									<SelectItem value="external_switchbot">
										External SwitchBot
									</SelectItem>
								</SelectContent>
							</Select>
						</div>
					</div>
					{config.runtimeKind === "external_switchbot" ? (
						<div className="space-y-1.5">
							<Label htmlFor={`campaign-responder-endpoint-${campaign.id}`}>
								External endpoint
							</Label>
							<Input
								id={`campaign-responder-endpoint-${campaign.id}`}
								placeholder="https://your-switchbot.example.com"
								type="url"
								value={config.endpointUrl ?? ""}
								onChange={(event) =>
									setConfig((value) => ({
										...value,
										endpointUrl: event.target.value || undefined,
										draftOnly: true,
									}))
								}
							/>
							<p className="text-xs text-muted-foreground">
								Leave blank to use the selected agent's endpoint.
							</p>
						</div>
					) : null}
					<div className="flex items-center gap-2">
						<Button
							onClick={handleSave}
							disabled={saving}
							size="sm"
							variant="outline"
						>
							{saving ? "Saving…" : "Save responder"}
						</Button>
						{saveSuccess ? (
							<span className="text-xs text-green-600 dark:text-green-400">
								Saved.
							</span>
						) : null}
					</div>
					{saveError ? (
						<p role="alert" className="text-xs text-destructive">
							{saveError}
						</p>
					) : null}
				</div>
			</div>
		</div>
	);
}

// ── BORD-367: Low Read Rate Banner ─────────────────────────────────────────

function LowReadRateBanner({ campaign }: { campaign: Campaign }) {
	const campaignId = campaign.id;
	const dismissKey = `dismissed_low_readrate_${campaignId}`;

	const readRate = campaignReadRate(
		campaign.readCount,
		campaign.deliveredCount,
	);
	const [dismissed, setDismissed] = useState<boolean>(() => {
		try {
			return localStorage.getItem(dismissKey) === "1";
		} catch {
			return false;
		}
	});

	const handleDismiss = () => {
		setDismissed(true);
		try {
			localStorage.setItem(dismissKey, "1");
		} catch {
			// localStorage may be unavailable in some environments
		}
	};

	if (
		dismissed ||
		readRate === null ||
		campaign.deliveredCount < 10 ||
		readRate >= 0.05
	)
		return null;

	return (
		<div className="flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
			<AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
			<div className="flex-1 min-w-0 space-y-0.5">
				<p className="text-sm font-medium">
					Low read rate detected ({formatPercent(readRate)})
				</p>
				<p className="text-xs">
					Fewer than 5% of delivered messages have a read receipt. Review your
					audience and send frequency.
				</p>
			</div>
			<button
				type="button"
				onClick={handleDismiss}
				className="shrink-0 text-amber-600 hover:text-amber-900 dark:text-amber-400 dark:hover:text-amber-200 transition-colors"
				aria-label="Dismiss"
			>
				<XIcon className="size-4" />
			</button>
		</div>
	);
}
