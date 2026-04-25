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
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@repo/design-system/components/ui/table";
import type { Template } from "@repo/domain";
import {
	FileTextIcon,
	MegaphoneIcon,
	PackagePlusIcon,
	PencilIcon,
	PlusIcon,
	RefreshCwIcon,
	ScanTextIcon,
	ShieldCheckIcon,
} from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useDeferredValue, useMemo, useState } from "react";
import { FilterTabs } from "@/components/ui/filter-tabs";
import { usePublishMargaretContext } from "@/hooks/use-publish-margaret-context";
import { TemplateSubnav } from "@/components/templates/template-subnav";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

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

export interface TemplateStats {
	total: number;
	approved: number;
	pending: number;
	marketing: number;
	utilityAndAuth: number;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// Render dates in a hydration-safe format — toLocaleString() varies between
// server (UTC) and client (user locale/timezone) causing React #418 mismatches.
// Using a fixed ISO-derived format avoids this entirely.
const formatDateTime = (value: string): string => {
	const d = new Date(value);
	if (Number.isNaN(d.getTime())) return "—";
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
};

const statusDotClass = (status: Template["status"]): string => {
	switch (status) {
		case "approved":
			return "bg-emerald-500";
		case "pending":
			return "bg-amber-400";
		case "rejected":
			return "bg-red-500";
		default:
			return "bg-muted-foreground";
	}
};

const CategoryIcon = ({ category }: { category: Template["category"] }) => {
	switch (category) {
		case "marketing":
			return <MegaphoneIcon className="size-4 text-muted-foreground" />;
		case "authentication":
			return <ShieldCheckIcon className="size-4 text-muted-foreground" />;
		default:
			return <FileTextIcon className="size-4 text-muted-foreground" />;
	}
};

// ---------------------------------------------------------------------------
// Stat card
// ---------------------------------------------------------------------------

interface StatCardProps {
	label: string;
	count: number;
	dotClass?: string;
}

const StatCard = ({ label, count, dotClass }: StatCardProps) => (
	<div className="rounded-xl border border-border/70 p-4">
		<div className="flex items-center gap-2">
			{dotClass ? (
				<span className={`size-2 rounded-full ${dotClass}`} />
			) : null}
			<span className="text-xs text-muted-foreground">{label}</span>
		</div>
		<div className="mt-2 text-2xl font-semibold tracking-tight">{count}</div>
	</div>
);

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

export const TemplatesWorkspace = ({
	initialTemplates,
	canSeedStarterPack = false,
	stats,
}: {
	initialTemplates: Template[];
	canSeedStarterPack?: boolean;
	stats: TemplateStats;
}) => {
	const router = useRouter();
	const [query, setQuery] = useState("");
	const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>("all");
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

	// BORD-326: Publish template-editor context to Margaret.
	const firstTemplate = filteredTemplates[0] ?? null;
	usePublishMargaretContext({
		kind: "template-editor",
		templateId: firstTemplate?.id,
		draft: firstTemplate
			? {
					name: firstTemplate.name,
					category: firstTemplate.category,
					language: firstTemplate.locale,
					body: firstTemplate.preview,
				}
			: {},
	});

	return (
		<div className="flex flex-col gap-6">
			{/* Sub-navigation */}
			<TemplateSubnav />

			{/* Stat cards */}
			<div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
				<StatCard label="Total" count={stats.total} />
				<StatCard
					label="Approved"
					count={stats.approved}
					dotClass="bg-emerald-500"
				/>
				<StatCard
					label="Pending"
					count={stats.pending}
					dotClass="bg-amber-400"
				/>
				<StatCard label="Marketing" count={stats.marketing} />
				<StatCard label="Utility + Auth" count={stats.utilityAndAuth} />
			</div>

			{/* Table section */}
			<section className="flex flex-col gap-4">
				{/* Toolbar */}
				<div className="flex flex-wrap items-center justify-between gap-3">
					<div className="flex items-center gap-2">
						<FilterTabs
							ariaLabel="Category filter"
							onChange={(value) => setCategoryFilter(value as CategoryFilter)}
							options={categoryFilters}
							value={categoryFilter}
						/>
					</div>
					<div className="flex flex-wrap items-center gap-2">
						<Input
							className="w-full lg:max-w-xs"
							onChange={(event) => setQuery(event.target.value)}
							placeholder="Search names, locales, previews…"
							value={query}
						/>
						{/* Sync from Meta — no sync route exists yet, disabled as "coming soon" */}
						<Button disabled size="sm" title="Coming soon" variant="outline">
							<RefreshCwIcon className="size-4" />
							Sync from Meta
						</Button>
						{canSeedStarterPack ? (
							<Button
								disabled={starterSeeding}
								onClick={() => void seedStarterPack()}
								size="sm"
								variant="outline"
							>
								<PackagePlusIcon className="size-4" />
								{starterSeeding ? "Seeding…" : "Seed GB Viaggi starter pack"}
							</Button>
						) : null}
						<Button asChild size="sm">
							<Link href={"/templates/new" as Route}>
								<PlusIcon className="size-4" />
								New template
							</Link>
						</Button>
					</div>
				</div>

				{/* Table */}
				<div className="rounded-xl border border-border/70">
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
									<TableHead>Preview</TableHead>
									<TableHead>Synced</TableHead>
									<TableHead className="w-12" />
								</TableRow>
							</TableHeader>
							<TableBody>
								{filteredTemplates.map((template) => (
									<TableRow key={template.id}>
										<TableCell>
											<Link
												className="font-medium hover:underline"
												href={`/templates/${template.id}/edit` as Route}
											>
												{template.name}
											</Link>
										</TableCell>
										<TableCell>
											<div className="flex items-center gap-1.5 capitalize">
												<CategoryIcon category={template.category} />
												{template.category}
											</div>
										</TableCell>
										<TableCell>
											<div className="flex items-center gap-1.5">
												<span
													className={`size-2 rounded-full ${statusDotClass(template.status)}`}
												/>
												<span className="text-xs capitalize">
													{template.status}
												</span>
											</div>
										</TableCell>
										<TableCell>{template.locale}</TableCell>
										<TableCell>{template.variables.length}</TableCell>
										<TableCell
											className="max-w-[240px] truncate text-xs text-muted-foreground"
											title={template.preview}
										>
											{template.preview.length > 60
												? `${template.preview.slice(0, 60)}…`
												: template.preview}
										</TableCell>
										<TableCell className="text-xs text-muted-foreground">
											{formatDateTime(template.lastSyncedAt)}
										</TableCell>
										<TableCell>
											<Button asChild size="sm" variant="ghost">
												<Link
													href={`/templates/${template.id}/edit` as Route}
													title="Edit template"
												>
													<PencilIcon className="size-4" />
												</Link>
											</Button>
										</TableCell>
									</TableRow>
								))}
							</TableBody>
						</Table>
					)}
				</div>
			</section>

			{/* Starter pack results */}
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
											<TableCell className="uppercase">{r.language}</TableCell>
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
	);
};
