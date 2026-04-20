"use client";

import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@repo/design-system/components/ui/alert-dialog";
import { Button } from "@repo/design-system/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@repo/design-system/components/ui/dialog";
import { Input } from "@repo/design-system/components/ui/input";
import { Label } from "@repo/design-system/components/ui/label";
import { Switch } from "@repo/design-system/components/ui/switch";
import {
	AlertTriangleIcon,
	ClockIcon,
	PlusIcon,
	ShieldCheckIcon,
	Trash2Icon,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";

// ─── BORD-139: SLA settings — policy management + metrics dashboard ───

interface SLAPolicy {
	id: string;
	name: string;
	first_response_minutes: number;
	next_response_minutes: number;
	resolution_hours: number;
	is_default: boolean;
	created_at: string;
}

interface SLAMetricsData {
	totalActive: number;
	breached: number;
	withinTarget: number;
	breachRate: number;
}

interface SLASettingsProps {
	workspaceId: string;
}

export const SLASettings = ({
	workspaceId: _workspaceId,
}: SLASettingsProps) => {
	const [policies, setPolicies] = useState<readonly SLAPolicy[]>([]);
	const [metrics, setMetrics] = useState<SLAMetricsData | null>(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);

	// Dialog state
	const [dialogOpen, setDialogOpen] = useState(false);
	const [editingPolicy, setEditingPolicy] = useState<SLAPolicy | null>(null);
	const [formName, setFormName] = useState("");
	const [formFirstResponse, setFormFirstResponse] = useState("60");
	const [formNextResponse, setFormNextResponse] = useState("120");
	const [formResolutionHours, setFormResolutionHours] = useState("24");
	const [formIsDefault, setFormIsDefault] = useState(false);
	const [saving, setSaving] = useState(false);
	const [formError, setFormError] = useState<string | null>(null);

	// Delete confirmation
	const [deleteTarget, setDeleteTarget] = useState<SLAPolicy | null>(null);
	const [deleting, setDeleting] = useState(false);

	const fetchData = useCallback(async () => {
		try {
			const res = await fetch("/api/sla?include=metrics,breached");
			if (!res.ok) throw new Error("Failed to load");
			const data = (await res.json()) as {
				policies?: SLAPolicy[];
				metrics?: SLAMetricsData;
			};
			setPolicies(data.policies ?? []);
			setMetrics(data.metrics ?? null);
		} catch {
			setError("Failed to load SLA policies");
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		void fetchData();
	}, [fetchData]);

	const openCreateDialog = () => {
		setEditingPolicy(null);
		setFormName("");
		setFormFirstResponse("60");
		setFormNextResponse("120");
		setFormResolutionHours("24");
		setFormIsDefault(false);
		setFormError(null);
		setDialogOpen(true);
	};

	const openEditDialog = (policy: SLAPolicy) => {
		setEditingPolicy(policy);
		setFormName(policy.name);
		setFormFirstResponse(String(policy.first_response_minutes));
		setFormNextResponse(String(policy.next_response_minutes));
		setFormResolutionHours(String(policy.resolution_hours));
		setFormIsDefault(policy.is_default);
		setFormError(null);
		setDialogOpen(true);
	};

	const handleSave = async () => {
		setFormError(null);
		if (!formName.trim()) {
			setFormError("Name is required");
			return;
		}
		setSaving(true);
		try {
			const res = await fetch("/api/sla", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					action: "create",
					name: formName.trim(),
					first_response_minutes: Number(formFirstResponse) || 60,
					next_response_minutes: Number(formNextResponse) || 120,
					resolution_hours: Number(formResolutionHours) || 24,
					is_default: formIsDefault,
				}),
			});
			if (!res.ok) {
				const data = (await res.json()) as { error?: string };
				throw new Error(data.error ?? "Save failed");
			}
			setDialogOpen(false);
			await fetchData();
		} catch (err) {
			setFormError(
				err instanceof Error ? err.message : "Failed to save policy",
			);
		} finally {
			setSaving(false);
		}
	};

	const handleDelete = async () => {
		if (!deleteTarget) return;
		setDeleting(true);
		try {
			const res = await fetch("/api/sla", {
				method: "DELETE",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ id: deleteTarget.id }),
			});
			if (!res.ok) throw new Error("Delete failed");
			setDeleteTarget(null);
			await fetchData();
		} catch {
			setError("Failed to delete policy");
		} finally {
			setDeleting(false);
		}
	};

	if (loading) {
		return (
			<div className="space-y-4">
				<div className="flex items-center justify-between">
					<h3 className="text-lg font-semibold">SLA Policies</h3>
				</div>
				<p className="text-sm text-muted-foreground">Loading…</p>
			</div>
		);
	}

	return (
		<div className="space-y-6">
			{/* Metrics Dashboard */}
			{metrics && (
				<div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
					<div className="rounded-lg border border-border/70 p-3 space-y-1">
						<div className="flex items-center gap-1.5 text-xs text-muted-foreground">
							<ClockIcon className="size-3.5" />
							Active
						</div>
						<div className="text-2xl font-semibold">{metrics.totalActive}</div>
					</div>
					<div className="rounded-lg border border-border/70 p-3 space-y-1">
						<div className="flex items-center gap-1.5 text-xs text-muted-foreground">
							<ShieldCheckIcon className="size-3.5" />
							Within Target
						</div>
						<div className="text-2xl font-semibold text-emerald-600">
							{metrics.withinTarget}
						</div>
					</div>
					<div className="rounded-lg border border-border/70 p-3 space-y-1">
						<div className="flex items-center gap-1.5 text-xs text-muted-foreground">
							<AlertTriangleIcon className="size-3.5" />
							Breached
						</div>
						<div className="text-2xl font-semibold text-red-600">
							{metrics.breached}
						</div>
					</div>
					<div className="rounded-lg border border-border/70 p-3 space-y-1">
						<div className="flex items-center gap-1.5 text-xs text-muted-foreground">
							<AlertTriangleIcon className="size-3.5" />
							Breach Rate
						</div>
						<div className="text-2xl font-semibold">
							{(metrics.breachRate * 100).toFixed(1)}%
						</div>
					</div>
				</div>
			)}

			{/* Policy List */}
			<div className="space-y-4">
				<div className="flex items-center justify-between">
					<h3 className="text-lg font-semibold">SLA Policies</h3>
					<Button size="sm" className="gap-1.5" onClick={openCreateDialog}>
						<PlusIcon className="size-4" />
						Add Policy
					</Button>
				</div>

				{error && (
					<div className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">
						{error}
					</div>
				)}

				{policies.length === 0 ? (
					<p className="text-sm text-muted-foreground">
						No SLA policies yet. Create one to start tracking response times.
					</p>
				) : (
					<div className="space-y-2">
						{policies.map((policy) => (
							<div
								key={policy.id}
								className="flex items-start justify-between gap-3 rounded-lg border border-border/70 p-3"
							>
								<div className="min-w-0 flex-1 space-y-1">
									<div className="flex items-center gap-2">
										<span className="font-medium text-sm">{policy.name}</span>
										{policy.is_default && (
											<span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-400">
												DEFAULT
											</span>
										)}
									</div>
									<div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
										<span>
											First response: {policy.first_response_minutes}m
										</span>
										<span>Next response: {policy.next_response_minutes}m</span>
										<span>Resolution: {policy.resolution_hours}h</span>
									</div>
								</div>
								<div className="flex items-center gap-1 shrink-0">
									<Button
										size="icon"
										variant="ghost"
										className="size-8"
										onClick={() => openEditDialog(policy)}
										title="Edit"
									>
										<Trash2Icon className="size-3.5" />
									</Button>
									<Button
										size="icon"
										variant="ghost"
										className="size-8 text-destructive"
										onClick={() => setDeleteTarget(policy)}
										title="Delete"
									>
										<Trash2Icon className="size-3.5" />
									</Button>
								</div>
							</div>
						))}
					</div>
				)}
			</div>

			{/* Add / Edit Dialog */}
			<Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
				<DialogContent className="sm:max-w-lg">
					<DialogHeader>
						<DialogTitle>
							{editingPolicy ? "Edit SLA Policy" : "New SLA Policy"}
						</DialogTitle>
						<DialogDescription>
							{editingPolicy
								? "Update the response time targets for this SLA policy."
								: "Define response time targets for conversations in this workspace."}
						</DialogDescription>
					</DialogHeader>

					<div className="space-y-4">
						<div className="space-y-2">
							<Label htmlFor="sla-name">Name</Label>
							<Input
								id="sla-name"
								placeholder='e.g. "Standard" or "Premium Support"'
								value={formName}
								onChange={(e) => setFormName(e.target.value)}
								maxLength={128}
							/>
						</div>
						<div className="grid grid-cols-3 gap-3">
							<div className="space-y-2">
								<Label htmlFor="sla-first-response">First response (min)</Label>
								<Input
									id="sla-first-response"
									type="number"
									min={1}
									value={formFirstResponse}
									onChange={(e) => setFormFirstResponse(e.target.value)}
								/>
							</div>
							<div className="space-y-2">
								<Label htmlFor="sla-next-response">Next response (min)</Label>
								<Input
									id="sla-next-response"
									type="number"
									min={1}
									value={formNextResponse}
									onChange={(e) => setFormNextResponse(e.target.value)}
								/>
							</div>
							<div className="space-y-2">
								<Label htmlFor="sla-resolution">Resolution (hours)</Label>
								<Input
									id="sla-resolution"
									type="number"
									min={1}
									value={formResolutionHours}
									onChange={(e) => setFormResolutionHours(e.target.value)}
								/>
							</div>
						</div>
						<div className="flex items-center gap-2">
							<Switch
								id="sla-default"
								checked={formIsDefault}
								onCheckedChange={setFormIsDefault}
							/>
							<Label htmlFor="sla-default">Set as default policy</Label>
						</div>
						{formError && (
							<div className="text-sm text-destructive">{formError}</div>
						)}
					</div>

					<DialogFooter>
						<Button
							variant="outline"
							onClick={() => setDialogOpen(false)}
							disabled={saving}
						>
							Cancel
						</Button>
						<Button onClick={() => void handleSave()} disabled={saving}>
							{saving ? "Saving…" : editingPolicy ? "Save changes" : "Create"}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>

			{/* Delete Confirmation */}
			<AlertDialog
				open={!!deleteTarget}
				onOpenChange={(open) => !open && setDeleteTarget(null)}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>Delete SLA policy?</AlertDialogTitle>
						<AlertDialogDescription>
							This will permanently delete &quot;{deleteTarget?.name}&quot;.
							Conversations using this policy will lose their SLA tracking.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
						<AlertDialogAction
							onClick={() => void handleDelete()}
							disabled={deleting}
							className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
						>
							{deleting ? "Deleting…" : "Delete"}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
};
