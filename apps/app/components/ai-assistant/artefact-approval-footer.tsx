"use client";

/**
 * BORD-339: Approve/deny footer used inside `<ArtefactCard>` for
 * approval-requested tool parts. Mirrors the button behaviour of the
 * legacy `ApprovalCard` so the AI SDK approval flow is unchanged.
 */

import { Button } from "@repo/design-system/components/ui/button";
import { Check, X } from "lucide-react";
import { useCallback, useState } from "react";

export interface ArtefactApprovalFooterProps {
	approvalId: string;
	onApprove: (approvalId: string) => void;
	onReject: (approvalId: string) => void;
}

export function ArtefactApprovalFooter({
	approvalId,
	onApprove,
	onReject,
}: ArtefactApprovalFooterProps) {
	const [busy, setBusy] = useState(false);

	const handleApprove = useCallback(() => {
		setBusy(true);
		onApprove(approvalId);
	}, [approvalId, onApprove]);

	const handleReject = useCallback(() => {
		setBusy(true);
		onReject(approvalId);
	}, [approvalId, onReject]);

	return (
		<div className="flex gap-2 w-full">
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
		</div>
	);
}
