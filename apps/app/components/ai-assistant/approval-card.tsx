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

/** Props for the ApprovalCard — maps to the Vercel AI SDK's
 *  `state: 'approval-requested'` tool UI part. */
export interface ApprovalCardProps {
	/** Tool name that is awaiting approval (e.g. "draftMessage"). */
	toolName: string;
	/** The parameters the model supplied when calling the tool. */
	input: Record<string, unknown>;
	/** The approval ID from the SDK — passed to addToolApprovalResponse. */
	approvalId: string;
	/** Callback to approve the tool call. */
	onApprove: (approvalId: string) => void;
	/** Callback to reject the tool call. */
	onReject: (approvalId: string) => void;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Friendly display names for approval-gated tools. */
const TOOL_LABELS: Record<string, string> = {
	draftMessage: "Draft Message",
	generateTemplate: "Generate Template",
};

/** Derive a short human-readable action summary from tool + input. */
function actionSummaryFor(
	toolName: string,
	input: Record<string, unknown>,
): string {
	switch (toolName) {
		case "draftMessage": {
			const tone = String(input.tone ?? "friendly");
			const intent = String(input.intent ?? "");
			return `Draft a ${tone} reply${intent ? `: ${intent}` : ""}`;
		}
		case "generateTemplate": {
			const topic = String(input.topic ?? "");
			return `Generate a WhatsApp template about "${topic}"`;
		}
		default:
			return `Execute ${TOOL_LABELS[toolName] ?? toolName}`;
	}
}

/** Format a record as readable key-value lines. */
function formatParams(params: Record<string, unknown>): string {
	return Object.entries(params)
		.filter(([, v]) => v !== undefined && v !== "")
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

export function ApprovalCard({
	toolName,
	input,
	approvalId,
	onApprove,
	onReject,
}: ApprovalCardProps) {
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
	const summary = actionSummaryFor(toolName, input);
	const paramLines = formatParams(input);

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
				<p className="text-xs text-muted-foreground">{summary}</p>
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
