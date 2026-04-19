/**
 * BORD-235: Approval-gated tool pattern (HITL).
 *
 * Types and marker constants for the human-in-the-loop approval flow.
 * When a mutation tool is called without explicit approval, the
 * `withApprovalGate()` wrapper returns an approval request containing
 * the `APPROVAL_REQUIRED_MARKER` sentinel. The frontend detects this
 * and renders a ToolApprovalCard. Once the user approves, the
 * `approveTool` is invoked to execute the deferred action.
 */

// ---------------------------------------------------------------------------
// Marker
// ---------------------------------------------------------------------------

/** Sentinel value included in tool output when approval is required. */
export const APPROVAL_REQUIRED_MARKER = "__APPROVAL_REQUIRED__" as const;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Shape of the approval request returned by a gated tool. */
export interface ToolApprovalRequest {
	/** Sentinel marker — always `__APPROVAL_REQUIRED__`. */
	[APPROVAL_REQUIRED_MARKER]: true;
	/** The tool name that is awaiting approval. */
	toolName: string;
	/** Human-readable summary of the action. */
	actionSummary: string;
	/** The original parameters the model supplied. */
	parameters: Record<string, unknown>;
	/** Unique ID for this approval — used to confirm or reject. */
	approvalId: string;
}

/** Shape of the result after an approval is confirmed or rejected. */
export interface ToolApprovalResult {
	/** Whether the approval was found and executed. */
	success: boolean;
	/** The result of the original tool execution, if approved. */
	result?: unknown;
	/** Error message, if the approval failed or was not found. */
	error?: string;
}
