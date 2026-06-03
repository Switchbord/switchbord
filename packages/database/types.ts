// Stable boundary over generated Supabase schema types.
// Refresh with: pnpm --filter @repo/database generate:types

export type {
	CompositeTypes,
	Database,
	Enums,
	Json,
	Tables,
	TablesInsert,
	TablesUpdate,
} from "./src/types.generated";
export { Constants } from "./src/types.generated";

import type { Database, Json } from "./src/types.generated";

export type MemberRole = Database["public"]["Enums"]["member_role"];
export type OptInStatus = Database["public"]["Enums"]["opt_in_status"];
export type ConversationStatus =
	Database["public"]["Enums"]["conversation_status"];
export type MessageDirection = Database["public"]["Enums"]["message_direction"];
export type MessageStatus = Database["public"]["Enums"]["message_status"];
export type ServiceWindowState =
	Database["public"]["Enums"]["service_window_state"];
export type TemplateCategory = Database["public"]["Enums"]["template_category"];
export type TemplateStatus = Database["public"]["Enums"]["template_status"];
export type JourneyStatus = Database["public"]["Enums"]["journey_status"];
export type CampaignStatus = Database["public"]["Enums"]["campaign_status"];
export type WebhookDirection = Database["public"]["Enums"]["webhook_direction"];
export type WebhookProcessingStatus =
	Database["public"]["Enums"]["webhook_processing_status"];
export type OutboxJobStatus = Database["public"]["Enums"]["outbox_job_status"];
export type TagTone = Database["public"]["Enums"]["tag_tone"];

export type TableName = keyof Database["public"]["Tables"];
export type Row<T extends TableName> = Database["public"]["Tables"][T]["Row"];
export type Insert<T extends TableName> =
	Database["public"]["Tables"][T]["Insert"];
export type Update<T extends TableName> =
	Database["public"]["Tables"][T]["Update"];

export interface TagView {
	readonly id: string;
	readonly label: string;
	readonly tone: TagTone;
}

export interface NoteView {
	readonly id: string;
	readonly authorName: string;
	readonly createdAt: string;
	readonly body: string;
}

export interface ContactView {
	readonly id: string;
	readonly externalReferenceId: string;
	readonly name: string;
	readonly phoneNumber: string;
	readonly email?: string;
	readonly locale: string;
	readonly subscriberStatus: "subscribed" | "paused" | "blocked" | "unknown";
	readonly consentState?: "unknown" | "opted_in" | "opted_out";
	readonly totalOrders: number;
	readonly lifetimeValue: number;
	readonly lastInboundAt?: string;
	readonly lastOutboundAt?: string;
	readonly notes: readonly NoteView[];
	readonly tags: readonly TagView[];
}

export interface MessageView {
	readonly id: string;
	readonly direction: "inbound" | "outbound" | "internal";
	readonly deliveryStatus:
		| "draft"
		| "queued"
		| "accepted"
		| "sent"
		| "delivered"
		| "read"
		| "failed";
	readonly sendMode?: "freeform" | "template" | "interactive" | "media";
	readonly authorLabel: string;
	readonly body: string;
	readonly createdAt: string;
	readonly providerMessageId?: string;
	readonly templateName?: string;
}

export interface TemplateView {
	readonly id: string;
	readonly name: string;
	readonly prettyName?: string | null;
	readonly category: TemplateCategory;
	readonly locale: string;
	readonly status: "approved" | "pending" | "rejected" | "paused";
	readonly variables: readonly string[];
	readonly preview: string;
	readonly lastSyncedAt: string;
	readonly workspaceDisplayOrder?: number | null;
	readonly workspaceHidden?: boolean;
}

export interface CampaignView {
	readonly id: string;
	readonly name: string;
	readonly audience: string;
	readonly status: "draft" | "scheduled" | "running" | "paused" | "completed";
	readonly sendStartAt?: string;
	readonly messageTemplate: string;
	readonly sentCount: number;
	readonly deliveredCount: number;
	readonly failedCount: number;
}

export interface JourneyView {
	readonly id: string;
	readonly name: string;
	readonly trigger: string;
	readonly version: number;
	readonly status: "draft" | "active" | "paused";
	readonly lastPublishedAt?: string;
}

export interface ConversationView {
	readonly id: string;
	readonly contact: ContactView;
	readonly subject: string;
	readonly assignmentStatus: "unassigned" | "assigned" | "escalated";
	readonly status: "open" | "pending" | "needs_template" | "resolved";
	readonly assignee?: {
		readonly id: string;
		readonly name: string;
		readonly email: string;
		readonly role: "admin" | "manager" | "agent" | "analyst";
		readonly avatar?: string;
	};
	readonly queue: string;
	readonly unreadCount: number;
	readonly lastMessageAt: string;
	readonly serviceWindowClosesAt: string;
	readonly serviceWindowState: "open" | "template_only";
	readonly draftError?: string;
	readonly tags: readonly TagView[];
	readonly notes: readonly NoteView[];
	readonly quickActions: readonly {
		readonly id: string;
		readonly label: string;
		readonly description: string;
		readonly tone: "neutral" | "success" | "warning" | "danger";
		readonly templateId?: string;
	}[];
	readonly messages: readonly MessageView[];
}

export interface RuntimeStatusView {
	readonly buildVersion: string;
	readonly environment: "development" | "preview" | "production";
	readonly providerApiVersion: string;
	readonly webhookMode: "mock" | "supabase";
	readonly queueBacklog: number;
	readonly failedWebhookCount: number;
	readonly activeCampaigns: number;
	readonly providerLatencyMsP50: number;
	readonly providerLatencyMsP95: number;
}

export interface AppendOutboundMessageInput {
	readonly body: string;
	readonly sendMode?: "freeform" | "template" | "interactive" | "media";
	readonly templateName?: string;
}

export interface RecordWebhookEventInput {
	readonly workspaceId?: string;
	readonly channelId?: string;
	readonly phoneNumberId?: string; // BORD-157: used for workspace routing lookup
	readonly wabaId?: string; // used for template lifecycle webhook workspace routing
	readonly source: string;
	readonly direction?: WebhookDirection;
	readonly topic?: string;
	readonly deliveryId?: string;
	readonly dedupeKey?: string;
	readonly signatureHeader?: string;
	readonly signatureValid?: boolean;
	readonly processingStatus?: WebhookProcessingStatus;
	readonly attemptCount?: number;
	readonly lastError?: string;
	readonly requestHeaders?: Json;
	readonly rawBody?: string;
	readonly payload: Json;
	readonly traceId?: string; // BORD-207: correlation ID propagated from ingress
}
