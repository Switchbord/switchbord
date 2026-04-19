/**
 * BORD-235: Approval-gated tool pattern — types and marker.
 *
 * When a mutation tool is called without explicit approval, it returns a
 * ToolApprovalRequest (a JSON object containing the APPROVAL_REQUIRED_MARKER).
 * The frontend detects the marker and renders an approval card. Once the
 * user approves, the client sends an `approveTool` call with the approvalId,
 * which confirms the pending approval and executes the stored function.
 */

/** Sentinel string that the frontend searches for to detect approval requests. */
export const APPROVAL_REQUIRED_MARKER = "__APPROVAL_REQUIRED__";

/** Risk level for approval-gated tools — drives the badge colour. */
export type RiskLevel = "low" | "medium" | "high";

/** Structured approval request returned by a gated tool on first call. */
export interface ToolApprovalRequest {
	marker: typeof APPROVAL_REQUIRED_MARKER;
	approvalId: string;
	toolName: string;
	description: string;
	preview: Record<string, unknown>;
	riskLevel: RiskLevel;
}

/** Result of an approval decision. */
export interface ToolApprovalResult {
	approved: boolean;
	reason?: string;
}
