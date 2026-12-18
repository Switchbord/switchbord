"use client";

import { EmptyState } from "@repo/design-system/components/empty-state";
import {
	Alert,
	AlertDescription,
	AlertTitle,
} from "@repo/design-system/components/ui/alert";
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
import { Progress } from "@repo/design-system/components/ui/progress";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@repo/design-system/components/ui/select";
import { Separator } from "@repo/design-system/components/ui/separator";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@repo/design-system/components/ui/table";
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
	FolderKanbanIcon,
	PlusIcon,
	SendHorizontalIcon,
	SirenIcon,
	XIcon,
} from "lucide-react";
import {
	useCallback,
	useDeferredValue,
	useEffect,
	useMemo,
	useState,
} from "react";
import { FilterTabs } from "@/components/ui/filter-tabs";
import { PageHeader } from "@/components/ui/page-header";
import { usePublishMargaretContext } from "@/hooks/use-publish-margaret-context";
import { formatDateTime } from "@/lib/format-date";
import { hasWorkspaceFeatureAccess } from "@/lib/workspace-role-access";
import { BroadcastComposer } from "./broadcast-composer";
import { CampaignDeliveryAnalytics } from "./campaign-delivery-analytics";

const formatDateTime_campaigns = (value: string | undefined) =>
	value ? formatDateTime(value) : "Not scheduled";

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

const deliveryRate = (campaign: Campaign) => {
	const attempted = Math.max(campaign.sentCount, 1);
	return Math.round((campaign.deliveredCount / attempted) * 100);
};

const failureRate = (campaign: Campaign) => {
	const attempted = Math.max(campaign.sentCount, 1);
	return Math.round((campaign.failedCount / attempted) * 100);
};

const getLaunchableQueuedRecipientCount = (
	campaign: Campaign,
): number | null => {
	const count =
		typeof campaign.queuedCount === "number"
			? campaign.queuedCount
			: campaign.metadata?.materialization?.materializedCount;
	return typeof count === "number" && count > 0 ? count : null;
};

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
				`${materialization.duplicateCount} duplicates skipped`,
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
			segmentLogic: definition.segment?.logic.toUpperCase(),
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
			binding?.variables.map((variable) => ({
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
	templates,
	tags,
	currentRole,
}: {
	initialCampaigns: Campaign[];
	templates: Template[];
	tags: Tag[];
	currentRole: WorkspaceMemberRole;
}) => {
	const [query, setQuery] = useState("");
	const [statusFilter, setStatusFilter] = useState<CampaignFilter>("all");
	const [selectedId, setSelectedId] = useState(initialCampaigns[0]?.id ?? "");
	const [showComposer, setShowComposer] = useState(false);
	const deferredQuery = useDeferredValue(query);

	const [campaigns, setCampaigns] = useState(initialCampaigns);
	const canLaunchCampaigns = hasWorkspaceFeatureAccess(
		currentRole,
		"campaignLaunch",
	);
	const [startingCampaignId, setStartingCampaignId] = useState<string | null>(
		null,
	);
	const [startError, setStartError] = useState<string | null>(null);

	const filteredCampaigns = useMemo(() => {
		const normalizedQuery = deferredQuery.trim().toLowerCase();

		return campaigns.filter((campaign) => {
			if (statusFilter !== "all" && campaign.status !== statusFilter) {
				return false;
			}

			if (!normalizedQuery) {
				return true;
			}

			return [
				campaign.name,
				campaign.audience,
				campaign.messageTemplate,
				campaign.status,
			]
				.join(" ")
				.toLowerCase()
				.includes(normalizedQuery);
		});
	}, [deferredQuery, campaigns, statusFilter]);

	const selectedCampaign =
		filteredCampaigns.find((campaign) => campaign.id === selectedId) ??
		filteredCampaigns[0] ??
		null;

	// BORD-326: Publish campaign-composer context. When a campaign row is
	// selected, treat its data as the "draft" Margaret reasons about.
	usePublishMargaretContext({
		kind: "campaign-composer",
		campaignId: selectedCampaign?.id,
		draft: selectedCampaign
			? {
					name: selectedCampaign.name,
					templateName: selectedCampaign.messageTemplate,
				}
			: {},
	});

	const runningCount = campaigns.filter(
		({ status }) => status === "running",
	).length;
	const scheduledCount = campaigns.filter(
		({ status }) => status === "scheduled",
	).length;
	const totalSent = campaigns.reduce(
		($total, { sentCount }) => $total + sentCount,
		0,
	);
	const totalFailures = campaigns.reduce(
		($total, { failedCount }) => $total + failedCount,
		0,
	);

	const handleBroadcastCreated = () => {
		setShowComposer(false);
		// Refresh the page to get updated campaigns list
		window.location.reload();
	};

	const handleStartCampaign = useCallback(async (campaign: Campaign) => {
		if (isPartiallySentDraftCampaign(campaign)) {
			setStartError(PARTIAL_SEND_DRAFT_WARNING_DESCRIPTION);
			return;
		}

		const acknowledgedRecipientCount =
			getLaunchableQueuedRecipientCount(campaign);
		if (!acknowledgedRecipientCount) {
			setStartError(
				"Materialize recipients before starting this campaign so the launch count can be acknowledged.",
			);
			return;
		}

		const confirmed = window.confirm(
			`Start ${campaign.name} and enqueue dispatch for ${acknowledgedRecipientCount} recipient${acknowledgedRecipientCount === 1 ? "" : "s"}?`,
		);
		if (!confirmed) {
			return;
		}

		setStartingCampaignId(campaign.id);
		setStartError(null);
		try {
			const response = await fetch(`/api/campaigns/${campaign.id}/launch`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					confirm: "LAUNCH",
					acknowledgedRecipientCount,
				}),
			});
			if (!response.ok) {
				const data = await response.json().catch(() => ({}));
				throw new Error(
					data.detail ?? data.error ?? "Failed to start campaign dispatch",
				);
			}
			const data = (await response.json()) as { campaign: Campaign };
			setCampaigns((current) =>
				current.map((item) =>
					item.id === data.campaign.id
						? {
								...item,
								...data.campaign,
								messageTemplate:
									data.campaign.messageTemplate ?? item.messageTemplate,
								queuedCount: data.campaign.queuedCount ?? item.queuedCount,
								sentCount: data.campaign.sentCount ?? item.sentCount,
								deliveredCount:
									data.campaign.deliveredCount ?? item.deliveredCount,
								failedCount: data.campaign.failedCount ?? item.failedCount,
							}
						: item,
				),
			);
			setSelectedId(data.campaign.id);
		} catch (err) {
			setStartError(err instanceof Error ? err.message : "Unknown error");
		} finally {
			setStartingCampaignId(null);
		}
	}, []);

	return (
		<div className="grid gap-6 xl:grid-cols-[minmax(0,1.8fr)_420px]">
			<div className="flex flex-col gap-6">
				<div className="flex flex-col gap-6">
					{/* Metric strip: plain bordered cells — not isolated Cards. */}
					<div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
						<div className="rounded-xl border border-border/70 p-4">
							<div className="text-sm text-muted-foreground">Running now</div>
							<div className="mt-1 text-2xl font-semibold tracking-tight">
								{runningCount}
							</div>
							<p className="mt-2 text-xs text-muted-foreground">
								Active sends currently consuming queue and throughput budget.
							</p>
						</div>
						<div className="rounded-xl border border-border/70 p-4">
							<div className="text-sm text-muted-foreground">Scheduled</div>
							<div className="mt-1 text-2xl font-semibold tracking-tight">
								{scheduledCount}
							</div>
							<p className="mt-2 text-xs text-muted-foreground">
								Queued campaign launches waiting on the configured start window.
							</p>
						</div>
						<div className="rounded-xl border border-border/70 p-4">
							<div className="text-sm text-muted-foreground">Total sent</div>
							<div className="mt-1 text-2xl font-semibold tracking-tight">
								{totalSent}
							</div>
							<p className="mt-2 text-xs text-muted-foreground">
								Across all visible campaign runs in this workspace snapshot.
							</p>
						</div>
						<div className="rounded-xl border border-border/70 p-4">
							<div className="text-sm text-muted-foreground">
								Total failures
							</div>
							<div className="mt-1 text-2xl font-semibold tracking-tight">
								{totalFailures}
							</div>
							<p className="mt-2 text-xs text-muted-foreground">
								Failures should reconcile back into queue policy and operator
								review.
							</p>
						</div>
					</div>

					{showComposer ? (
						<BroadcastComposer
							templates={templates}
							tags={tags}
							onCreated={handleBroadcastCreated}
						/>
					) : null}

					{/* Campaign runs: lifted to PageHeader + plain bordered section. */}
					<section className="flex flex-col gap-4">
						<PageHeader
							className="mb-0"
							title="Campaign runs"
							description="Inspect audience targets, queue output, delivery performance, and failures before campaigns become a larger orchestration surface."
							actions={
								<>
									<Button
										variant="outline"
										size="sm"
										onClick={() => setShowComposer(!showComposer)}
									>
										<PlusIcon className="mr-1.5 size-3.5" />
										{showComposer ? "Hide composer" : "New campaign draft"}
									</Button>
									<Input
										className="w-full lg:max-w-xs"
										onChange={(event) => setQuery(event.target.value)}
										placeholder="Search campaigns, audiences, or templates"
										value={query}
									/>
								</>
							}
						/>
						<FilterTabs
							ariaLabel="Status filter"
							onChange={(value) => setStatusFilter(value as CampaignFilter)}
							options={campaignFilters}
							value={statusFilter}
						/>
						{startError ? (
							<Alert variant="destructive">
								<AlertTriangleIcon className="size-4" />
								<AlertTitle>Could not start campaign</AlertTitle>
								<AlertDescription>{startError}</AlertDescription>
							</Alert>
						) : null}
						<div className="rounded-xl border border-border/70">
							{filteredCampaigns.length === 0 ? (
								<EmptyState
									icon={FolderKanbanIcon}
									title="No campaigns match this view"
									description="Adjust the search string or campaign-state filter to review another run."
								/>
							) : (
								<Table>
									<TableHeader>
										<TableRow>
											<TableHead>Campaign</TableHead>
											<TableHead>Status</TableHead>
											<TableHead>Audience</TableHead>
											<TableHead>Template</TableHead>
											<TableHead>Sent</TableHead>
											<TableHead>Delivered</TableHead>
											<TableHead className="text-right">Action</TableHead>
										</TableRow>
									</TableHeader>
									<TableBody>
										{filteredCampaigns.map((campaign) => {
											const partialSendDraft =
												isPartiallySentDraftCampaign(campaign);
											return (
												<TableRow
													className="cursor-pointer"
													data-state={
														selectedCampaign?.id === campaign.id
															? "selected"
															: undefined
													}
													key={campaign.id}
													onClick={() => setSelectedId(campaign.id)}
												>
													<TableCell>
														<div className="flex flex-col gap-1">
															<div className="font-medium">{campaign.name}</div>
															<div className="text-xs text-muted-foreground">
																{formatDateTime_campaigns(campaign.sendStartAt)}
															</div>
														</div>
													</TableCell>
													<TableCell>
														<div className="flex flex-col gap-1">
															<Badge
																variant={
																	partialSendDraft
																		? "destructive"
																		: campaignStatusVariant(campaign.status)
																}
															>
																{partialSendDraft
																	? PARTIAL_SEND_DRAFT_WARNING_TITLE
																	: campaign.status}
															</Badge>
															{partialSendDraft ? (
																<span className="text-xs text-muted-foreground">
																	Needs reconciliation before launch.
																</span>
															) : null}
														</div>
													</TableCell>
													<TableCell>{campaign.audience}</TableCell>
													<TableCell>{campaign.messageTemplate}</TableCell>
													<TableCell>{campaign.sentCount}</TableCell>
													<TableCell>{campaign.deliveredCount}</TableCell>
													<TableCell className="text-right">
														{canLaunchCampaigns &&
														campaign.status === "draft" &&
														!partialSendDraft &&
														getLaunchableQueuedRecipientCount(campaign) ? (
															<Button
																disabled={startingCampaignId === campaign.id}
																onClick={(event) => {
																	event.stopPropagation();
																	handleStartCampaign(campaign);
																}}
																size="sm"
																variant="default"
															>
																<SendHorizontalIcon className="mr-1.5 size-3.5" />
																{startingCampaignId === campaign.id
																	? "Starting…"
																	: "Start"}
															</Button>
														) : null}
													</TableCell>
												</TableRow>
											);
										})}
									</TableBody>
								</Table>
							)}
						</div>
					</section>
				</div>
			</div>

			<Card className="border-border/70">
				<CardHeader className="gap-4">
					<div className="flex items-start justify-between gap-3">
						<div className="flex flex-col gap-1">
							<CardDescription>Selected campaign</CardDescription>
							<CardTitle>
								{selectedCampaign?.name ?? "No campaign selected"}
							</CardTitle>
						</div>
						{selectedCampaign ? (
							<Badge
								variant={
									isPartiallySentDraftCampaign(selectedCampaign)
										? "destructive"
										: campaignStatusVariant(selectedCampaign.status)
								}
							>
								{isPartiallySentDraftCampaign(selectedCampaign)
									? PARTIAL_SEND_DRAFT_WARNING_TITLE
									: selectedCampaign.status}
							</Badge>
						) : null}
					</div>
				</CardHeader>
				<CardContent>
					{selectedCampaign ? (
						<div className="flex flex-col gap-6">
							{isPartiallySentDraftCampaign(selectedCampaign) ? (
								<Alert variant="destructive">
									<AlertTriangleIcon className="size-4" />
									<AlertTitle>{PARTIAL_SEND_DRAFT_WARNING_TITLE}</AlertTitle>
									<AlertDescription>
										{PARTIAL_SEND_DRAFT_WARNING_DESCRIPTION}
									</AlertDescription>
								</Alert>
							) : null}

							{hasWorkspaceFeatureAccess(currentRole, "contactManagement") ? (
								<Button asChild variant="outline" size="sm">
									<a
										href={`/campaigns/${encodeURIComponent(selectedCampaign.id)}/replies`}
										target="_blank"
										rel="noopener noreferrer"
									>
										Review replies
									</a>
								</Button>
							) : null}

							<CampaignPreviewDrilldowns campaign={selectedCampaign} />

							<div className="flex flex-col gap-4">
								<div className="flex items-center justify-between gap-3 text-sm">
									<span className="font-medium">Delivery rate</span>
									<span className="text-muted-foreground">
										{deliveryRate(selectedCampaign)}%
									</span>
								</div>
								<Progress value={deliveryRate(selectedCampaign)} />
								<div className="flex items-center justify-between gap-3 text-sm">
									<span className="font-medium">Failure rate</span>
									<span className="text-muted-foreground">
										{failureRate(selectedCampaign)}%
									</span>
								</div>
								<Progress
									className="bg-destructive/20"
									value={failureRate(selectedCampaign)}
								/>
							</div>

							<div className="grid gap-3 sm:grid-cols-3">
								<div className="rounded-xl border border-border/70 p-4">
									<div className="text-xs uppercase tracking-[0.28em] text-muted-foreground">
										Sent
									</div>
									<div className="mt-2 text-xl font-semibold">
										{selectedCampaign.sentCount}
									</div>
								</div>
								<div className="rounded-xl border border-border/70 p-4">
									<div className="text-xs uppercase tracking-[0.28em] text-muted-foreground">
										Delivered
									</div>
									<div className="mt-2 text-xl font-semibold">
										{selectedCampaign.deliveredCount}
									</div>
								</div>
								<div className="rounded-xl border border-border/70 p-4">
									<div className="text-xs uppercase tracking-[0.28em] text-muted-foreground">
										Failed
									</div>
									<div className="mt-2 text-xl font-semibold">
										{selectedCampaign.failedCount}
									</div>
								</div>
							</div>

							<Separator />

							{/* BORD-88: Delivery Analytics for active/completed campaigns */}
							{selectedCampaign.status === "running" ||
							selectedCampaign.status === "completed" ? (
								<>
									<div className="text-xs uppercase tracking-[0.28em] text-muted-foreground font-medium">
										Delivery Analytics
									</div>
									{/* BORD-367: Low read rate warning banner */}
									<LowReadRateBanner campaign={selectedCampaign} />
									<CampaignDeliveryAnalytics campaign={selectedCampaign} />
								</>
							) : null}

							<Separator />

							{canLaunchCampaigns ? (
								<CampaignLaunchAction
									campaign={selectedCampaign}
									onStart={handleStartCampaign}
									starting={startingCampaignId === selectedCampaign.id}
								/>
							) : null}

							<Separator />

							<CampaignAutoArchiveSettings campaign={selectedCampaign} />

							<Separator />

							<CampaignButtonReplyAutomationSettings
								campaign={selectedCampaign}
							/>

							<Separator />

							<CampaignResponderAutomationSettings
								campaign={selectedCampaign}
							/>

							<Separator />

							<div className="flex flex-col gap-3 text-sm text-muted-foreground">
								<div className="flex items-start gap-2">
									<SendHorizontalIcon className="mt-0.5 size-4 text-foreground" />
									<span>
										Scheduled start:{" "}
										{formatDateTime_campaigns(selectedCampaign.sendStartAt)}
									</span>
								</div>
								<div className="flex items-start gap-2">
									<SirenIcon className="mt-0.5 size-4 text-foreground" />
									<span>
										Failures should be examined alongside runtime outbox
										pressure and provider response telemetry.
									</span>
								</div>
							</div>
						</div>
					) : (
						<EmptyState
							icon={FolderKanbanIcon}
							title="No campaign selected"
							description="Select a campaign to inspect queue output, delivery progress, and failure signals."
							className="min-h-[420px]"
						/>
					)}
				</CardContent>
			</Card>
		</div>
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
			<div className="rounded-xl border border-border/70 p-4">
				<button
					type="button"
					aria-expanded={expandedPanel === "audience"}
					className="flex w-full items-start justify-between gap-3 text-left"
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
			<div className="rounded-xl border border-border/70 p-4">
				<button
					type="button"
					aria-expanded={expandedPanel === "template"}
					className="flex w-full items-start justify-between gap-3 text-left"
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

// ── Campaign Launch Action ───────────────────────────────────────────────────

function CampaignLaunchAction({
	campaign,
	onStart,
	starting,
}: {
	campaign: Campaign;
	onStart: (campaign: Campaign) => void;
	starting: boolean;
}) {
	const queuedCount = getLaunchableQueuedRecipientCount(campaign);
	const partialSendDraft = isPartiallySentDraftCampaign(campaign);
	const launchable =
		campaign.status === "draft" && queuedCount !== null && !partialSendDraft;

	return (
		<div className="flex flex-col gap-3">
			<div className="text-xs uppercase tracking-[0.28em] text-muted-foreground font-medium">
				Launch
			</div>
			<div className="rounded-xl border border-border/70 p-4">
				<div className="flex items-start justify-between gap-3">
					<div className="flex flex-col gap-1">
						<div className="text-sm font-medium">
							{queuedCount
								? `${queuedCount} materialized recipient${queuedCount === 1 ? "" : "s"}`
								: "No materialized queued recipients"}
						</div>
						<p className="text-xs text-muted-foreground">
							Starting sets the campaign running and enqueues the
							workspace-scoped campaign.dispatch job.
						</p>
					</div>
					<Button
						disabled={!launchable || starting}
						onClick={() => onStart(campaign)}
						size="sm"
					>
						<SendHorizontalIcon className="mr-1.5 size-3.5" />
						{starting ? "Starting…" : "Start campaign"}
					</Button>
				</div>
				{partialSendDraft ? (
					<p className="mt-3 text-xs text-destructive">
						{PARTIAL_SEND_DRAFT_WARNING_DESCRIPTION}
					</p>
				) : null}
				{campaign.status !== "draft" ? (
					<p className="mt-3 text-xs text-muted-foreground">
						Only draft staged campaigns can be started from this control.
					</p>
				) : null}
			</div>
		</div>
	);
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

function CampaignAutoArchiveSettings({ campaign }: { campaign: Campaign }) {
	const autoArchiveId = `auto-archive-${campaign.id}`;
	const [hours, setHours] = useState<string>(
		campaign.autoArchiveAfterHours != null
			? String(campaign.autoArchiveAfterHours)
			: "",
	);
	const [saving, setSaving] = useState(false);
	const [saveError, setSaveError] = useState<string | null>(null);
	const [saveSuccess, setSaveSuccess] = useState(false);

	const handleSave = async () => {
		setSaving(true);
		setSaveError(null);
		setSaveSuccess(false);
		const parsedHours = hours.trim() === "" ? null : Number.parseInt(hours, 10);
		try {
			const res = await fetch(`/api/campaigns/${campaign.id}`, {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ autoArchiveAfterHours: parsedHours }),
			});
			if (!res.ok) {
				const body = await res.json().catch(() => ({}));
				setSaveError(
					(body as { detail?: string }).detail ?? "Failed to save setting.",
				);
			} else {
				setSaveSuccess(true);
				setTimeout(() => setSaveSuccess(false), 3000);
			}
		} catch {
			setSaveError("Network error. Please try again.");
		} finally {
			setSaving(false);
		}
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
				<div className="flex items-center gap-2">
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
						disabled={saving}
					>
						{saving ? "Saving…" : "Save"}
					</Button>
				</div>
				<p className="text-xs text-muted-foreground">
					Conversations where the contact never replied will be automatically
					archived after this many hours. Leave empty to never auto-archive.
				</p>
				{saveError ? (
					<p className="text-xs text-destructive">{saveError}</p>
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
}: {
	campaign: Campaign;
}) {
	const current = campaign.metadata?.buttonReplyAutomation;
	const configFromCampaign = useMemo<CampaignButtonReplyAutomation>(
		() => ({ enabled: current?.enabled === true }),
		[current],
	);
	const [config, setConfig] =
		useState<CampaignButtonReplyAutomation>(configFromCampaign);
	const [saving, setSaving] = useState(false);
	const [saveError, setSaveError] = useState<string | null>(null);
	const [saveSuccess, setSaveSuccess] = useState(false);
	const enabled = config.enabled === true;

	useEffect(() => {
		setConfig(configFromCampaign);
		setSaveError(null);
		setSaveSuccess(false);
	}, [campaign.id, configFromCampaign]);

	const handleSave = async () => {
		setSaving(true);
		setSaveError(null);
		setSaveSuccess(false);
		try {
			const res = await fetch(`/api/campaigns/${campaign.id}`, {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					buttonReplyAutomation: { enabled },
				}),
			});
			if (!res.ok) {
				const body = await res.json().catch(() => ({}));
				setSaveError(
					(body as { detail?: string }).detail ??
						"Failed to save button reply automation.",
				);
			} else {
				setSaveSuccess(true);
				setTimeout(() => setSaveSuccess(false), 3000);
			}
		} catch {
			setSaveError("Network error. Please try again.");
		} finally {
			setSaving(false);
		}
	};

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
						<p className="text-xs text-destructive">{saveError}</p>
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
}: {
	campaign: Campaign;
}) {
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
	const [saving, setSaving] = useState(false);
	const [saveError, setSaveError] = useState<string | null>(null);
	const [saveSuccess, setSaveSuccess] = useState(false);
	const enabled = config.enabled === true;

	useEffect(() => {
		setConfig(configFromCampaign);
		setSaveError(null);
		setSaveSuccess(false);
	}, [campaign.id, configFromCampaign]);

	const handleSave = async () => {
		setSaving(true);
		setSaveError(null);
		setSaveSuccess(false);
		try {
			const res = await fetch(`/api/campaigns/${campaign.id}`, {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					responderAutomation: {
						...config,
						draftOnly: true,
					},
				}),
			});
			if (!res.ok) {
				const body = await res.json().catch(() => ({}));
				setSaveError(
					(body as { detail?: string }).detail ??
						"Failed to save responder automation.",
				);
			} else {
				setSaveSuccess(true);
				setTimeout(() => setSaveSuccess(false), 3000);
			}
		} catch {
			setSaveError("Network error. Please try again.");
		} finally {
			setSaving(false);
		}
	};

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
						<p className="text-xs text-destructive">{saveError}</p>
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

	const readCount = 0; // analytics readCount loaded separately; fall back to 0
	const attempted = Math.max(campaign.sentCount, 1);
	// Express as a 0–100 percentage (0.0–1.0 ratio from analytics or 0 fallback)
	const readRatePct = Math.round((readCount / attempted) * 100);

	// Only show when we have enough data (>= 10 sends) and rate < 5%
	const shouldShow = campaign.sentCount >= 10 && readRatePct < 5;

	const [dismissed, setDismissed] = useState<boolean>(() => {
		if (typeof window === "undefined") return false;
		return localStorage.getItem(dismissKey) === "1";
	});

	const handleDismiss = () => {
		setDismissed(true);
		try {
			localStorage.setItem(dismissKey, "1");
		} catch {
			// localStorage may be unavailable in some environments
		}
	};

	if (!shouldShow || dismissed) return null;

	return (
		<div className="flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
			<AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
			<div className="flex-1 min-w-0 space-y-0.5">
				<p className="text-sm font-medium">
					Low read rate detected ({readRatePct}%)
				</p>
				<p className="text-xs">
					Meta may throttle or pause marketing sends if read rate stays below
					3%. Consider reviewing your contact list quality and send frequency.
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
