"use client";

import type { WhatsappFlowSummary } from "@repo/database";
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
import { Label } from "@repo/design-system/components/ui/label";
import { Textarea } from "@repo/design-system/components/ui/textarea";
import {
	AlertCircle,
	CheckCircle2,
	ExternalLink,
	Loader2,
	Plus,
} from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";

type WhatsappFlowRegistryProps = {
	readonly initialFlows: readonly WhatsappFlowSummary[];
	readonly starterFlowJson: string;
	readonly publishSyncAvailable: boolean;
};

type CreateState = {
	readonly name: string;
	readonly slug: string;
	readonly flowJson: string;
};

const defaultCreateState = (starterFlowJson: string): CreateState => ({
	name: "Futura quote interest",
	slug: "futura_quote_interest",
	flowJson: starterFlowJson,
});

const statusVariant = (status: string) => {
	if (status === "published") return "secondary" as const;
	if (["failed", "blocked", "throttled"].includes(status))
		return "destructive" as const;
	return "outline" as const;
};

const formatDate = (value: string | null) => {
	if (!value) return "—";
	return new Intl.DateTimeFormat(undefined, {
		dateStyle: "medium",
		timeStyle: "short",
	}).format(new Date(value));
};

const parseFlowJson = (value: string) => {
	try {
		return { ok: true as const, value: JSON.parse(value) as unknown };
	} catch {
		return { ok: false as const, error: "Flow JSON must be valid JSON." };
	}
};

export const WhatsappFlowsWorkspace = ({
	initialFlows,
	starterFlowJson,
	publishSyncAvailable,
}: WhatsappFlowRegistryProps) => {
	const [flows, setFlows] =
		useState<readonly WhatsappFlowSummary[]>(initialFlows);
	const [createState, setCreateState] = useState<CreateState>(() =>
		defaultCreateState(starterFlowJson),
	);
	const [creating, setCreating] = useState(false);
	const [validatingId, setValidatingId] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);

	const stats = useMemo(
		() => ({
			total: flows.length,
			published: flows.filter((flow) => flow.localStatus === "published")
				.length,
			issues: flows.reduce(
				(total, flow) => total + flow.validationIssueCount,
				0,
			),
		}),
		[flows],
	);

	const refreshFlows = async () => {
		const response = await fetch("/api/whatsapp-flows");
		if (!response.ok) throw new Error("refresh_failed");
		const body = (await response.json()) as { flows: WhatsappFlowSummary[] };
		setFlows(body.flows);
	};

	const createFlow = async () => {
		setError(null);
		const parsed = parseFlowJson(createState.flowJson);
		if (!parsed.ok) {
			setError(parsed.error);
			return;
		}
		setCreating(true);
		try {
			const response = await fetch("/api/whatsapp-flows", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					name: createState.name,
					slug: createState.slug,
					flowJson: parsed.value,
					flowJsonVersion: "7.3",
					dataApiVersion: "4.0",
					categories: ["LEAD_GENERATION"],
				}),
			});
			if (!response.ok) {
				const body = (await response.json().catch(() => ({}))) as {
					message?: string;
					error?: string;
				};
				throw new Error(body.message ?? body.error ?? "create_failed");
			}
			await refreshFlows();
			toast.success("Flow draft created");
		} catch (caught) {
			setError(
				caught instanceof Error ? caught.message : "Unable to create flow",
			);
		} finally {
			setCreating(false);
		}
	};

	const validateFlow = async (flowId: string) => {
		setError(null);
		setValidatingId(flowId);
		try {
			const response = await fetch(`/api/whatsapp-flows/${flowId}/validate`, {
				method: "POST",
			});
			if (!response.ok) {
				throw new Error("validate_failed");
			}
			const body = (await response.json()) as {
				result: { ok: boolean; issues: readonly unknown[] };
			};
			await refreshFlows();
			toast.success(
				body.result.ok
					? "Flow JSON is valid"
					: `Validation found ${body.result.issues.length} issue(s)`,
			);
		} catch (caught) {
			setError(
				caught instanceof Error ? caught.message : "Unable to validate flow",
			);
		} finally {
			setValidatingId(null);
		}
	};

	return (
		<div className="space-y-6">
			<Card className="border-amber-200 bg-amber-50/70 dark:border-amber-900 dark:bg-amber-950/30">
				<CardHeader>
					<CardTitle className="flex items-center gap-2 text-amber-950 dark:text-amber-100">
						<AlertCircle className="h-5 w-5" /> WhatsApp Flows runtime registry
					</CardTitle>
					<CardDescription className="text-amber-900 dark:text-amber-200">
						This page manages local Flow records used by journey/campaign
						runtime sends. It is not the full visual Flow builder. Publish and
						sync actions are disabled until Meta lifecycle wrappers are
						available in this branch.
					</CardDescription>
				</CardHeader>
			</Card>

			<div className="grid gap-4 md:grid-cols-3">
				<Card>
					<CardHeader className="pb-2">
						<CardDescription>Total flows</CardDescription>
						<CardTitle>{stats.total}</CardTitle>
					</CardHeader>
				</Card>
				<Card>
					<CardHeader className="pb-2">
						<CardDescription>Published locally</CardDescription>
						<CardTitle>{stats.published}</CardTitle>
					</CardHeader>
				</Card>
				<Card>
					<CardHeader className="pb-2">
						<CardDescription>Validation issues</CardDescription>
						<CardTitle>{stats.issues}</CardTitle>
					</CardHeader>
				</Card>
			</div>

			<Card>
				<CardHeader>
					<CardTitle>Create/import Futura starter draft</CardTitle>
					<CardDescription>
						Creates a local draft from the repo starter JSON. Workspace is
						resolved on the server; no workspace ID is accepted from the
						browser.
					</CardDescription>
				</CardHeader>
				<CardContent className="space-y-4">
					<div className="grid gap-4 md:grid-cols-2">
						<div className="space-y-2">
							<Label htmlFor="flow-name">Name</Label>
							<Input
								id="flow-name"
								value={createState.name}
								onChange={(event) =>
									setCreateState((current) => ({
										...current,
										name: event.target.value,
									}))
								}
							/>
						</div>
						<div className="space-y-2">
							<Label htmlFor="flow-slug">Slug</Label>
							<Input
								id="flow-slug"
								value={createState.slug}
								onChange={(event) =>
									setCreateState((current) => ({
										...current,
										slug: event.target.value,
									}))
								}
							/>
						</div>
					</div>
					<div className="space-y-2">
						<Label htmlFor="flow-json">Flow JSON</Label>
						<Textarea
							className="min-h-56 font-mono text-xs"
							id="flow-json"
							value={createState.flowJson}
							onChange={(event) =>
								setCreateState((current) => ({
									...current,
									flowJson: event.target.value,
								}))
							}
						/>
					</div>
					{error ? <p className="text-destructive text-sm">{error}</p> : null}
					<Button onClick={createFlow} disabled={creating}>
						{creating ? (
							<Loader2 className="mr-2 h-4 w-4 animate-spin" />
						) : (
							<Plus className="mr-2 h-4 w-4" />
						)}
						Create draft
					</Button>
				</CardContent>
			</Card>

			<Card>
				<CardHeader>
					<CardTitle>Registry</CardTitle>
					<CardDescription>
						Local status, Meta linkage, preview URL, and local validation state
						for WhatsApp Flows.
					</CardDescription>
				</CardHeader>
				<CardContent>
					{flows.length === 0 ? (
						<div className="rounded-lg border border-dashed p-8 text-center text-muted-foreground">
							No WhatsApp Flows yet. Create the Futura starter draft above to
							seed the runtime registry.
						</div>
					) : (
						<div className="overflow-x-auto">
							<table className="w-full min-w-[900px] text-left text-sm">
								<thead className="border-b text-muted-foreground">
									<tr>
										<th className="py-3 pr-4 font-medium">Flow</th>
										<th className="py-3 pr-4 font-medium">Status</th>
										<th className="py-3 pr-4 font-medium">Meta ID</th>
										<th className="py-3 pr-4 font-medium">Issues</th>
										<th className="py-3 pr-4 font-medium">Preview</th>
										<th className="py-3 pr-4 font-medium">Updated</th>
										<th className="py-3 pr-4 font-medium">Actions</th>
									</tr>
								</thead>
								<tbody className="divide-y">
									{flows.map((flow) => (
										<tr key={flow.id}>
											<td className="py-3 pr-4">
												<div className="font-medium">{flow.name}</div>
												<div className="text-muted-foreground text-xs">
													{flow.slug}
												</div>
											</td>
											<td className="py-3 pr-4">
												<div className="flex flex-wrap gap-2">
													<Badge variant={statusVariant(flow.localStatus)}>
														local {flow.localStatus}
													</Badge>
													<Badge variant={statusVariant(flow.metaStatus)}>
														meta {flow.metaStatus}
													</Badge>
												</div>
											</td>
											<td className="py-3 pr-4 font-mono text-xs">
												{flow.metaFlowId ?? "—"}
											</td>
											<td className="py-3 pr-4">
												{flow.validationIssueCount === 0 ? (
													<span className="inline-flex items-center gap-1 text-emerald-600">
														<CheckCircle2 className="h-4 w-4" /> 0
													</span>
												) : (
													<span className="text-destructive">
														{flow.validationIssueCount}
													</span>
												)}
											</td>
											<td className="py-3 pr-4">
												{flow.previewUrl ? (
													<a
														className="inline-flex items-center gap-1 text-primary underline-offset-4 hover:underline"
														href={flow.previewUrl}
														rel="noreferrer"
														target="_blank"
													>
														Open <ExternalLink className="h-3 w-3" />
													</a>
												) : (
													"—"
												)}
											</td>
											<td className="py-3 pr-4 text-muted-foreground text-xs">
												{formatDate(flow.updatedAt)}
											</td>
											<td className="space-x-2 py-3 pr-4">
												<Button
													size="sm"
													variant="outline"
													onClick={() => validateFlow(flow.id)}
													disabled={validatingId === flow.id}
												>
													{validatingId === flow.id ? (
														<Loader2 className="mr-2 h-4 w-4 animate-spin" />
													) : null}
													Validate
												</Button>
												<Button
													size="sm"
													variant="outline"
													disabled={!publishSyncAvailable}
													title="Publish/sync coming next"
												>
													Publish
												</Button>
											</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					)}
					<div className="mt-4 text-muted-foreground text-xs">
						Publish/sync coming next: the database package in this branch does
						not export Meta publish or sync wrappers, so this UI intentionally
						avoids broken actions.
					</div>
				</CardContent>
			</Card>
		</div>
	);
};
