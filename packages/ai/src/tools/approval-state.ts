/**
 * BORD-235: In-memory approval state tracker with TTL auto-eviction.
 *
 * Pending approvals are stored in a Map. Each entry auto-evicts after 5 minutes
 * to prevent unbounded memory growth. The `executeFn` is stored alongside the
 * approval so that `approveTool` can run it once the user confirms.
 */

import type { RiskLevel } from "./approval";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface PendingApproval {
	approvalId: string;
	toolName: string;
	params: Record<string, unknown>;
	description: string;
	riskLevel: RiskLevel;
	confirmed: boolean;
	executeFn: () => Promise<unknown>;
	createdAt: number;
	timer: ReturnType<typeof setTimeout>;
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

const TTL_MS = 5 * 60 * 1000; // 5 minutes

const pendingApprovals = new Map<string, PendingApproval>();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let idCounter = 0;

function generateApprovalId(): string {
	idCounter += 1;
	return `apr_${Date.now()}_${idCounter}`;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Create a pending approval entry. Returns the generated approvalId.
 *
 * @param toolName    The name of the gated tool.
 * @param params      The tool's input parameters (for preview).
 * @param description Human-readable summary of what the tool will do.
 * @param riskLevel   Risk level (low / medium / high).
 * @param executeFn   The original execute function to run on confirmation.
 */
export function createPendingApproval(
	toolName: string,
	params: Record<string, unknown>,
	description: string,
	riskLevel: RiskLevel,
	executeFn: () => Promise<unknown>,
): string {
	const approvalId = generateApprovalId();

	const timer = setTimeout(() => {
		pendingApprovals.delete(approvalId);
	}, TTL_MS);

	pendingApprovals.set(approvalId, {
		approvalId,
		toolName,
		params,
		description,
		riskLevel,
		confirmed: false,
		executeFn,
		createdAt: Date.now(),
		timer,
	});

	return approvalId;
}

/**
 * Retrieve a pending approval by ID. Returns `null` if not found or expired.
 */
export function getPendingApproval(
	approvalId: string,
): PendingApproval | null {
	return pendingApprovals.get(approvalId) ?? null;
}

/**
 * Mark a pending approval as confirmed. Returns `true` if the approval
 * existed and was confirmed, `false` otherwise.
 */
export function confirmApproval(approvalId: string): boolean {
	const entry = pendingApprovals.get(approvalId);
	if (!entry) return false;
	entry.confirmed = true;
	return true;
}

/**
 * Reject and remove a pending approval. Returns `true` if the approval
 * existed and was removed, `false` otherwise.
 */
export function rejectApproval(approvalId: string): boolean {
	const entry = pendingApprovals.get(approvalId);
	if (!entry) return false;
	clearTimeout(entry.timer);
	pendingApprovals.delete(approvalId);
	return true;
}

/**
 * Remove a confirmed approval after execution. Called internally by
 * `approveTool` after the executeFn completes.
 */
export function removeApproval(approvalId: string): void {
	const entry = pendingApprovals.get(approvalId);
	if (entry) {
		clearTimeout(entry.timer);
		pendingApprovals.delete(approvalId);
	}
}
