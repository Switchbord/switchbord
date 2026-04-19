/**
 * BORD-229: Implementer mode types for Margaret.
 *
 * These types model the natural-language-driven creation of operational
 * artifacts (templates, campaigns, journeys) via the Implementer mode.
 */

// ---------------------------------------------------------------------------
// Implementer action types
// ---------------------------------------------------------------------------

/** The kind of artifact the implementer can create. */
export type ImplementerActionType =
	| "create_template"
	| "create_campaign"
	| "create_journey";

/** A single action in an implementer plan. */
export interface ImplementerAction {
	/** What kind of artifact to create. */
	type: ImplementerActionType;
	/** Human-readable description of what this action will do. */
	description: string;
	/** Structured parameters for the action (depends on type). */
	params: Record<string, unknown>;
}

/** A plan consisting of one or more implementer actions. */
export interface ImplementerPlan {
	/** Ordered list of actions to execute. */
	actions: ImplementerAction[];
	/** Human-readable summary of the overall plan. */
	summary: string;
}

/** Result of executing an implementer plan. */
export interface ImplementerResult {
	/** Whether the entire plan executed successfully. */
	success: boolean;
	/** Human-readable summary of what happened. */
	summary: string;
	/** The plan that was executed. */
	plan: ImplementerPlan;
	/** Artifacts that were created. */
	created: { type: string; id: string; name: string }[];
	/** Errors encountered during execution (per-action). */
	errors: string[];
}
