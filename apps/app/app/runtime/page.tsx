import {
	getRuntimeStatus,
	listOutboxJobs,
	listWebhookEvents,
} from "@repo/database";
import {
	Card,
	CardContent,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import { providerConstraints } from "@repo/whatsapp";
import { AppShell } from "@/components/app-shell";
import { formatDateTime } from "@/lib/format-date";
import { requireSettingsAccess } from "@/lib/settings-auth";

const RuntimePage = async () => {
	const { workspaceId } = await requireSettingsAccess();
	const [runtimeStatus, webhookEvents, outboxJobs] = await Promise.all([
		getRuntimeStatus(workspaceId),
		listWebhookEvents(workspaceId, 6),
		listOutboxJobs(workspaceId, 6),
	]);

	return (
		<AppShell
			description="Operational state, webhook ledger, outbox pressure, and provider constraints."
			runtimeStatus={runtimeStatus}
			title="Runtime"
		>
			<div className="grid gap-4 lg:grid-cols-2">
				<Card>
					<CardHeader>
						<CardTitle>Runtime Status</CardTitle>
					</CardHeader>
					<CardContent className="space-y-2 text-sm text-muted-foreground">
						<div>Build: {runtimeStatus.buildVersion}</div>
						<div>Environment: {runtimeStatus.environment}</div>
						<div>Webhook mode: {runtimeStatus.webhookMode}</div>
						<div>Queue backlog: {runtimeStatus.queueBacklog}</div>
						<div>Webhook failures: {runtimeStatus.failedWebhookCount}</div>
					</CardContent>
				</Card>
				<Card>
					<CardHeader>
						<CardTitle>Provider Constraints</CardTitle>
					</CardHeader>
					<CardContent className="space-y-2 text-sm text-muted-foreground">
						<div>API version: {runtimeStatus.providerApiVersion}</div>
						<div>Service window: {providerConstraints.serviceWindowHours}h</div>
						<div>
							Pair limit: {providerConstraints.pairRateLimitSeconds}s /
							recipient
						</div>
						<div>
							Default throughput:{" "}
							{providerConstraints.defaultThroughputMessagesPerSecond} mps
						</div>
						<div>
							Eligible upgraded throughput:{" "}
							{providerConstraints.eligibleUpgradeThroughputMessagesPerSecond}{" "}
							mps
						</div>
					</CardContent>
				</Card>
			</div>

			<div className="grid gap-4 lg:grid-cols-2">
				<Card>
					<CardHeader>
						<CardTitle>Recent Webhooks</CardTitle>
					</CardHeader>
					<CardContent className="space-y-4">
						{webhookEvents.map((webhook) => (
							<div className="rounded-xl border p-4" key={webhook.id}>
								<div className="flex flex-wrap items-center justify-between gap-3">
									<div className="font-medium">
										{webhook.topic ?? "unknown"}
									</div>
									<div className="text-xs uppercase tracking-[0.2em] text-muted-foreground">
										{webhook.processingStatus}
									</div>
								</div>
								<div className="mt-2 text-sm text-muted-foreground">
									{webhook.source} · {webhook.payloadSummary.object} ·{" "}
									{webhook.payloadSummary.entryCount} entries
								</div>
								<div className="mt-2 text-xs text-muted-foreground">
									Received {formatDateTime(webhook.receivedAt)}
								</div>
								{webhook.lastError ? (
									<div className="mt-2 text-xs text-red-500">
										{webhook.lastError}
									</div>
								) : null}
							</div>
						))}
					</CardContent>
				</Card>

				<Card>
					<CardHeader>
						<CardTitle>Outbox Jobs</CardTitle>
					</CardHeader>
					<CardContent className="space-y-4">
						{outboxJobs.map((job) => (
							<div className="rounded-xl border p-4" key={job.id}>
								<div className="flex flex-wrap items-center justify-between gap-3">
									<div className="font-medium">{job.jobType}</div>
									<div className="text-xs uppercase tracking-[0.2em] text-muted-foreground">
										{job.status}
									</div>
								</div>
								<div className="mt-2 text-sm text-muted-foreground">
									Priority {job.priority} · attempts {job.attemptCount}/
									{job.maxAttempts}
								</div>
								<div className="mt-2 text-xs text-muted-foreground">
									Scheduled {formatDateTime(job.scheduledAt)}
								</div>
								{job.lastError ? (
									<div className="mt-2 text-xs text-red-500">
										{job.lastError}
									</div>
								) : null}
							</div>
						))}
					</CardContent>
				</Card>
			</div>
		</AppShell>
	);
};

export default RuntimePage;
