export type Json =
	| string
	| number
	| boolean
	| null
	| { [key: string]: Json | undefined }
	| Json[];

export type MemberRole =
	| "owner"
	| "admin"
	| "agent"
	| "analyst"
	| "developer"
	| "viewer";

export type OptInStatus = "subscribed" | "unsubscribed" | "pending";
export type ConversationStatus = "open" | "waiting" | "resolved" | "archived";
export type MessageDirection = "inbound" | "outbound" | "system";
export type MessageStatus =
	| "draft"
	| "queued"
	| "accepted"
	| "sent"
	| "delivered"
	| "read"
	| "failed";
export type ServiceWindowState = "open" | "template_only";
export type TemplateCategory = "marketing" | "utility" | "authentication";
export type TemplateStatus =
	| "draft"
	| "pending_approval"
	| "approved"
	| "rejected"
	| "paused"
	| "disabled";
export type JourneyStatus = "draft" | "active" | "paused" | "archived";
export type CampaignStatus =
	| "draft"
	| "scheduled"
	| "running"
	| "paused"
	| "completed"
	| "cancelled"
	| "failed"
	| "archived";
export type WebhookDirection = "inbound" | "outbound";
export type WebhookProcessingStatus =
	| "received"
	| "validated"
	| "queued"
	| "processed"
	| "failed"
	| "dead_letter";
export type OutboxJobStatus =
	| "pending"
	| "running"
	| "completed"
	| "failed"
	| "cancelled";
export type TagTone = "neutral" | "success" | "warning" | "danger" | "accent";

export interface Database {
	public: {
		Tables: {
			workspaces: {
				Row: {
					id: string;
					slug: string;
					name: string;
					timezone: string;
					locale: string;
					metadata: Json;
					created_at: string;
					updated_at: string;
				};
				Insert: {
					id?: string;
					slug: string;
					name: string;
					timezone?: string;
					locale?: string;
					metadata?: Json;
					created_at?: string;
					updated_at?: string;
				};
				Update: {
					slug?: string;
					name?: string;
					timezone?: string;
					locale?: string;
					metadata?: Json;
					updated_at?: string;
				};
			};
			workspace_members: {
				Row: {
					workspace_id: string;
					user_id: string;
					role: MemberRole;
					created_at: string;
				};
				Insert: {
					workspace_id: string;
					user_id: string;
					role?: MemberRole;
					created_at?: string;
				};
				Update: {
					role?: MemberRole;
				};
			};
			workspace_invites: {
				Row: {
					id: string;
					workspace_id: string;
					email: string;
					role: MemberRole;
					status: "pending" | "accepted" | "revoked" | "expired";
					invited_by_user_id: string | null;
					accepted_by_user_id: string | null;
					expires_at: string | null;
					accepted_at: string | null;
					revoked_at: string | null;
					created_at: string;
					updated_at: string;
				};
				Insert: {
					id?: string;
					workspace_id: string;
					email: string;
					role?: MemberRole;
					status?: "pending" | "accepted" | "revoked" | "expired";
					invited_by_user_id?: string | null;
					accepted_by_user_id?: string | null;
					expires_at?: string | null;
					accepted_at?: string | null;
					revoked_at?: string | null;
					created_at?: string;
					updated_at?: string;
				};
				Update: {
					email?: string;
					role?: MemberRole;
					status?: "pending" | "accepted" | "revoked" | "expired";
					invited_by_user_id?: string | null;
					accepted_by_user_id?: string | null;
					expires_at?: string | null;
					accepted_at?: string | null;
					revoked_at?: string | null;
					updated_at?: string;
				};
			};
			channels: {
				Row: {
					id: string;
					workspace_id: string;
					provider: "meta_whatsapp_cloud";
					waba_id: string;
					phone_number_id: string;
					phone_number_e164: string;
					display_name: string | null;
					quality_rating: string | null;
					throughput_tier: string | null;
					is_active: boolean;
					metadata: Json;
					created_at: string;
					updated_at: string;
				};
				Insert: {
					id?: string;
					workspace_id: string;
					provider?: "meta_whatsapp_cloud";
					waba_id: string;
					phone_number_id: string;
					phone_number_e164: string;
					display_name?: string | null;
					quality_rating?: string | null;
					throughput_tier?: string | null;
					is_active?: boolean;
					metadata?: Json;
					created_at?: string;
					updated_at?: string;
				};
				Update: {
					display_name?: string | null;
					quality_rating?: string | null;
					throughput_tier?: string | null;
					is_active?: boolean;
					metadata?: Json;
					updated_at?: string;
				};
			};
			tags: {
				Row: {
					id: string;
					workspace_id: string;
					label: string;
					tone: TagTone;
					created_at: string;
				};
				Insert: {
					id?: string;
					workspace_id: string;
					label: string;
					tone?: TagTone;
					created_at?: string;
				};
				Update: {
					label?: string;
					tone?: TagTone;
				};
			};
			contacts: {
				Row: {
					id: string;
					workspace_id: string;
					external_reference_id: string | null;
					phone_e164: string;
					wa_id: string | null;
					name: string | null;
					email: string | null;
					locale: string;
					subscriber_status: OptInStatus;
					total_orders: number;
					lifetime_value_cents: number;
					last_inbound_at: string | null;
					last_outbound_at: string | null;
					metadata: Json;
					created_at: string;
					updated_at: string;
				};
				Insert: {
					id?: string;
					workspace_id: string;
					external_reference_id?: string | null;
					phone_e164: string;
					wa_id?: string | null;
					name?: string | null;
					email?: string | null;
					locale?: string;
					subscriber_status?: OptInStatus;
					total_orders?: number;
					lifetime_value_cents?: number;
					last_inbound_at?: string | null;
					last_outbound_at?: string | null;
					metadata?: Json;
					created_at?: string;
					updated_at?: string;
				};
				Update: {
					external_reference_id?: string | null;
					wa_id?: string | null;
					name?: string | null;
					email?: string | null;
					locale?: string;
					subscriber_status?: OptInStatus;
					total_orders?: number;
					lifetime_value_cents?: number;
					last_inbound_at?: string | null;
					last_outbound_at?: string | null;
					metadata?: Json;
					updated_at?: string;
				};
			};
			contact_tag_links: {
				Row: {
					contact_id: string;
					tag_id: string;
					created_at: string;
				};
				Insert: {
					contact_id: string;
					tag_id: string;
					created_at?: string;
				};
				Update: Record<string, never>;
			};
			templates: {
				Row: {
					id: string;
					workspace_id: string;
					channel_id: string | null;
					name: string;
					locale: string;
					category: TemplateCategory;
					status: TemplateStatus;
					variables: string[];
					preview: string;
					meta_template_id: string | null;
					components: Json;
					rejection_reason: string | null;
					last_synced_at: string;
					created_at: string;
					updated_at: string;
				};
				Insert: {
					id?: string;
					workspace_id: string;
					channel_id?: string | null;
					name: string;
					locale: string;
					category: TemplateCategory;
					status?: TemplateStatus;
					variables?: string[];
					preview?: string;
					meta_template_id?: string | null;
					components?: Json;
					rejection_reason?: string | null;
					last_synced_at?: string;
					created_at?: string;
					updated_at?: string;
				};
				Update: {
					channel_id?: string | null;
					name?: string;
					locale?: string;
					category?: TemplateCategory;
					status?: TemplateStatus;
					variables?: string[];
					preview?: string;
					meta_template_id?: string | null;
					components?: Json;
					rejection_reason?: string | null;
					last_synced_at?: string;
					updated_at?: string;
				};
			};
			conversations: {
				Row: {
					id: string;
					workspace_id: string;
					channel_id: string;
					contact_id: string;
					subject: string;
					queue: string;
					status: ConversationStatus;
					assignee_user_id: string | null;
					unread_count: number;
					tags: string[];
					service_window_state: ServiceWindowState;
					service_window_closes_at: string | null;
					last_message_at: string;
					metadata: Json;
					created_at: string;
					updated_at: string;
				};
				Insert: {
					id?: string;
					workspace_id: string;
					channel_id: string;
					contact_id: string;
					subject?: string;
					queue?: string;
					status?: ConversationStatus;
					assignee_user_id?: string | null;
					unread_count?: number;
					tags?: string[];
					service_window_state?: ServiceWindowState;
					service_window_closes_at?: string | null;
					last_message_at?: string;
					metadata?: Json;
					created_at?: string;
					updated_at?: string;
				};
				Update: {
					subject?: string;
					queue?: string;
					status?: ConversationStatus;
					assignee_user_id?: string | null;
					unread_count?: number;
					tags?: string[];
					service_window_state?: ServiceWindowState;
					service_window_closes_at?: string | null;
					last_message_at?: string;
					metadata?: Json;
					updated_at?: string;
				};
			};
			messages: {
				Row: {
					id: string;
					workspace_id: string;
					conversation_id: string;
					channel_id: string;
					contact_id: string;
					provider_message_id: string | null;
					client_message_id: string | null;
					direction: MessageDirection;
					status: MessageStatus;
					send_mode: string;
					author_label: string;
					body: string;
					template_name: string | null;
					payload: Json;
					error_code: string | null;
					created_at: string;
					updated_at: string;
				};
				Insert: {
					id?: string;
					workspace_id: string;
					conversation_id: string;
					channel_id: string;
					contact_id: string;
					provider_message_id?: string | null;
					client_message_id?: string | null;
					direction: MessageDirection;
					status?: MessageStatus;
					send_mode?: string;
					author_label?: string;
					body?: string;
					template_name?: string | null;
					payload?: Json;
					error_code?: string | null;
					created_at?: string;
					updated_at?: string;
				};
				Update: {
					provider_message_id?: string | null;
					client_message_id?: string | null;
					status?: MessageStatus;
					send_mode?: string;
					author_label?: string;
					body?: string;
					template_name?: string | null;
					payload?: Json;
					error_code?: string | null;
					updated_at?: string;
				};
			};
			message_events: {
				Row: {
					id: number;
					workspace_id: string;
					message_id: string;
					event_type: string;
					provider_event_id: string | null;
					payload: Json;
					created_at: string;
				};
				Insert: {
					id?: number;
					workspace_id: string;
					message_id: string;
					event_type: string;
					provider_event_id?: string | null;
					payload?: Json;
					created_at?: string;
				};
				Update: {
					event_type?: string;
					provider_event_id?: string | null;
					payload?: Json;
				};
			};
			journeys: {
				Row: {
					id: string;
					workspace_id: string;
					name: string;
					trigger: string;
					version: number;
					status: JourneyStatus;
					definition: Json;
					last_published_at: string | null;
					created_by: string | null;
					updated_by: string | null;
					created_at: string;
					updated_at: string;
				};
				Insert: {
					id?: string;
					workspace_id: string;
					name: string;
					trigger: string;
					version?: number;
					status?: JourneyStatus;
					definition?: Json;
					last_published_at?: string | null;
					created_by?: string | null;
					updated_by?: string | null;
					created_at?: string;
					updated_at?: string;
				};
				Update: {
					name?: string;
					trigger?: string;
					version?: number;
					status?: JourneyStatus;
					definition?: Json;
					last_published_at?: string | null;
					updated_by?: string | null;
					updated_at?: string;
				};
			};
			campaigns: {
				Row: {
					id: string;
					workspace_id: string;
					channel_id: string;
					name: string;
					audience: string;
					status: CampaignStatus;
					template_id: string | null;
					send_start_at: string | null;
					metadata: Json;
					created_by: string | null;
					created_at: string;
					updated_at: string;
				};
				Insert: {
					id?: string;
					workspace_id: string;
					channel_id: string;
					name: string;
					audience?: string;
					status?: CampaignStatus;
					template_id?: string | null;
					send_start_at?: string | null;
					metadata?: Json;
					created_by?: string | null;
					created_at?: string;
					updated_at?: string;
				};
				Update: {
					name?: string;
					audience?: string;
					status?: CampaignStatus;
					template_id?: string | null;
					send_start_at?: string | null;
					metadata?: Json;
					updated_at?: string;
				};
			};
			campaign_recipients: {
				Row: {
					id: string;
					workspace_id: string;
					campaign_id: string;
					contact_id: string;
					message_id: string | null;
					status: MessageStatus;
					error_code: string | null;
					error_message: string | null;
					attempt_count: number;
					last_attempt_at: string | null;
					delivered_at: string | null;
					read_at: string | null;
					failed_at: string | null;
					created_at: string;
					updated_at: string;
				};
				Insert: {
					id?: string;
					workspace_id: string;
					campaign_id: string;
					contact_id: string;
					message_id?: string | null;
					status?: MessageStatus;
					error_code?: string | null;
					error_message?: string | null;
					attempt_count?: number;
					last_attempt_at?: string | null;
					delivered_at?: string | null;
					read_at?: string | null;
					failed_at?: string | null;
					created_at?: string;
					updated_at?: string;
				};
				Update: {
					message_id?: string | null;
					status?: MessageStatus;
					error_code?: string | null;
					error_message?: string | null;
					attempt_count?: number;
					last_attempt_at?: string | null;
					delivered_at?: string | null;
					read_at?: string | null;
					failed_at?: string | null;
					updated_at?: string;
				};
			};
			webhook_events: {
				Row: {
					id: string;
					workspace_id: string | null;
					channel_id: string | null;
					direction: WebhookDirection;
					source: string;
					topic: string | null;
					delivery_id: string | null;
					dedupe_key: string | null;
					signature_header: string | null;
					signature_valid: boolean;
					request_headers: Json;
					raw_body: string | null;
					payload: Json;
					processing_status: WebhookProcessingStatus;
					attempt_count: number;
					last_error: string | null;
					received_at: string;
					processed_at: string | null;
					dead_letter_at: string | null;
				};
				Insert: {
					id?: string;
					workspace_id?: string | null;
					channel_id?: string | null;
					direction?: WebhookDirection;
					source?: string;
					topic?: string | null;
					delivery_id?: string | null;
					dedupe_key?: string | null;
					signature_header?: string | null;
					signature_valid?: boolean;
					request_headers?: Json;
					raw_body?: string | null;
					payload: Json;
					processing_status?: WebhookProcessingStatus;
					attempt_count?: number;
					last_error?: string | null;
					received_at?: string;
					processed_at?: string | null;
					dead_letter_at?: string | null;
				};
				Update: {
					workspace_id?: string | null;
					channel_id?: string | null;
					topic?: string | null;
					dedupe_key?: string | null;
					signature_header?: string | null;
					signature_valid?: boolean;
					request_headers?: Json;
					raw_body?: string | null;
					processing_status?: WebhookProcessingStatus;
					attempt_count?: number;
					last_error?: string | null;
					processed_at?: string | null;
					dead_letter_at?: string | null;
				};
			};
			outbox_jobs: {
				Row: {
					id: string;
					workspace_id: string;
					job_type: string;
					status: OutboxJobStatus;
					priority: number;
					scheduled_at: string;
					started_at: string | null;
					finished_at: string | null;
					attempt_count: number;
					max_attempts: number;
					dedupe_key: string | null;
					payload: Json;
					result: Json;
					last_error: string | null;
					created_at: string;
					updated_at: string;
				};
				Insert: {
					id?: string;
					workspace_id: string;
					job_type: string;
					status?: OutboxJobStatus;
					priority?: number;
					scheduled_at?: string;
					started_at?: string | null;
					finished_at?: string | null;
					attempt_count?: number;
					max_attempts?: number;
					dedupe_key?: string | null;
					payload?: Json;
					result?: Json;
					last_error?: string | null;
					created_at?: string;
					updated_at?: string;
				};
				Update: {
					status?: OutboxJobStatus;
					priority?: number;
					scheduled_at?: string;
					started_at?: string | null;
					finished_at?: string | null;
					attempt_count?: number;
					max_attempts?: number;
					result?: Json;
					last_error?: string | null;
					updated_at?: string;
				};
			};
			audit_logs: {
				Row: {
					id: number;
					workspace_id: string | null;
					actor_user_id: string | null;
					actor_type: string;
					action: string;
					entity_type: string;
					entity_id: string | null;
					before_state: Json;
					after_state: Json;
					metadata: Json;
					created_at: string;
				};
				Insert: {
					id?: number;
					workspace_id?: string | null;
					actor_user_id?: string | null;
					actor_type?: string;
					action: string;
					entity_type: string;
					entity_id?: string | null;
					before_state?: Json;
					after_state?: Json;
					metadata?: Json;
					created_at?: string;
				};
				Update: never;
			};
		};
		Views: Record<string, never>;
		Functions: Record<string, never>;
		Enums: {
			member_role: MemberRole;
			opt_in_status: OptInStatus;
			conversation_status: ConversationStatus;
			message_direction: MessageDirection;
			message_status: MessageStatus;
			service_window_state: ServiceWindowState;
			template_category: TemplateCategory;
			template_status: TemplateStatus;
			journey_status: JourneyStatus;
			campaign_status: CampaignStatus;
			webhook_direction: WebhookDirection;
			webhook_processing_status: WebhookProcessingStatus;
			outbox_job_status: OutboxJobStatus;
			tag_tone: TagTone;
		};
		CompositeTypes: Record<string, never>;
	};
}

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
	readonly category: TemplateCategory;
	readonly locale: string;
	readonly status: "approved" | "pending" | "rejected" | "paused";
	readonly variables: readonly string[];
	readonly preview: string;
	readonly lastSyncedAt: string;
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
}
