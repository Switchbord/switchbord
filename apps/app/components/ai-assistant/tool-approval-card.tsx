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
import { Check, ShieldAlert, X } from "lucide-react";
import { useCallback, useState } from "react";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Props for the ToolApprovalCard — used when a tool result contains
 *  the `__APPROVAL_REQUIRED__` sentinel (BORD-235 custom approval flow). */
export interface ToolApprovalCardProps {
	/** The tool name that is awaiting approval (e.g. "draftMessage"). */
	toolName: string;
	/** Human-readable action summary. */
	actionSummary: string;
	/** The original parameters the model supplied. */
	parameters: Record<string, unknown>;
	/** The approval ID — sent in the follow-up message to approve. */
	approvalId: string;
	/** Callback when the user approves — sends a follow-up message. */
	onApprove: (approvalId: string) => void;
	/** Callback when the user rejects. */
	onReject: (approvalId: string) => void;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Friendly display names for approval-gated tools. */
const TOOL_LABELS: Record<string, string> = {
	draftMessage: "Draft Message",
	generateTemplate: "Generate Template",
	updateContact: "Update Contact",
	tagContacts: "Tag Contacts",
	createCampaign: "Create Campaign",
	createJourney: "Create Journey",
	createTemplate: "Create Template",
	sendMessage: "Send Message",
	sendMediaMessage: "Send Media Message",
	sendInteractiveMessage: "Send Interactive Message",
	planAndExecute: "Plan & Execute",
	deleteCampaign: "Delete Campaign",
};

/** Format a record as readable key-value lines. */
function formatParams(params: Record<string, unknown>): string {
	return Object.entries(params)
		.filter(([k, v]) => v !== undefined && v !== "" && !k.startsWith("_"))
		.map(([k, v]) => {
			const label =
				k === "workspaceId"
					? null // hide internal fields
					: `${k}: ${typeof v === "object" ? JSON.stringify(v) : String(v)}`;
			return label;
		})
		.filter(Boolean)
		.join("\n");
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function ToolApprovalCard({
	toolName,
	actionSummary,
	parameters,
	approvalId,
	onApprove,
	onReject,
}: ToolApprovalCardProps) {
	const [busy, setBusy] = useState(false);

	const handleApprove = useCallback(() => {
		setBusy(true);
		onApprove(approvalId);
	}, [approvalId, onApprove]);

	const handleReject = useCallback(() => {
		setBusy(true);
		onReject(approvalId);
	}, [approvalId, onReject]);

	const label = TOOL_LABELS[toolName] ?? toolName;
	const paramLines = formatParams(parameters);

	return (
		<Card className="border-amber-300 dark:border-amber-800 bg-amber-50/50 dark:bg-amber-950/20 gap-3 py-4 shadow-none">
			<CardHeader className="gap-1.5 pb-0">
				<div className="flex items-center gap-2">
					<ShieldAlert className="size-4 text-amber-600 shrink-0" />
					<CardTitle className="text-xs font-semibold">
						Approval Required
					</CardTitle>
					<Badge variant="outline" className="text-[10px] px-1.5 py-0">
						{label}
					</Badge>
				</div>
				<p className="text-xs text-muted-foreground">{actionSummary}</p>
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
