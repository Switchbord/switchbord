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
	TabsList,
	TabsTrigger,
} from "@repo/design-system/components/ui/tabs";
import type { Template } from "@repo/domain";
import {
	CheckCheckIcon,
	CopyIcon,
	Globe2Icon,
	PackagePlusIcon,
	PlusIcon,
	ScanTextIcon,
} from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useDeferredValue, useMemo, useState } from "react";
import { usePublishMargaretContext } from "@/hooks/use-publish-margaret-context";

const formatDateTime = (value: string) => new Date(value).toLocaleString();

const templateStatusVariant = (status: Template["status"]) => {
	switch (status) {
		case "approved":
			return "secondary";
		case "rejected":
			return "destructive";
		default:
			return "outline";
	}
};

const categoryFilters = [
	{ label: "All", value: "all" },
	{ label: "Marketing", value: "marketing" },
	{ label: "Utility", value: "utility" },
	{ label: "Auth", value: "authentication" },
] as const;

type CategoryFilter = (typeof categoryFilters)[number]["value"];

interface SeedResult {
	readonly name: string;
	readonly language: string;
	readonly category: string;
	readonly status: "submitted" | "error" | "skipped";
	readonly metaTemplateId?: string;
	readonly error?: string;
}

interface SeedResponse {
	readonly total?: number;
	readonly submitted?: number;
	readonly errored?: number;
	readonly results?: readonly SeedResult[];
	readonly error?: string;
	readonly message?: string;
}

export const TemplatesWorkspace = ({
	initialTemplates,
	canSeedStarterPack = false,
}: {
	initialTemplates: Template[];
	canSeedStarterPack?: boolean;
}) => {
	const router = useRouter();
	const [query, setQuery] = useState("");
	const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>("all");
	const [selectedId, setSelectedId] = useState(initialTemplates[0]?.id ?? "");
	const [copiedTemplate, setCopiedTemplate] = useState<string | null>(null);
	const [seeding, setSeeding] = useState(false);
	const [starterSeeding, setStarterSeeding] = useState(false);
	const [starterResults, setStarterResults] = useState<SeedResponse | null>(
		null,
	);
	const deferredQuery = useDeferredValue(query);

	const loadSampleTemplate = async () => {
		setSeeding(true);
		try {
			await fetch("/api/samples/template", { method: "POST" });
			router.refresh();
		} finally {
			setSeeding(false);
		}
	};

	const seedStarterPack = async () => {
		setStarterSeeding(true);
		setStarterResults(null);
		try {
			const res = await fetch("/api/templates/seed-starter-pack", {
				method: "POST",
			});
			const json = (await res.json().catch(() => ({}))) as SeedResponse;
			setStarterResults(json);
			if (res.ok) {
				router.refresh();
			}
		} catch (err) {
			setStarterResults({
				error: "network_error",
				message: err instanceof Error ? err.message : String(err),
			});
		} finally {
			setStarterSeeding(false);
		}
	};

	const filteredTemplates = useMemo(() => {
		const normalizedQuery = deferredQuery.trim().toLowerCase();

		return initialTemplates.filter((template) => {
			if (categoryFilter !== "all" && template.category !== categoryFilter) {
				return false;
			}

			if (!normalizedQuery) {
				return true;
			}

			return [
				template.name,
				template.category,
				template.locale,
				template.preview,
				...template.variables,
			]
				.join(" ")
				.toLowerCase()
				.includes(normalizedQuery);
		});
	}, [categoryFilter, deferredQuery, initialTemplates]);

	const selectedTemplate =
		filteredTemplates.find((template) => template.id === selectedId) ??
		filteredTemplates[0] ??
		null;

	// BORD-326: Publish template-editor context (the listing page is the
	// closest we have to an editor entry point — the selected template is
	// Margaret's working draft).
	usePublishMargaretContext({
		kind: "template-editor",
		templateId: selectedTemplate?.id,
		draft: selectedTemplate
			? {
					name: selectedTemplate.name,
					category: selectedTemplate.category,
					language: selectedTemplate.locale,
					body: selectedTemplate.preview,
				}
			: {},
	});

	const approvedCount = initialTemplates.filter(
		({ status }) => status === "approved",
	).length;
	const localeCount = new Set(initialTemplates.map(({ locale }) => locale))
		.size;
	const latestSync =
		initialTemplates
			.map(({ lastSyncedAt }) => lastSyncedAt)
			.sort((left, right) => Date.parse(right) - Date.parse(left))[0] ?? null;

	const copyTemplateName = async () => {
		if (!selectedTemplate) {
			return;
		}

		await navigator.clipboard.writeText(selectedTemplate.name);
		setCopiedTemplate(selectedTemplate.id);
		window.setTimeout(() => setCopiedTemplate(null), 1500);
	};

	return (
		<div className="grid gap-6 xl:grid-cols-[minmax(0,1.8fr)_420px]">
			<div className="flex flex-col gap-6">
				<div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
					<Card className="border-border/70">
						<CardHeader className="gap-2">
							<CardDescription>Approved templates</CardDescription>
							<CardTitle className="text-2xl font-semibold tracking-tight">
								{approvedCount}
							</CardTitle>
						</CardHeader>
						<CardContent className="text-sm text-muted-foreground">
							Provider-safe sends can only use mirrored approved revisions.
						</CardContent>
					</Card>
					<Card className="border-border/70">
						<CardHeader className="gap-2">
							<CardDescription>Locale coverage</CardDescription>
							<CardTitle className="text-2xl font-semibold tracking-tight">
								{localeCount}
							</CardTitle>
						</CardHeader>
						<CardContent className="text-sm text-muted-foreground">
							Distinct locales currently represented in the local mirror.
						</CardContent>
					</Card>
					<Card className="border-border/70">
						<CardHeader className="gap-2">
							<CardDescription>Variables tracked</CardDescription>
							<CardTitle className="text-2xl font-semibold tracking-tight">
								{initialTemplates.reduce(
									($total, { variables }) => $total + variables.length,
									0,
								)}
							</CardTitle>
						</CardHeader>
						<CardContent className="text-sm text-muted-foreground">
							Placeholders validated before sends are queued.
						</CardContent>
					</Card>
					<Card className="border-border/70">
						<CardHeader className="gap-2">
							<CardDescription>Last mirrored</CardDescription>
							<CardTitle className="text-lg font-semibold tracking-tight">
								{latestSync ? formatDateTime(latestSync) : "Not synced"}
							</CardTitle>
						</CardHeader>
						<CardContent className="text-sm text-muted-foreground">
							Template metadata should stay current with provider revisions.
						</CardContent>
					</Card>
				</div>

				<Card className="border-border/70">
					<CardHeader className="gap-4">
						<div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
							<div className="flex flex-col gap-1">
								<CardTitle>Template registry</CardTitle>
								<CardDescription>
									Inspect mirrored templates by category, locale, and variable
									footprint before they are used in inbox, campaigns, or
									journeys.
								</CardDescription>
							</div>
							<div className="flex items-center gap-3">
								<Input
									className="w-full lg:max-w-sm"
									onChange={(event) => setQuery(event.target.value)}
									placeholder="Search names, locales, previews, or variables"
									value={query}
								/>
								{canSeedStarterPack ? (
									<Button
										disabled={starterSeeding}
										onClick={() => void seedStarterPack()}
										size="sm"
										variant="outline"
									>
										<PackagePlusIcon data-icon="inline-start" />
										{starterSeeding
											? "Seeding…"
											: "Seed GB Viaggi starter pack"}
									</Button>
								) : null}
								<Button asChild size="sm">
									<Link href={"/templates/new" as Route}>
										<PlusIcon data-icon="inline-start" />
										New template
									</Link>
								</Button>
							</div>
						</div>
						<Tabs
							onValueChange={(value) =>
								setCategoryFilter(value as CategoryFilter)
							}
							value={categoryFilter}
						>
							<TabsList>
								{categoryFilters.map((filter) => (
									<TabsTrigger key={filter.value} value={filter.value}>
										{filter.label}
									</TabsTrigger>
								))}
							</TabsList>
						</Tabs>
					</CardHeader>
					<CardContent>
						{filteredTemplates.length === 0 ? (
							initialTemplates.length === 0 ? (
								<EmptyState
									icon={ScanTextIcon}
									title="No templates yet"
									description="Load a sample template to see how it works, or create your first template from scratch."
									action={{
										label: seeding ? "Loading…" : "Load sample template",
										onClick: () => void loadSampleTemplate(),
									}}
								/>
							) : (
								<EmptyState
									icon={ScanTextIcon}
									title="No mirrored templates match"
									description="Widen the category or search criteria to inspect another template revision."
								/>
							)
						) : (
							<Table>
								<TableHeader>
									<TableRow>
										<TableHead>Template</TableHead>
										<TableHead>Category</TableHead>
										<TableHead>Status</TableHead>
										<TableHead>Locale</TableHead>
										<TableHead>Variables</TableHead>
										<TableHead>Synced</TableHead>
									</TableRow>
								</TableHeader>
								<TableBody>
									{filteredTemplates.map((template) => (
										<TableRow
											className="cursor-pointer"
											data-state={
												selectedTemplate?.id === template.id
													? "selected"
													: undefined
											}
											key={template.id}
											onClick={() => setSelectedId(template.id)}
										>
											<TableCell>
												<div className="flex flex-col gap-1">
													<Link
														className="font-medium hover:underline"
														href={`/templates/${template.id}/edit` as Route}
													>
														{template.name}
													</Link>
													<div className="text-xs text-muted-foreground">
														{template.preview}
													</div>
												</div>
											</TableCell>
											<TableCell className="capitalize">
												{template.category}
											</TableCell>
											<TableCell>
												<Badge variant={templateStatusVariant(template.status)}>
													{template.status}
												</Badge>
											</TableCell>
											<TableCell>{template.locale}</TableCell>
											<TableCell>{template.variables.length}</TableCell>
											<TableCell>
												{formatDateTime(template.lastSyncedAt)}
											</TableCell>
										</TableRow>
									))}
								</TableBody>
							</Table>
						)}
					</CardContent>
				</Card>

				{starterResults ? (
					<Card className="border-border/70">
						<CardHeader className="gap-2">
							<CardTitle>Starter pack submission</CardTitle>
							<CardDescription>
								{starterResults.error
									? `Failed: ${starterResults.message ?? starterResults.error}`
									: `Submitted ${starterResults.submitted ?? 0} of ${
											starterResults.total ?? 0
										} template variants to Meta${
											starterResults.errored && starterResults.errored > 0
												? ` — ${starterResults.errored} failed`
												: ""
										}. Approval typically takes 5–60 minutes.`}
							</CardDescription>
						</CardHeader>
						{starterResults.results && starterResults.results.length > 0 ? (
							<CardContent>
								<Table>
									<TableHeader>
										<TableRow>
											<TableHead>Name</TableHead>
											<TableHead>Lang</TableHead>
											<TableHead>Category</TableHead>
											<TableHead>Status</TableHead>
											<TableHead>Detail</TableHead>
										</TableRow>
									</TableHeader>
									<TableBody>
										{starterResults.results.map((r) => (
											<TableRow key={`${r.name}-${r.language}`}>
												<TableCell className="font-mono text-xs">
													{r.name}
												</TableCell>
												<TableCell className="uppercase">
													{r.language}
												</TableCell>
												<TableCell className="capitalize">
													{r.category.toLowerCase()}
												</TableCell>
												<TableCell>
													<Badge
														variant={
															r.status === "submitted"
																? "secondary"
																: r.status === "error"
																	? "destructive"
																	: "outline"
														}
													>
														{r.status}
													</Badge>
												</TableCell>
												<TableCell className="text-xs text-muted-foreground">
													{r.error ?? r.metaTemplateId ?? "—"}
												</TableCell>
											</TableRow>
										))}
									</TableBody>
								</Table>
							</CardContent>
						) : null}
					</Card>
				) : null}
			</div>

			<Card className="border-border/70">
				<CardHeader className="gap-4">
					<div className="flex items-start justify-between gap-3">
						<div className="flex flex-col gap-1">
							<CardDescription>Selected template</CardDescription>
							<CardTitle>
								{selectedTemplate?.name ?? "No template selected"}
							</CardTitle>
						</div>
						{selectedTemplate ? (
							<Badge variant={templateStatusVariant(selectedTemplate.status)}>
								{selectedTemplate.status}
							</Badge>
						) : null}
					</div>
					{selectedTemplate ? (
						<div className="flex flex-wrap gap-2">
							<Button onClick={() => void copyTemplateName()} size="sm">
								<CopyIcon data-icon="inline-start" />
								{copiedTemplate === selectedTemplate.id
									? "Copied"
									: "Copy name"}
							</Button>
							<Button size="sm" variant="outline">
								<Globe2Icon data-icon="inline-start" />
								{selectedTemplate.locale}
							</Button>
						</div>
					) : null}
				</CardHeader>
				<CardContent>
					{selectedTemplate ? (
						<div className="flex flex-col gap-6">
							<div className="rounded-xl border border-border/70 bg-muted/20 p-4">
								<div className="text-xs uppercase tracking-[0.28em] text-muted-foreground">
									Preview
								</div>
								<p className="mt-3 text-sm leading-6 text-foreground">
									{selectedTemplate.preview}
								</p>
							</div>

							<div className="grid gap-3 sm:grid-cols-2">
								<div className="rounded-xl border border-border/70 p-4">
									<div className="text-xs uppercase tracking-[0.28em] text-muted-foreground">
										Category
									</div>
									<div className="mt-2 text-xl font-semibold capitalize">
										{selectedTemplate.category}
									</div>
								</div>
								<div className="rounded-xl border border-border/70 p-4">
									<div className="text-xs uppercase tracking-[0.28em] text-muted-foreground">
										Last synced
									</div>
									<div className="mt-2 text-base font-semibold">
										{formatDateTime(selectedTemplate.lastSyncedAt)}
									</div>
								</div>
							</div>

							<div className="flex flex-col gap-3">
								<div className="text-sm font-medium">Variables</div>
								<div className="flex flex-wrap gap-2">
									{selectedTemplate.variables.length > 0 ? (
										selectedTemplate.variables.map((variable) => (
											<Badge key={variable} variant="outline">
												{variable}
											</Badge>
										))
									) : (
										<Badge variant="outline">No variables</Badge>
									)}
								</div>
							</div>

							<Separator />

							<div className="flex flex-col gap-3 text-sm text-muted-foreground">
								<div className="flex items-start gap-2">
									<CheckCheckIcon className="mt-0.5 size-4 text-foreground" />
									<span>
										Use the mirrored name and variable contract when queueing a
										send. This surface should stay aligned to the provider copy.
									</span>
								</div>
								<div className="flex items-start gap-2">
									<CheckCheckIcon className="mt-0.5 size-4 text-foreground" />
									<span>
										Locale and category are part of the runtime safety checks
										for campaign and journey execution.
									</span>
								</div>
							</div>
						</div>
					) : (
						<EmptyState
							className="min-h-[420px]"
							icon={ScanTextIcon}
							title="No template selected"
							description="Select a template from the registry to inspect its mirrored contract, variables, and preview text."
						/>
					)}
				</CardContent>
			</Card>
		</div>
	);
};
