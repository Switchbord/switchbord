/**
 * BORD-203: Broadcast event type constants for Supabase Broadcast channels.
 *
 * Each constant names a domain event that replaces (or shadows) a
 * postgres_changes subscription. Clients subscribe to a workspace-scoped
 * Broadcast channel (`ws:{workspaceId}`) and receive these event types.
 */
export const MESSAGE_RECEIVED = "message_received" as const;
export const MESSAGE_STATUS_UPDATED = "message_status_updated" as const;
export const CONVERSATION_UPDATED = "conversation_updated" as const;
export const CONTACT_UPDATED = "contact_updated" as const;
export const CAMPAIGN_UPDATED = "campaign_updated" as const;
export const TEMPLATE_UPDATED = "template_updated" as const;
export const MESSAGE_CLASSIFIED = "message_classified" as const;
/**
 * BORD-738: GB-Agent connector draft run reached a terminal state in the
 * worker. Lets the inbox retire its in-flight "thinking" affordance the
 * instant the run resolves instead of waiting on the 60s client timeout or
 * the pending-draft banner. Published on the workspace :conversations channel.
 */
export const CONNECTOR_DRAFT_RUN_STARTED =
	"connector_draft_run_started" as const;
export const CONNECTOR_DRAFT_RUN_COMPLETED =
	"connector_draft_run_completed" as const;
export const CONNECTOR_DRAFT_RUN_FAILED = "connector_draft_run_failed" as const;

/**
 * Union of all broadcast event types.
 */
export type BroadcastEventType =
	| typeof MESSAGE_RECEIVED
	| typeof MESSAGE_STATUS_UPDATED
	| typeof CONVERSATION_UPDATED
	| typeof CONTACT_UPDATED
	| typeof CAMPAIGN_UPDATED
	| typeof TEMPLATE_UPDATED
	| typeof MESSAGE_CLASSIFIED
	| typeof CONNECTOR_DRAFT_RUN_STARTED
	| typeof CONNECTOR_DRAFT_RUN_COMPLETED
	| typeof CONNECTOR_DRAFT_RUN_FAILED;
