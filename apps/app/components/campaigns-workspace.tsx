"use client";

import { EmptyState } from "@repo/design-system/components/empty-state";
import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import { Input } from "@repo/design-system/components/ui/input";
import { Progress } from "@repo/design-system/components/ui/progress";
import { Separator } from "@repo/design-system/components/ui/separator";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@repo/design-system/components/ui/table";
import {
	Tabs,
	TabsContent,
	TabsList,
	TabsTrigger,
} from "@repo/design-system/components/ui/tabs";
import type { Campaign, Tag, Template } from "@repo/domain";
import {
	FolderKanbanIcon,
	PlusIcon,
	SendHorizontalIcon,
	SirenIcon,
} from "lucide-react";
import { useDeferredValue, useMemo, useState } from "react";
import { usePublishMargaretContext } from "@/hooks/use-publish-margaret-context";
import { BroadcastComposer } from "./broadcast-composer";
import {
	CampaignComparison,
	type CampaignComparisonRow,
} from "./campaign-comparison";
import { CampaignDeliveryAnalytics } from "./campaign-delivery-analytics";
import {
	type CampaignPerformanceRow,
	CampaignPerformanceTab,
} from "./campaign-performance-tab";

const formatDateTime = (value: string | undefined) =>
	value ? new Date(value).toLocaleString() : "Not scheduled";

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

export const CampaignsWorkspace = ({
	initialCampaigns,
	templates,
	tags,
	campaignPerformance,
	comparisonRows,
}: {
	initialCampaigns: Campaign[];
	templates: Template[];
	tags: Tag[];
	campaignPerformance: readonly CampaignPerformanceRow[];
	comparisonRows: readonly CampaignComparisonRow[];
}) => {
	const [query, setQuery] = useState("");
	const [statusFilter, setStatusFilter] = useState<CampaignFilter>("all");
	const [selectedId, setSelectedId] = useState(initialCampaigns[0]?.id ?? "");
	const [showComposer, setShowComposer] = useState(false);
	const [activeTab, setActiveTab] = useState("campaigns");
	const deferredQuery = useDeferredValue(query);

	const [campaigns, _setCampaigns] = useState(initialCampaigns);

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

	return (
		<div className="grid gap-6 xl:grid-cols-[minmax(0,1.8fr)_420px]">
			<div className="flex flex-col gap-6">
				<Tabs value={activeTab} onValueChange={setActiveTab}>
					<TabsList>
						<TabsTrigger value="campaigns">Campaigns</TabsTrigger>
						<TabsTrigger value="performance">Performance</TabsTrigger>
						<TabsTrigger value="compare">Compare</TabsTrigger>
					</TabsList>

					<TabsContent value="campaigns">
						<div className="flex flex-col gap-6">
							<div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
								<Card className="border-border/70">
									<CardHeader className="gap-2">
										<CardDescription>Running now</CardDescription>
										<CardTitle className="text-2xl font-semibold tracking-tight">
											{runningCount}
										</CardTitle>
									</CardHeader>
									<CardContent className="text-sm text-muted-foreground">
										Active sends currently consuming queue and throughput
										budget.
									</CardContent>
								</Card>
								<Card className="border-border/70">
									<CardHeader className="gap-2">
										<CardDescription>Scheduled</CardDescription>
										<CardTitle className="text-2xl font-semibold tracking-tight">
											{scheduledCount}
										</CardTitle>
									</CardHeader>
									<CardContent className="text-sm text-muted-foreground">
										Queued campaign launches waiting on the configured start
										window.
									</CardContent>
								</Card>
								<Card className="border-border/70">
									<CardHeader className="gap-2">
										<CardDescription>Total sent</CardDescription>
										<CardTitle className="text-2xl font-semibold tracking-tight">
											{totalSent}
										</CardTitle>
									</CardHeader>
									<CardContent className="text-sm text-muted-foreground">
										Across all visible campaign runs in this workspace snapshot.
									</CardContent>
								</Card>
								<Card className="border-border/70">
									<CardHeader className="gap-2">
										<CardDescription>Total failures</CardDescription>
										<CardTitle className="text-2xl font-semibold tracking-tight">
											{totalFailures}
										</CardTitle>
									</CardHeader>
									<CardContent className="text-sm text-muted-foreground">
										Failures should reconcile back into queue policy and
										operator review.
									</CardContent>
								</Card>
							</div>

							{showComposer ? (
								<BroadcastComposer
									templates={templates}
									tags={tags}
									onCreated={handleBroadcastCreated}
								/>
							) : null}

							<Card className="border-border/70">
								<CardHeader className="gap-4">
									<div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
										<div className="flex flex-col gap-1">
											<CardTitle>Campaign runs</CardTitle>
											<CardDescription>
												Inspect audience targets, queue output, delivery
												performance, and failures before campaigns become a
												larger orchestration surface.
											</CardDescription>
										</div>
										<div className="flex items-center gap-2">
											<Button
												variant="outline"
												size="sm"
												onClick={() => setShowComposer(!showComposer)}
											>
												<PlusIcon className="mr-1.5 size-3.5" />
												{showComposer ? "Hide composer" : "New broadcast"}
											</Button>
											<Input
												className="w-full lg:max-w-sm"
												onChange={(event) => setQuery(event.target.value)}
												placeholder="Search campaigns, audiences, or templates"
												value={query}
											/>
										</div>
									</div>
									<Tabs
										onValueChange={(value) =>
											setStatusFilter(value as CampaignFilter)
										}
										value={statusFilter}
									>
										<TabsList>
											{campaignFilters.map((filter) => (
												<TabsTrigger key={filter.value} value={filter.value}>
													{filter.label}
												</TabsTrigger>
											))}
										</TabsList>
									</Tabs>
								</CardHeader>
								<CardContent>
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
												</TableRow>
											</TableHeader>
											<TableBody>
												{filteredCampaigns.map((campaign) => (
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
																<div className="font-medium">
																	{campaign.name}
																</div>
																<div className="text-xs text-muted-foreground">
																	{formatDateTime(campaign.sendStartAt)}
																</div>
															</div>
														</TableCell>
														<TableCell>
															<Badge
																variant={campaignStatusVariant(campaign.status)}
															>
																{campaign.status}
															</Badge>
														</TableCell>
														<TableCell>{campaign.audience}</TableCell>
														<TableCell>{campaign.messageTemplate}</TableCell>
														<TableCell>{campaign.sentCount}</TableCell>
														<TableCell>{campaign.deliveredCount}</TableCell>
													</TableRow>
												))}
											</TableBody>
										</Table>
									)}
								</CardContent>
							</Card>
						</div>
					</TabsContent>
					<TabsContent value="performance">
						<CampaignPerformanceTab data={campaignPerformance} />
					</TabsContent>
					<TabsContent value="compare">
						<CampaignComparison rows={comparisonRows} />
					</TabsContent>
				</Tabs>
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
							<Badge variant={campaignStatusVariant(selectedCampaign.status)}>
								{selectedCampaign.status}
							</Badge>
						) : null}
					</div>
				</CardHeader>
				<CardContent>
					{selectedCampaign ? (
						<div className="flex flex-col gap-6">
							<div className="grid gap-3 sm:grid-cols-2">
								<div className="rounded-xl border border-border/70 p-4">
									<div className="text-xs uppercase tracking-[0.28em] text-muted-foreground">
										Audience
									</div>
									<div className="mt-2 text-base font-semibold">
										{selectedCampaign.audience}
									</div>
								</div>
								<div className="rounded-xl border border-border/70 p-4">
									<div className="text-xs uppercase tracking-[0.28em] text-muted-foreground">
										Template
									</div>
									<div className="mt-2 text-base font-semibold">
										{selectedCampaign.messageTemplate}
									</div>
								</div>
							</div>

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
									<CampaignDeliveryAnalytics campaign={selectedCampaign} />
								</>
							) : null}

							<Separator />

							<div className="flex flex-col gap-3 text-sm text-muted-foreground">
								<div className="flex items-start gap-2">
									<SendHorizontalIcon className="mt-0.5 size-4 text-foreground" />
									<span>
										Scheduled start:{" "}
										{formatDateTime(selectedCampaign.sendStartAt)}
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
