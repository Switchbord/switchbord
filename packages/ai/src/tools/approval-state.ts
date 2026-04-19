/**
 * BORD-235: In-memory approval state tracker.
 *
 * Pending approvals are stored in a module-level Map. Each entry holds
 * the tool name, original parameters, and the deferred execute function.
 * In production this would be backed by Redis or a database; for now
 * the in-memory store is sufficient for single-process deployments.
 */
import type { ActionSummaryFn } from "./index";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface PendingApproval {
	/** The tool name awaiting approval. */
	toolName: string;
	/** The original parameters the model supplied. */
	parameters: Record<string, unknown>;
	/** The deferred execute function that will run once approved. */
	executeFn: (params: Record<string, unknown>) => Promise<unknown>;
	/** Timestamp when the approval was created. */
	createdAt: number;
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

const pendingApprovals = new Map<string, PendingApproval>();

/** Auto-evict approvals older than 10 minutes. */
const APPROVAL_TTL_MS = 10 * 60 * 1000;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let approvalCounter = 0;

/** Generate a unique approval ID. */
function generateApprovalId(): string {
	approvalCounter += 1;
	return `approval-${Date.now()}-${approvalCounter}`;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Create a pending approval entry and return the approval ID.
 * The `executeFn` is stored so it can be invoked later by `approveTool`.
 */
export function createPendingApproval(
	toolName: string,
	parameters: Record<string, unknown>,
	executeFn: (params: Record<string, unknown>) => Promise<unknown>,
): string {
	const approvalId = generateApprovalId();
	pendingApprovals.set(approvalId, {
		toolName,
		parameters,
		executeFn,
		createdAt: Date.now(),
	});

	// Auto-evict after TTL
	setTimeout(() => {
		const entry = pendingApprovals.get(approvalId);
		if (entry && Date.now() - entry.createdAt >= APPROVAL_TTL_MS) {
			pendingApprovals.delete(approvalId);
		}
	}, APPROVAL_TTL_MS);

	return approvalId;
}

/**
 * Get a pending approval by ID. Returns `undefined` if not found or expired.
 */
export function getPendingApproval(approvalId: string): PendingApproval | undefined {
	const entry = pendingApprovals.get(approvalId);
	if (!entry) return undefined;

	// Check TTL
	if (Date.now() - entry.createdAt > APPROVAL_TTL_MS) {
		pendingApprovals.delete(approvalId);
		return undefined;
	}

	return entry;
}

/**
 * Confirm (approve) a pending approval — removes it from the map
 * and returns the stored entry so the caller can execute it.
 * Returns `undefined` if not found or already consumed.
 */
export function confirmApproval(approvalId: string): PendingApproval | undefined {
	const entry = pendingApprovals.get(approvalId);
	if (!entry) return undefined;

	// Check TTL
	if (Date.now() - entry.createdAt > APPROVAL_TTL_MS) {
		pendingApprovals.delete(approvalId);
		return undefined;
	}

	pendingApprovals.delete(approvalId);
	return entry;
}

/**
 * Reject a pending approval — removes it from the map without executing.
 * Returns `true` if the approval existed and was rejected, `false` otherwise.
 */
export function rejectApproval(approvalId: string): boolean {
	return pendingApprovals.delete(approvalId);
}
