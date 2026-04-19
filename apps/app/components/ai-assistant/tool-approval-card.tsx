"use client";

import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import {
	Card,
	CardContent,
	CardFooter,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import { Check, X, ShieldAlert, ShieldCheck, Shield } from "lucide-react";
import { useCallback, useState } from "react";
import type { RiskLevel, ToolApprovalRequest } from "@repo/ai";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ToolApprovalCardProps {
	/** The approval request returned by the gated tool. */
	approvalRequest: ToolApprovalRequest;
	/** Callback to approve the tool call — sends a follow-up message to the model. */
	onApprove: (approvalId: string) => void;
	/** Callback to reject the tool call. */
	onReject: (approvalId: string) => void;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const RISK_COLORS: Record<RiskLevel, { bg: string; border: string; text: string; icon: typeof ShieldAlert; badge: string }> = {
	low: {
		bg: "bg-emerald-50 dark:bg-emerald-950/20",
		border: "border-emerald-300 dark:border-emerald-800",
		text: "text-emerald-600 dark:text-emerald-400",
		icon: ShieldCheck,
		badge: "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300",
	},
	medium: {
		bg: "bg-amber-50 dark:bg-amber-950/20",
		border: "border-amber-300 dark:border-amber-800",
		text: "text-amber-600 dark:text-amber-400",
		icon: Shield,
		badge: "bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300",
	},
	high: {
		bg: "bg-red-50 dark:bg-red-950/20",
		border: "border-red-300 dark:border-red-800",
		text: "text-red-600 dark:text-red-400",
		icon: ShieldAlert,
		badge: "bg-red-100 text-red-700 dark:bg-red-950/40 dark:text-red-300",
	},
};

/** Friendly display names for approval-gated tools. */
const TOOL_LABELS: Record<string, string> = {
	draftMessage: "Draft Message",
	generateTemplate: "Generate Template",
	updateContact: "Update Contact",
	tagContacts: "Tag Contacts",
	sendMessage: "Send Message",
	sendMediaMessage: "Send Media Message",
	sendInteractiveMessage: "Send Interactive Message",
	createTemplate: "Create Template",
	createCampaign: "Create Campaign",
	createJourney: "Create Journey",
	planAndExecute: "Plan & Execute",
	deleteCampaign: "Delete Campaign",
};

/** Format a record as readable key-value lines, hiding internal fields. */
function formatParams(params: Record<string, unknown>): string {
	return Object.entries(params)
		.filter(([k, v]) => v !== undefined && v !== "" && !k.startsWith("_"))
		.map(([k, v]) => {
			if (k === "workspaceId") return null;
			return `${k}: ${typeof v === "object" ? JSON.stringify(v) : String(v)}`;
		})
		.filter(Boolean)
		.join("\n");
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function ToolApprovalCard({
	approvalRequest,
	onApprove,
	onReject,
}: ToolApprovalCardProps) {
	const [busy, setBusy] = useState(false);
	const { approvalId, toolName, description, preview, riskLevel } = approvalRequest;

	const handleApprove = useCallback(() => {
		setBusy(true);
		onApprove(approvalId);
	}, [approvalId, onApprove]);

	const handleReject = useCallback(() => {
		setBusy(true);
		onReject(approvalId);
	}, [approvalId, onReject]);

	const theme = RISK_COLORS[riskLevel];
	const RiskIcon = theme.icon;
	const label = TOOL_LABELS[toolName] ?? toolName;
	const paramLines = formatParams(preview);

	return (
		<Card className={`${theme.border} ${theme.bg} gap-3 py-4 shadow-none`}>
			<CardHeader className="gap-1.5 pb-0">
				<div className="flex items-center gap-2">
					<RiskIcon className={`size-4 ${theme.text} shrink-0`} />
					<CardTitle className="text-xs font-semibold">Approval Required</CardTitle>
					<Badge variant="outline" className="text-[10px] px-1.5 py-0">
						{label}
					</Badge>
					<Badge className={`text-[10px] px-1.5 py-0 ${theme.badge}`}>
						{riskLevel}
					</Badge>
				</div>
				<p className="text-xs text-muted-foreground">{description}</p>
			</CardHeader>

			{paramLines && (
				<CardContent className="pb-0">
					<pre className="whitespace-pre-wrap text-[11px] text-muted-foreground bg-muted/60 rounded-md p-2 max-h-24 overflow-y-auto">
						{paramLines}
					</pre>
				</CardContent>
			)}

			<CardFooter className="pt-0 gap-2">
				<Button
					size="sm"
					variant="default"
					className="h-7 text-xs gap-1"
					disabled={busy}
					onClick={handleApprove}
				>
					<Check className="size-3" />
					Approve
				</Button>
				<Button
					size="sm"
					variant="outline"
					className="h-7 text-xs gap-1"
					disabled={busy}
					onClick={handleReject}
				>
					<X className="size-3" />
					Reject
				</Button>
			</CardFooter>
		</Card>
	);
}
