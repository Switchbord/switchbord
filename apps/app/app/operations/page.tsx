import {
	getOperationsSnapshot,
	listAccountAlerts,
	listAuditLogEntries,
	listOutboxJobs,
	listWebhookDeliveries,
} from "@repo/database";
import { Badge } from "@repo/design-system/components/ui/badge";
import type { Metadata } from "next";
import { AppShell } from "@/components/app-shell";
import { requireSettingsAccess } from "@/lib/settings-auth";
import { AccountAlertsPanel } from "./account-alerts-panel";
import {
	buildNoTrafficDiagnosticsChecklist,
	type DiagnosticsChecklistStatus,
} from "./no-traffic-diagnostics";

export const metadata: Metadata = { title: "Operations" };

const formatDateTime = (value: string | undefined) =>
	value ? new Date(value).toLocaleString() : "Not available";

const diagnosticsStatusVariant = (status: DiagnosticsChecklistStatus) => {
	switch (status) {
		case "good":
			return "secondary" as const;
		case "warning":
			return "outline" as const;
		case "critical":
			return "destructive" as const;
	}
};

const OperationsPage = async ({
	searchParams,
}: {
	searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) => {
	const resolvedSearchParams = searchParams ? await searchParams : undefined;
	const severityParam = Array.isArray(resolvedSearchParams?.severity)
		? resolvedSearchParams?.severity[0]
		: resolvedSearchParams?.severity;
	const statusParam = Array.isArray(resolvedSearchParams?.status)
		? resolvedSearchParams?.status[0]
		: resolvedSearchParams?.status;
	const isValidSeverity = (
		value: string | undefined,
	): value is "critical" | "high" | "medium" | "low" | "info" =>
		value === "critical" ||
		value === "high" ||
		value === "medium" ||
		value === "low" ||
		value === "info";
	const isValidStatus = (
		value: string | undefined,
	): value is "open" | "acknowledged" | "resolved" =>
		value === "open" || value === "acknowledged" || value === "resolved";
	const selectedSeverity = isValidSeverity(severityParam)
		? severityParam
		: undefined;
	const selectedStatus = isValidStatus(statusParam) ? statusParam : undefined;

	const { workspaceId } = await requireSettingsAccess();

	const [
		snapshot,
		accountAlerts,
		webhookDeliveries,
		outboxJobs,
		auditLogResult,
	] = await Promise.all([
		getOperationsSnapshot(workspaceId),
		listAccountAlerts(workspaceId, {
			limit: 30,
			severity: selectedSeverity,
			status: selectedStatus,
		}),
		listWebhookDeliveries(workspaceId, 12),
		listOutboxJobs(workspaceId, 12),
		listAuditLogEntries(workspaceId, 12),
	]);
	const auditLogEntries = auditLogResult.logs;
	const diagnosticsChecklist = buildNoTrafficDiagnosticsChecklist(
		snapshot.noTrafficDiagnostics,
	);

	return (
		<AppShell
			description="Webhook ingress, replay pressure, queue state, and audit history."
			title="Operations"
		>
			<div className="grid grid-cols-2 md:grid-cols-5 border-b pb-6 mb-6">
				<div className="flex flex-col border-r px-4 first:pl-0">
					<span className="text-sm font-medium text-muted-foreground mb-1">
						Webhook Queue
					</span>
					<span className="text-3xl font-semibold">
						{snapshot.webhookQueueDepth}
					</span>
				</div>
				<div className="flex flex-col border-r px-4">
					<span className="text-sm font-medium text-muted-foreground mb-1">
						Pending Jobs
					</span>
					<span className="text-3xl font-semibold">
						{snapshot.pendingOutboxJobs}
					</span>
				</div>
				<div className="flex flex-col md:border-r px-4">
					<span className="text-sm font-medium text-muted-foreground mb-1">
						Failed Jobs
					</span>
					<span className="text-3xl font-semibold">
						{snapshot.failedOutboxJobs}
					</span>
				</div>
				<div className="flex flex-col border-r px-4">
					<span className="text-sm font-medium text-muted-foreground mb-1">
						Webhook Failures
					</span>
					<span className="text-3xl font-semibold">
						{snapshot.unresolvedWebhookFailures}
					</span>
				</div>
				<div className="flex flex-col px-4">
					<span className="text-sm font-medium text-muted-foreground mb-1">
						Audit Entries 24h
					</span>
					<span className="text-3xl font-semibold">
						{snapshot.auditEntriesLast24Hours}
					</span>
				</div>
			</div>

			<div className="mb-8">
				<div className="mb-4">
					<h2 className="text-lg font-semibold">No traffic diagnostics</h2>
					<p className="text-sm text-muted-foreground">
						Actionable checks for inbound webhook visibility issues.
					</p>
				</div>
				<div className="flex flex-col">
					{diagnosticsChecklist.map((item) => (
						<div
							className="flex items-start justify-between gap-3 border-b py-4 first:pt-0 last:border-0 last:pb-0"
							key={item.id}
						>
							<div>
								<div className="font-medium">{item.label}</div>
								<div className="text-sm text-muted-foreground">
									{item.value}
								</div>
								{item.hint ? (
									<div className="mt-1 text-xs text-muted-foreground">
										{item.hint}
									</div>
								) : null}
							</div>
							<Badge variant={diagnosticsStatusVariant(item.status)}>
								{item.statusLabel}
							</Badge>
						</div>
					))}
				</div>
			</div>

			<AccountAlertsPanel
				alerts={accountAlerts}
				selectedSeverity={selectedSeverity}
				selectedStatus={selectedStatus}
			/>

			<div className="grid gap-8 xl:grid-cols-3">
				<div>
					<h2 className="text-lg font-semibold mb-4">Recent Webhooks</h2>
					<div className="flex flex-col">
						{webhookDeliveries.map((delivery) => (
							<div
								className="border-b py-4 first:pt-0 last:border-0 last:pb-0"
								key={delivery.id}
							>
								<div className="flex items-start justify-between gap-3">
									<div>
										<div className="font-medium">
											{delivery.topic ?? "unknown_topic"}
										</div>
										<div className="text-sm text-muted-foreground">
											{delivery.source} · {delivery.direction}
										</div>
									</div>
									<div className="text-right text-xs text-muted-foreground">
										<div>{delivery.processingStatus}</div>
										<div>
											{delivery.signatureValid ? "verified" : "invalid"}
										</div>
									</div>
								</div>
								<div className="mt-3 space-y-1 text-sm text-muted-foreground">
									<div>Received: {formatDateTime(delivery.receivedAt)}</div>
									<div>Attempts: {delivery.attemptCount}</div>
									<div>
										Payload: {delivery.payloadSummary.object} /{" "}
										{delivery.payloadSummary.entryCount} entries
									</div>
									<div>Error: {delivery.lastError ?? "none"}</div>
								</div>
							</div>
						))}
					</div>
				</div>

				<div>
					<h2 className="text-lg font-semibold mb-4">Outbox Jobs</h2>
					<div className="flex flex-col">
						{outboxJobs.map((job) => (
							<div
								className="border-b py-4 first:pt-0 last:border-0 last:pb-0"
								key={job.id}
							>
								<div className="flex items-start justify-between gap-3">
									<div>
										<div className="font-medium">{job.jobType}</div>
										<div className="text-sm text-muted-foreground">
											Priority {job.priority}
										</div>
									</div>
									<div className="text-right text-xs text-muted-foreground">
										<div>{job.status}</div>
										<div>
											{job.attemptCount} / {job.maxAttempts} attempts
										</div>
									</div>
								</div>
								<div className="mt-3 space-y-1 text-sm text-muted-foreground">
									<div>Scheduled: {formatDateTime(job.scheduledAt)}</div>
									<div>{job.payloadSummary}</div>
									<div>Error: {job.lastError ?? "none"}</div>
								</div>
							</div>
						))}
					</div>
				</div>

				<div>
					<h2 className="text-lg font-semibold mb-4">Audit Trail</h2>
					<div className="flex flex-col">
						{auditLogEntries.map((entry) => (
							<div
								className="border-b py-4 first:pt-0 last:border-0 last:pb-0"
								key={entry.id}
							>
								<div className="flex items-start justify-between gap-3">
									<div>
										<div className="font-medium">{entry.action}</div>
										<div className="text-sm text-muted-foreground">
											{entry.actorType} · {entry.entityType}
										</div>
									</div>
									<div className="text-xs text-muted-foreground">
										{formatDateTime(entry.createdAt)}
									</div>
								</div>
								<div className="mt-3 text-sm text-muted-foreground">
									{entry.summary}
								</div>
							</div>
						))}
					</div>
				</div>
			</div>
		</AppShell>
	);
};

export default OperationsPage;
