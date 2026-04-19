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
 * Union of all broadcast event types.
 */
export type BroadcastEventType =
	| typeof MESSAGE_RECEIVED
	| typeof MESSAGE_STATUS_UPDATED
	| typeof CONVERSATION_UPDATED
	| typeof CONTACT_UPDATED
	| typeof CAMPAIGN_UPDATED
	| typeof TEMPLATE_UPDATED
	| typeof MESSAGE_CLASSIFIED;
