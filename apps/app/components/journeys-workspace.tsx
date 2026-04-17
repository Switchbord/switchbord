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
import {
	Empty,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "@repo/design-system/components/ui/empty";
import { Input } from "@repo/design-system/components/ui/input";
import { Separator } from "@repo/design-system/components/ui/separator";
import {
	Tabs,
	TabsList,
	TabsTrigger,
} from "@repo/design-system/components/ui/tabs";
import type { Journey } from "@repo/domain";
import { BotMessageSquareIcon, PlusIcon, WaypointsIcon } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useDeferredValue, useMemo, useState } from "react";

const formatDateTime = (value: string | undefined) =>
	value ? new Date(value).toLocaleString() : "Not published";

const journeyStatusVariant = (status: Journey["status"]) => {
	switch (status) {
		case "active":
			return "secondary";
		case "paused":
			return "destructive";
		default:
			return "outline";
	}
};

const journeyFilters = [
	{ label: "All", value: "all" },
	{ label: "Draft", value: "draft" },
	{ label: "Active", value: "active" },
	{ label: "Paused", value: "paused" },
] as const;

type JourneyFilter = (typeof journeyFilters)[number]["value"];

const describeJourneyStages = (journey: Journey) =>
	[
		`Trigger on ${journey.trigger.toLowerCase()}.`,
		"Evaluate subscriber eligibility, opt-out state, and service-window rules.",
		"Queue the relevant template or follow-up action with versioned runtime context.",
		"Observe delivery, failures, and operator escalation paths.",
	] as const;

export const JourneysWorkspace = ({
	initialJourneys,
}: {
	initialJourneys: Journey[];
}) => {
	const [query, setQuery] = useState("");
	const [statusFilter, setStatusFilter] = useState<JourneyFilter>("all");
	const [selectedId, setSelectedId] = useState(initialJourneys[0]?.id ?? "");
	const deferredQuery = useDeferredValue(query);

	const filteredJourneys = useMemo(() => {
		const normalizedQuery = deferredQuery.trim().toLowerCase();

		return initialJourneys.filter((journey) => {
			if (statusFilter !== "all" && journey.status !== statusFilter) {
				return false;
			}

			if (!normalizedQuery) {
				return true;
			}

			return [journey.name, journey.trigger, journey.status]
				.join(" ")
				.toLowerCase()
				.includes(normalizedQuery);
		});
	}, [deferredQuery, initialJourneys, statusFilter]);

	const selectedJourney =
		filteredJourneys.find((journey) => journey.id === selectedId) ??
		filteredJourneys[0] ??
		null;

	const activeCount = initialJourneys.filter(
		({ status }) => status === "active",
	).length;
	const publishedCount = initialJourneys.filter(({ lastPublishedAt }) =>
		Boolean(lastPublishedAt),
	).length;

	return (
		<div className="grid gap-6 xl:grid-cols-[minmax(0,1.8fr)_420px]">
			<div className="flex flex-col gap-6">
				<div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
					<Card className="border-border/70">
						<CardHeader className="gap-2">
							<CardDescription>Journey definitions</CardDescription>
							<CardTitle className="text-2xl font-semibold tracking-tight">
								{initialJourneys.length}
							</CardTitle>
						</CardHeader>
						<CardContent className="text-sm text-muted-foreground">
							Versioned workflow entries replacing Charles journey ownership.
						</CardContent>
					</Card>
					<Card className="border-border/70">
						<CardHeader className="gap-2">
							<CardDescription>Active now</CardDescription>
							<CardTitle className="text-2xl font-semibold tracking-tight">
								{activeCount}
							</CardTitle>
						</CardHeader>
						<CardContent className="text-sm text-muted-foreground">
							Active journey definitions available for trigger evaluation.
						</CardContent>
					</Card>
					<Card className="border-border/70">
						<CardHeader className="gap-2">
							<CardDescription>Published</CardDescription>
							<CardTitle className="text-2xl font-semibold tracking-tight">
								{publishedCount}
							</CardTitle>
						</CardHeader>
						<CardContent className="text-sm text-muted-foreground">
							Draft definitions are intentionally separate from the live set.
						</CardContent>
					</Card>
					<Card className="border-border/70">
						<CardHeader className="gap-2">
							<CardDescription>Trigger types</CardDescription>
							<CardTitle className="text-2xl font-semibold tracking-tight">
								{new Set(initialJourneys.map(({ trigger }) => trigger)).size}
							</CardTitle>
						</CardHeader>
						<CardContent className="text-sm text-muted-foreground">
							Distinct runtime triggers currently modelled in this workspace.
						</CardContent>
					</Card>
				</div>

				<Card className="border-border/70">
					<CardHeader className="gap-4">
						<div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
							<div className="flex flex-col gap-1">
								<CardTitle>Journey registry</CardTitle>
								<CardDescription>
									Track lifecycle state, versioning, and trigger intent while
									the canvas and execution runtime continue to mature.
								</CardDescription>
							</div>
							<div className="flex w-full flex-col gap-2 lg:w-auto lg:flex-row lg:items-center">
								<Input
									className="w-full lg:max-w-sm"
									onChange={(event) => setQuery(event.target.value)}
									placeholder="Search journeys by name or trigger"
									value={query}
								/>
								<Button asChild size="sm" className="gap-1.5">
									<Link href={"/journeys/new" as Route}>
										<PlusIcon className="size-4" /> New journey
									</Link>
								</Button>
							</div>
						</div>
						<Tabs
							onValueChange={(value) => setStatusFilter(value as JourneyFilter)}
							value={statusFilter}
						>
							<TabsList>
								{journeyFilters.map((filter) => (
									<TabsTrigger key={filter.value} value={filter.value}>
										{filter.label}
									</TabsTrigger>
								))}
							</TabsList>
						</Tabs>
					</CardHeader>
					<CardContent className="grid gap-4">
						{filteredJourneys.length === 0 ? (
							<Empty>
								<EmptyHeader>
									<EmptyMedia variant="icon">
										<WaypointsIcon />
									</EmptyMedia>
									<EmptyTitle>No journeys match this view</EmptyTitle>
									<EmptyDescription>
										Adjust the current filter to inspect another draft or active
										definition.
									</EmptyDescription>
								</EmptyHeader>
							</Empty>
						) : (
							filteredJourneys.map((journey) => (
								<Link
									className={`rounded-2xl border p-4 text-left transition block ${
										selectedJourney?.id === journey.id
											? "border-primary bg-primary/5"
											: "border-border/70 hover:bg-muted/40"
									}`}
									key={journey.id}
									href={`/journeys/${journey.id}` as Route}
									onClick={() => setSelectedId(journey.id)}
								>
									<div className="flex items-start justify-between gap-3">
										<div className="flex flex-col gap-1">
											<div className="font-medium">{journey.name}</div>
											<div className="text-sm text-muted-foreground">
												Trigger: {journey.trigger}
											</div>
										</div>
										<Badge variant={journeyStatusVariant(journey.status)}>
											{journey.status}
										</Badge>
									</div>
									<div className="mt-4 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
										<span>Version {journey.version}</span>
										<span>
											Published {formatDateTime(journey.lastPublishedAt)}
										</span>
									</div>
								</Link>
							))
						)}
					</CardContent>
				</Card>
			</div>

			<Card className="border-border/70">
				<CardHeader className="gap-4">
					<div className="flex items-start justify-between gap-3">
						<div className="flex flex-col gap-1">
							<CardDescription>Selected journey</CardDescription>
							<CardTitle>
								{selectedJourney?.name ?? "No journey selected"}
							</CardTitle>
						</div>
						{selectedJourney ? (
							<Badge variant={journeyStatusVariant(selectedJourney.status)}>
								{selectedJourney.status}
							</Badge>
						) : null}
					</div>
				</CardHeader>
				<CardContent>
					{selectedJourney ? (
						<div className="flex flex-col gap-6">
							<div className="grid gap-3 sm:grid-cols-2">
								<div className="rounded-xl border border-border/70 p-4">
									<div className="text-xs uppercase tracking-[0.28em] text-muted-foreground">
										Version
									</div>
									<div className="mt-2 text-2xl font-semibold">
										v{selectedJourney.version}
									</div>
								</div>
								<div className="rounded-xl border border-border/70 p-4">
									<div className="text-xs uppercase tracking-[0.28em] text-muted-foreground">
										Last published
									</div>
									<div className="mt-2 text-base font-semibold">
										{formatDateTime(selectedJourney.lastPublishedAt)}
									</div>
								</div>
							</div>

							<div className="rounded-xl border border-border/70 bg-muted/20 p-4">
								<div className="text-xs uppercase tracking-[0.28em] text-muted-foreground">
									Trigger contract
								</div>
								<div className="mt-3 text-sm text-foreground">
									{selectedJourney.trigger}
								</div>
							</div>

							<Separator />

							<div className="flex flex-col gap-3">
								<div className="flex items-center gap-2 text-sm font-medium">
									<BotMessageSquareIcon className="size-4 text-muted-foreground" />
									Execution shape
								</div>
								<div className="flex flex-col gap-3">
									{describeJourneyStages(selectedJourney).map(
										(stage, index) => (
											<div
												className="flex gap-3 rounded-xl border border-border/70 p-4"
												key={stage}
											>
												<div className="flex size-7 shrink-0 items-center justify-center rounded-full border border-border/70 text-xs font-medium">
													{index + 1}
												</div>
												<p className="text-sm text-muted-foreground">{stage}</p>
											</div>
										),
									)}
								</div>
							</div>
						</div>
					) : (
						<Empty className="min-h-[420px]">
							<EmptyHeader>
								<EmptyMedia variant="icon">
									<WaypointsIcon />
								</EmptyMedia>
								<EmptyTitle>No journey selected</EmptyTitle>
								<EmptyDescription>
									Select a journey to inspect its trigger contract, version, and
									execution shape.
								</EmptyDescription>
							</EmptyHeader>
						</Empty>
					)}
				</CardContent>
			</Card>
		</div>
	);
};
