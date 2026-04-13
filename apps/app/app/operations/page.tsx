import {
	getOperationsSnapshot,
	listAuditLogEntries,
	listOutboxJobs,
	listWebhookDeliveries,
} from "@repo/database";
import { Badge } from "@repo/design-system/components/ui/badge";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import { AppShell } from "@/components/app-shell";
import {
	buildNoTrafficDiagnosticsChecklist,
	type DiagnosticsChecklistStatus,
} from "./no-traffic-diagnostics";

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

const OperationsPage = async () => {
	const [snapshot, webhookDeliveries, outboxJobs, auditLogEntries] =
		await Promise.all([
			getOperationsSnapshot(),
			listWebhookDeliveries(12),
			listOutboxJobs(12),
			listAuditLogEntries(12),
		]);
	const diagnosticsChecklist = buildNoTrafficDiagnosticsChecklist(
		snapshot.noTrafficDiagnostics,
	);

	return (
		<AppShell
			description="Webhook ingress, replay pressure, queue state, and audit history."
			title="Operations"
		>
			<div className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
				<Card>
					<CardHeader>
						<CardTitle>Webhook Queue</CardTitle>
					</CardHeader>
					<CardContent className="text-3xl font-semibold">
						{snapshot.webhookQueueDepth}
					</CardContent>
				</Card>
				<Card>
					<CardHeader>
						<CardTitle>Pending Jobs</CardTitle>
					</CardHeader>
					<CardContent className="text-3xl font-semibold">
						{snapshot.pendingOutboxJobs}
					</CardContent>
				</Card>
				<Card>
					<CardHeader>
						<CardTitle>Failed Jobs</CardTitle>
					</CardHeader>
					<CardContent className="text-3xl font-semibold">
						{snapshot.failedOutboxJobs}
					</CardContent>
				</Card>
				<Card>
					<CardHeader>
						<CardTitle>Webhook Failures</CardTitle>
					</CardHeader>
					<CardContent className="text-3xl font-semibold">
						{snapshot.unresolvedWebhookFailures}
					</CardContent>
				</Card>
				<Card>
					<CardHeader>
						<CardTitle>Audit Entries 24h</CardTitle>
					</CardHeader>
					<CardContent className="text-3xl font-semibold">
						{snapshot.auditEntriesLast24Hours}
					</CardContent>
				</Card>
			</div>

			<Card>
				<CardHeader>
					<CardTitle>No traffic diagnostics</CardTitle>
					<CardDescription>
						Actionable checks for inbound webhook visibility issues.
					</CardDescription>
				</CardHeader>
				<CardContent className="space-y-3">
					{diagnosticsChecklist.map((item) => (
						<div className="rounded-xl border p-4" key={item.id}>
							<div className="flex items-start justify-between gap-3">
								<div>
									<div className="font-medium">{item.label}</div>
									<div className="text-sm text-muted-foreground">{item.value}</div>
								</div>
								<Badge variant={diagnosticsStatusVariant(item.status)}>
									{item.statusLabel}
								</Badge>
							</div>
							{item.hint ? (
								<div className="mt-2 text-xs text-muted-foreground">{item.hint}</div>
							) : null}
						</div>
					))}
				</CardContent>
			</Card>

			<div className="grid gap-4 xl:grid-cols-3">
				<Card>
					<CardHeader>
						<CardTitle>Recent Webhooks</CardTitle>
					</CardHeader>
					<CardContent className="space-y-3">
						{webhookDeliveries.map((delivery) => (
							<div className="rounded-xl border p-4" key={delivery.id}>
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
					</CardContent>
				</Card>

				<Card>
					<CardHeader>
						<CardTitle>Outbox Jobs</CardTitle>
					</CardHeader>
					<CardContent className="space-y-3">
						{outboxJobs.map((job) => (
							<div className="rounded-xl border p-4" key={job.id}>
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
					</CardContent>
				</Card>

				<Card>
					<CardHeader>
						<CardTitle>Audit Trail</CardTitle>
					</CardHeader>
					<CardContent className="space-y-3">
						{auditLogEntries.map((entry) => (
							<div className="rounded-xl border p-4" key={entry.id}>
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
					</CardContent>
				</Card>
			</div>
		</AppShell>
	);
};

export default OperationsPage;
