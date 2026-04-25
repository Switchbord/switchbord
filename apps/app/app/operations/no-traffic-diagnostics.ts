import type { NoTrafficDiagnosticsSnapshot } from "@repo/domain";
import { formatDateTime } from "@/lib/format-date";

export type DiagnosticsChecklistStatus = "good" | "warning" | "critical";

export interface DiagnosticsChecklistItem {
	readonly id: string;
	readonly label: string;
	readonly status: DiagnosticsChecklistStatus;
	readonly statusLabel: string;
	readonly value: string;
	readonly hint?: string;
}

const formatTimestamp = (value: string | undefined) =>
	value ? formatDateTime(value) : "Never";

export const buildNoTrafficDiagnosticsChecklist = (
	diagnostics: NoTrafficDiagnosticsSnapshot,
): readonly DiagnosticsChecklistItem[] => {
	const hasRecentTraffic = diagnostics.webhooksReceivedInLookbackWindow > 0;
	const invalidSignatures = diagnostics.invalidSignaturesInLookbackWindow;
	const validSignatures = diagnostics.validSignaturesInLookbackWindow;
	const channelConfigured = diagnostics.channelResolved;
	const channelActive = diagnostics.channelIsActive;

	const ingressStatus: DiagnosticsChecklistStatus = hasRecentTraffic
		? "good"
		: "warning";
	const signatureStatus: DiagnosticsChecklistStatus =
		invalidSignatures > 0
			? "critical"
			: validSignatures > 0
				? "good"
				: "warning";
	const channelStatus: DiagnosticsChecklistStatus = !channelConfigured
		? "critical"
		: channelActive
			? "good"
			: "warning";

	return [
		{
			id: "recent-ingress",
			label: `Inbound webhook events (${diagnostics.lookbackWindowHours}h)`,
			status: ingressStatus,
			statusLabel: hasRecentTraffic
				? "Traffic observed"
				: "No traffic observed",
			value: `${diagnostics.webhooksReceivedInLookbackWindow} received in the last ${diagnostics.lookbackWindowHours}h`,
			hint: `Latest webhook: ${formatTimestamp(diagnostics.latestWebhookReceivedAt)}`,
		},
		{
			id: "signature-health",
			label: "Webhook signature health",
			status: signatureStatus,
			statusLabel:
				invalidSignatures > 0
					? "Invalid signatures detected"
					: validSignatures > 0
						? "Signatures validating"
						: "No signature samples",
			value: `${validSignatures} valid / ${invalidSignatures} invalid in lookback window`,
			hint:
				invalidSignatures > 0
					? "Check webhook signing secret and upstream signer configuration."
					: undefined,
		},
		{
			id: "workspace-context",
			label: "Workspace context",
			status: "good",
			statusLabel: "Resolved",
			value: `${diagnostics.workspaceName} (${diagnostics.workspaceSlug})`,
			hint: "Ingress counters are scoped to this workspace.",
		},
		{
			id: "channel-resolution",
			label: "Channel resolution",
			status: channelStatus,
			statusLabel: !channelConfigured
				? "Channel not resolved"
				: channelActive
					? "Resolved and active"
					: "Resolved but inactive",
			value: diagnostics.channelDisplayName
				? `${diagnostics.channelDisplayName} · phone_number_id ${diagnostics.channelPhoneNumberId ?? "unknown"}`
				: "No channel metadata available",
			hint: diagnostics.channelWabaId
				? `WABA ${diagnostics.channelWabaId}`
				: "Set a workspace channel in Settings > Operations.",
		},
	];
};
