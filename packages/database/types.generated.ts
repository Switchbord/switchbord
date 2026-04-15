export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  public: {
    Tables: {
      api_keys: {
        Row: {
          created_at: string
          created_by: string
          expires_at: string | null
          id: string
          key_hash: string
          key_prefix: string
          last_used_at: string | null
          name: string
          revoked_at: string | null
          scope: Database["public"]["Enums"]["api_key_scope"]
          workspace_id: string
        }
        Insert: {
          created_at?: string
          created_by: string
          expires_at?: string | null
          id?: string
          key_hash: string
          key_prefix: string
          last_used_at?: string | null
          name: string
          revoked_at?: string | null
          scope?: Database["public"]["Enums"]["api_key_scope"]
          workspace_id: string
        }
        Update: {
          created_at?: string
          created_by?: string
          expires_at?: string | null
          id?: string
          key_hash?: string
          key_prefix?: string
          last_used_at?: string | null
          name?: string
          revoked_at?: string | null
          scope?: Database["public"]["Enums"]["api_key_scope"]
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "api_keys_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      audit_logs: {
        Row: {
          action: string
          actor_type: string
          actor_user_id: string | null
          after_state: Json
          before_state: Json
          created_at: string
          entity_id: string | null
          entity_type: string
          id: number
          metadata: Json
          workspace_id: string | null
        }
        Insert: {
          action: string
          actor_type?: string
          actor_user_id?: string | null
          after_state?: Json
          before_state?: Json
          created_at?: string
          entity_id?: string | null
          entity_type: string
          id?: number
          metadata?: Json
          workspace_id?: string | null
        }
        Update: {
          action?: string
          actor_type?: string
          actor_user_id?: string | null
          after_state?: Json
          before_state?: Json
          created_at?: string
          entity_id?: string | null
          entity_type?: string
          id?: number
          metadata?: Json
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "audit_logs_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      campaign_recipients: {
        Row: {
          attempt_count: number
          campaign_id: string
          contact_id: string
          created_at: string
          delivered_at: string | null
          error_code: string | null
          error_message: string | null
          failed_at: string | null
          id: string
          last_attempt_at: string | null
          message_id: string | null
          read_at: string | null
          status: Database["public"]["Enums"]["message_status"]
          updated_at: string
          workspace_id: string
        }
        Insert: {
          attempt_count?: number
          campaign_id: string
          contact_id: string
          created_at?: string
          delivered_at?: string | null
          error_code?: string | null
          error_message?: string | null
          failed_at?: string | null
          id?: string
          last_attempt_at?: string | null
          message_id?: string | null
          read_at?: string | null
          status?: Database["public"]["Enums"]["message_status"]
          updated_at?: string
          workspace_id: string
        }
        Update: {
          attempt_count?: number
          campaign_id?: string
          contact_id?: string
          created_at?: string
          delivered_at?: string | null
          error_code?: string | null
          error_message?: string | null
          failed_at?: string | null
          id?: string
          last_attempt_at?: string | null
          message_id?: string | null
          read_at?: string | null
          status?: Database["public"]["Enums"]["message_status"]
          updated_at?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "campaign_recipients_campaign_id_fkey"
            columns: ["campaign_id"]
            isOneToOne: false
            referencedRelation: "campaigns"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "campaign_recipients_contact_id_fkey"
            columns: ["contact_id"]
            isOneToOne: false
            referencedRelation: "contacts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "campaign_recipients_message_id_fkey"
            columns: ["message_id"]
            isOneToOne: false
            referencedRelation: "messages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "campaign_recipients_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      campaigns: {
        Row: {
          audience: string
          channel_id: string
          created_at: string
          created_by: string | null
          id: string
          metadata: Json
          name: string
          send_start_at: string | null
          status: Database["public"]["Enums"]["campaign_status"]
          template_id: string | null
          updated_at: string
          workspace_id: string
        }
        Insert: {
          audience?: string
          channel_id: string
          created_at?: string
          created_by?: string | null
          id?: string
          metadata?: Json
          name: string
          send_start_at?: string | null
          status?: Database["public"]["Enums"]["campaign_status"]
          template_id?: string | null
          updated_at?: string
          workspace_id: string
        }
        Update: {
          audience?: string
          channel_id?: string
          created_at?: string
          created_by?: string | null
          id?: string
          metadata?: Json
          name?: string
          send_start_at?: string | null
          status?: Database["public"]["Enums"]["campaign_status"]
          template_id?: string | null
          updated_at?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "campaigns_channel_id_fkey"
            columns: ["channel_id"]
            isOneToOne: false
            referencedRelation: "channels"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "campaigns_template_id_fkey"
            columns: ["template_id"]
            isOneToOne: false
            referencedRelation: "templates"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "campaigns_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      channels: {
        Row: {
          created_at: string
          display_name: string | null
          id: string
          is_active: boolean
          metadata: Json
          phone_number_e164: string
          phone_number_id: string
          provider: string
          quality_rating: string | null
          throughput_tier: string | null
          updated_at: string
          waba_id: string
          workspace_id: string
        }
        Insert: {
          created_at?: string
          display_name?: string | null
          id?: string
          is_active?: boolean
          metadata?: Json
          phone_number_e164: string
          phone_number_id: string
          provider?: string
          quality_rating?: string | null
          throughput_tier?: string | null
          updated_at?: string
          waba_id: string
          workspace_id: string
        }
        Update: {
          created_at?: string
          display_name?: string | null
          id?: string
          is_active?: boolean
          metadata?: Json
          phone_number_e164?: string
          phone_number_id?: string
          provider?: string
          quality_rating?: string | null
          throughput_tier?: string | null
          updated_at?: string
          waba_id?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "channels_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      contact_tag_links: {
        Row: {
          contact_id: string
          created_at: string
          tag_id: string
        }
        Insert: {
          contact_id: string
          created_at?: string
          tag_id: string
        }
        Update: {
          contact_id?: string
          created_at?: string
          tag_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "contact_tag_links_contact_id_fkey"
            columns: ["contact_id"]
            isOneToOne: false
            referencedRelation: "contacts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "contact_tag_links_tag_id_fkey"
            columns: ["tag_id"]
            isOneToOne: false
            referencedRelation: "tags"
            referencedColumns: ["id"]
          },
        ]
      }
      contacts: {
        Row: {
          created_at: string
          email: string | null
          external_reference_id: string | null
          id: string
          last_inbound_at: string | null
          last_outbound_at: string | null
          lifetime_value_cents: number
          locale: string
          metadata: Json
          name: string | null
          phone_e164: string
          subscriber_status: Database["public"]["Enums"]["opt_in_status"]
          total_orders: number
          updated_at: string
          wa_id: string | null
          workspace_id: string
        }
        Insert: {
          created_at?: string
          email?: string | null
          external_reference_id?: string | null
          id?: string
          last_inbound_at?: string | null
          last_outbound_at?: string | null
          lifetime_value_cents?: number
          locale?: string
          metadata?: Json
          name?: string | null
          phone_e164: string
          subscriber_status?: Database["public"]["Enums"]["opt_in_status"]
          total_orders?: number
          updated_at?: string
          wa_id?: string | null
          workspace_id: string
        }
        Update: {
          created_at?: string
          email?: string | null
          external_reference_id?: string | null
          id?: string
          last_inbound_at?: string | null
          last_outbound_at?: string | null
          lifetime_value_cents?: number
          locale?: string
          metadata?: Json
          name?: string | null
          phone_e164?: string
          subscriber_status?: Database["public"]["Enums"]["opt_in_status"]
          total_orders?: number
          updated_at?: string
          wa_id?: string | null
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "contacts_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      conversations: {
        Row: {
          assignee_user_id: string | null
          channel_id: string
          contact_id: string
          created_at: string
          id: string
          last_message_at: string
          metadata: Json
          queue: string
          service_window_closes_at: string | null
          service_window_state: Database["public"]["Enums"]["service_window_state"]
          status: Database["public"]["Enums"]["conversation_status"]
          subject: string
          tags: string[]
          unread_count: number
          updated_at: string
          workspace_id: string
        }
        Insert: {
          assignee_user_id?: string | null
          channel_id: string
          contact_id: string
          created_at?: string
          id?: string
          last_message_at?: string
          metadata?: Json
          queue?: string
          service_window_closes_at?: string | null
          service_window_state?: Database["public"]["Enums"]["service_window_state"]
          status?: Database["public"]["Enums"]["conversation_status"]
          subject?: string
          tags?: string[]
          unread_count?: number
          updated_at?: string
          workspace_id: string
        }
        Update: {
          assignee_user_id?: string | null
          channel_id?: string
          contact_id?: string
          created_at?: string
          id?: string
          last_message_at?: string
          metadata?: Json
          queue?: string
          service_window_closes_at?: string | null
          service_window_state?: Database["public"]["Enums"]["service_window_state"]
          status?: Database["public"]["Enums"]["conversation_status"]
          subject?: string
          tags?: string[]
          unread_count?: number
          updated_at?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "conversations_channel_id_fkey"
            columns: ["channel_id"]
            isOneToOne: false
            referencedRelation: "channels"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "conversations_contact_id_fkey"
            columns: ["contact_id"]
            isOneToOne: false
            referencedRelation: "contacts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "conversations_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      journeys: {
        Row: {
          created_at: string
          created_by: string | null
          definition: Json
          id: string
          last_published_at: string | null
          name: string
          status: Database["public"]["Enums"]["journey_status"]
          trigger: string
          updated_at: string
          updated_by: string | null
          version: number
          workspace_id: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          definition?: Json
          id?: string
          last_published_at?: string | null
          name: string
          status?: Database["public"]["Enums"]["journey_status"]
          trigger: string
          updated_at?: string
          updated_by?: string | null
          version?: number
          workspace_id: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          definition?: Json
          id?: string
          last_published_at?: string | null
          name?: string
          status?: Database["public"]["Enums"]["journey_status"]
          trigger?: string
          updated_at?: string
          updated_by?: string | null
          version?: number
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "journeys_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      message_events: {
        Row: {
          created_at: string
          event_type: string
          id: number
          message_id: string
          payload: Json
          provider_event_id: string | null
          workspace_id: string
        }
        Insert: {
          created_at?: string
          event_type: string
          id?: number
          message_id: string
          payload?: Json
          provider_event_id?: string | null
          workspace_id: string
        }
        Update: {
          created_at?: string
          event_type?: string
          id?: number
          message_id?: string
          payload?: Json
          provider_event_id?: string | null
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "message_events_message_id_fkey"
            columns: ["message_id"]
            isOneToOne: false
            referencedRelation: "messages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "message_events_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      messages: {
        Row: {
          author_label: string
          body: string
          channel_id: string
          client_message_id: string | null
          contact_id: string
          conversation_id: string
          created_at: string
          direction: Database["public"]["Enums"]["message_direction"]
          error_code: string | null
          id: string
          payload: Json
          provider_message_id: string | null
          send_mode: string
          status: Database["public"]["Enums"]["message_status"]
          template_name: string | null
          updated_at: string
          workspace_id: string
        }
        Insert: {
          author_label?: string
          body?: string
          channel_id: string
          client_message_id?: string | null
          contact_id: string
          conversation_id: string
          created_at?: string
          direction: Database["public"]["Enums"]["message_direction"]
          error_code?: string | null
          id?: string
          payload?: Json
          provider_message_id?: string | null
          send_mode?: string
          status?: Database["public"]["Enums"]["message_status"]
          template_name?: string | null
          updated_at?: string
          workspace_id: string
        }
        Update: {
          author_label?: string
          body?: string
          channel_id?: string
          client_message_id?: string | null
          contact_id?: string
          conversation_id?: string
          created_at?: string
          direction?: Database["public"]["Enums"]["message_direction"]
          error_code?: string | null
          id?: string
          payload?: Json
          provider_message_id?: string | null
          send_mode?: string
          status?: Database["public"]["Enums"]["message_status"]
          template_name?: string | null
          updated_at?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "messages_channel_id_fkey"
            columns: ["channel_id"]
            isOneToOne: false
            referencedRelation: "channels"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "messages_contact_id_fkey"
            columns: ["contact_id"]
            isOneToOne: false
            referencedRelation: "contacts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "messages_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "conversations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "messages_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      outbox_jobs: {
        Row: {
          attempt_count: number
          created_at: string
          dedupe_key: string | null
          finished_at: string | null
          id: string
          job_type: string
          last_error: string | null
          max_attempts: number
          payload: Json
          priority: number
          result: Json
          scheduled_at: string
          started_at: string | null
          status: Database["public"]["Enums"]["outbox_job_status"]
          updated_at: string
          workspace_id: string
        }
        Insert: {
          attempt_count?: number
          created_at?: string
          dedupe_key?: string | null
          finished_at?: string | null
          id?: string
          job_type: string
          last_error?: string | null
          max_attempts?: number
          payload?: Json
          priority?: number
          result?: Json
          scheduled_at?: string
          started_at?: string | null
          status?: Database["public"]["Enums"]["outbox_job_status"]
          updated_at?: string
          workspace_id: string
        }
        Update: {
          attempt_count?: number
          created_at?: string
          dedupe_key?: string | null
          finished_at?: string | null
          id?: string
          job_type?: string
          last_error?: string | null
          max_attempts?: number
          payload?: Json
          priority?: number
          result?: Json
          scheduled_at?: string
          started_at?: string | null
          status?: Database["public"]["Enums"]["outbox_job_status"]
          updated_at?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "outbox_jobs_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      tags: {
        Row: {
          created_at: string
          id: string
          label: string
          tone: Database["public"]["Enums"]["tag_tone"]
          workspace_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          label: string
          tone?: Database["public"]["Enums"]["tag_tone"]
          workspace_id: string
        }
        Update: {
          created_at?: string
          id?: string
          label?: string
          tone?: Database["public"]["Enums"]["tag_tone"]
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "tags_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      templates: {
        Row: {
          category: Database["public"]["Enums"]["template_category"]
          channel_id: string | null
          components: Json
          created_at: string
          id: string
          last_synced_at: string
          locale: string
          meta_template_id: string | null
          name: string
          preview: string
          rejection_reason: string | null
          status: Database["public"]["Enums"]["template_status"]
          updated_at: string
          variables: string[]
          workspace_id: string
        }
        Insert: {
          category: Database["public"]["Enums"]["template_category"]
          channel_id?: string | null
          components?: Json
          created_at?: string
          id?: string
          last_synced_at?: string
          locale: string
          meta_template_id?: string | null
          name: string
          preview?: string
          rejection_reason?: string | null
          status?: Database["public"]["Enums"]["template_status"]
          updated_at?: string
          variables?: string[]
          workspace_id: string
        }
        Update: {
          category?: Database["public"]["Enums"]["template_category"]
          channel_id?: string | null
          components?: Json
          created_at?: string
          id?: string
          last_synced_at?: string
          locale?: string
          meta_template_id?: string | null
          name?: string
          preview?: string
          rejection_reason?: string | null
          status?: Database["public"]["Enums"]["template_status"]
          updated_at?: string
          variables?: string[]
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "templates_channel_id_fkey"
            columns: ["channel_id"]
            isOneToOne: false
            referencedRelation: "channels"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "templates_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      webhook_events: {
        Row: {
          attempt_count: number
          channel_id: string | null
          dead_letter_at: string | null
          dedupe_key: string | null
          delivery_id: string | null
          direction: Database["public"]["Enums"]["webhook_direction"]
          id: string
          last_error: string | null
          payload: Json
          processed_at: string | null
          processing_status: Database["public"]["Enums"]["webhook_processing_status"]
          raw_body: string | null
          received_at: string
          request_headers: Json
          signature_header: string | null
          signature_valid: boolean
          source: string
          topic: string | null
          workspace_id: string | null
        }
        Insert: {
          attempt_count?: number
          channel_id?: string | null
          dead_letter_at?: string | null
          dedupe_key?: string | null
          delivery_id?: string | null
          direction?: Database["public"]["Enums"]["webhook_direction"]
          id?: string
          last_error?: string | null
          payload: Json
          processed_at?: string | null
          processing_status?: Database["public"]["Enums"]["webhook_processing_status"]
          raw_body?: string | null
          received_at?: string
          request_headers?: Json
          signature_header?: string | null
          signature_valid?: boolean
          source?: string
          topic?: string | null
          workspace_id?: string | null
        }
        Update: {
          attempt_count?: number
          channel_id?: string | null
          dead_letter_at?: string | null
          dedupe_key?: string | null
          delivery_id?: string | null
          direction?: Database["public"]["Enums"]["webhook_direction"]
          id?: string
          last_error?: string | null
          payload?: Json
          processed_at?: string | null
          processing_status?: Database["public"]["Enums"]["webhook_processing_status"]
          raw_body?: string | null
          received_at?: string
          request_headers?: Json
          signature_header?: string | null
          signature_valid?: boolean
          source?: string
          topic?: string | null
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "webhook_events_channel_id_fkey"
            columns: ["channel_id"]
            isOneToOne: false
            referencedRelation: "channels"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "webhook_events_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      workspace_invites: {
        Row: {
          accepted_at: string | null
          accepted_by_user_id: string | null
          created_at: string
          email: string
          expires_at: string | null
          id: string
          invited_by_user_id: string | null
          revoked_at: string | null
          role: Database["public"]["Enums"]["member_role"]
          status: string
          updated_at: string
          workspace_id: string
        }
        Insert: {
          accepted_at?: string | null
          accepted_by_user_id?: string | null
          created_at?: string
          email: string
          expires_at?: string | null
          id?: string
          invited_by_user_id?: string | null
          revoked_at?: string | null
          role?: Database["public"]["Enums"]["member_role"]
          status?: string
          updated_at?: string
          workspace_id: string
        }
        Update: {
          accepted_at?: string | null
          accepted_by_user_id?: string | null
          created_at?: string
          email?: string
          expires_at?: string | null
          id?: string
          invited_by_user_id?: string | null
          revoked_at?: string | null
          role?: Database["public"]["Enums"]["member_role"]
          status?: string
          updated_at?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "workspace_invites_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      workspace_members: {
        Row: {
          created_at: string
          role: Database["public"]["Enums"]["member_role"]
          user_id: string
          workspace_id: string
        }
        Insert: {
          created_at?: string
          role?: Database["public"]["Enums"]["member_role"]
          user_id: string
          workspace_id: string
        }
        Update: {
          created_at?: string
          role?: Database["public"]["Enums"]["member_role"]
          user_id?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "workspace_members_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      workspaces: {
        Row: {
          created_at: string
          id: string
          llm_pii_pseudonymization_enabled: boolean
          llm_pii_pseudonymization_level: string
          locale: string
          metadata: Json
          name: string
          slug: string
          timezone: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          id?: string
          llm_pii_pseudonymization_enabled?: boolean
          llm_pii_pseudonymization_level?: string
          locale?: string
          metadata?: Json
          name: string
          slug: string
          timezone?: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          llm_pii_pseudonymization_enabled?: boolean
          llm_pii_pseudonymization_level?: string
          locale?: string
          metadata?: Json
          name?: string
          slug?: string
          timezone?: string
          updated_at?: string
        }
        Relationships: []
      }
      ai_threads: {
        Row: {
          id: string
          workspace_id: string
          user_id: string | null
          title: string | null
          context_type: string | null
          context_id: string | null
          message_count: number
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          workspace_id: string
          user_id?: string | null
          title?: string | null
          context_type?: string | null
          context_id?: string | null
          message_count?: number
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          workspace_id?: string
          user_id?: string | null
          title?: string | null
          context_type?: string | null
          context_id?: string | null
          message_count?: number
          created_at?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "ai_threads_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      ai_thread_messages: {
        Row: {
          id: string
          thread_id: string
          role: string
          content: string
          tool_name: string | null
          tool_call_id: string | null
          input_tokens: number | null
          output_tokens: number | null
          created_at: string
        }
        Insert: {
          id?: string
          thread_id: string
          role: string
          content: string
          tool_name?: string | null
          tool_call_id?: string | null
          input_tokens?: number | null
          output_tokens?: number | null
          created_at?: string
        }
        Update: {
          id?: string
          thread_id?: string
          role?: string
          content?: string
          tool_name?: string | null
          tool_call_id?: string | null
          input_tokens?: number | null
          output_tokens?: number | null
          created_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "ai_thread_messages_thread_id_fkey"
            columns: ["thread_id"]
            isOneToOne: false
            referencedRelation: "ai_threads"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      accept_workspace_invite: {
        Args: { target_invite_id: string; target_user_id: string }
        Returns: Database["public"]["Enums"]["member_role"]
      }
      claim_next_outbox_job: {
        Args: { p_workspace_id?: string }
        Returns: {
          attempt_count: number
          created_at: string
          dedupe_key: string | null
          finished_at: string | null
          id: string
          job_type: string
          last_error: string | null
          max_attempts: number
          payload: Json
          priority: number
          result: Json
          scheduled_at: string
          started_at: string | null
          status: Database["public"]["Enums"]["outbox_job_status"]
          updated_at: string
          workspace_id: string
        }[]
        SetofOptions: {
          from: "*"
          to: "outbox_jobs"
          isOneToOne: false
          isSetofReturn: true
        }
      }
    }
    Enums: {
      api_key_scope: "management" | "data_read" | "data_write" | "webhook"
      campaign_status:
        | "draft"
        | "scheduled"
        | "running"
        | "paused"
        | "completed"
        | "cancelled"
        | "failed"
        | "archived"
      conversation_status: "open" | "waiting" | "resolved" | "archived"
      journey_status: "draft" | "active" | "paused" | "archived"
      member_role:
        | "owner"
        | "admin"
        | "agent"
        | "analyst"
        | "developer"
        | "viewer"
      message_direction: "inbound" | "outbound" | "system"
      message_status:
        | "draft"
        | "queued"
        | "accepted"
        | "sent"
        | "delivered"
        | "read"
        | "failed"
      opt_in_status: "subscribed" | "unsubscribed" | "pending"
      outbox_job_status:
        | "pending"
        | "running"
        | "completed"
        | "failed"
        | "cancelled"
      service_window_state: "open" | "template_only"
      tag_tone: "neutral" | "success" | "warning" | "danger" | "accent"
      template_category: "marketing" | "utility" | "authentication"
      template_status:
        | "draft"
        | "pending_approval"
        | "approved"
        | "rejected"
        | "paused"
        | "disabled"
      webhook_direction: "inbound" | "outbound"
      webhook_processing_status:
        | "received"
        | "validated"
        | "queued"
        | "processed"
        | "failed"
        | "dead_letter"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      api_key_scope: ["management", "data_read", "data_write", "webhook"],
      campaign_status: [
        "draft",
        "scheduled",
        "running",
        "paused",
        "completed",
        "cancelled",
        "failed",
        "archived",
      ],
      conversation_status: ["open", "waiting", "resolved", "archived"],
      journey_status: ["draft", "active", "paused", "archived"],
      member_role: [
        "owner",
        "admin",
        "agent",
        "analyst",
        "developer",
        "viewer",
      ],
      message_direction: ["inbound", "outbound", "system"],
      message_status: [
        "draft",
        "queued",
        "accepted",
        "sent",
        "delivered",
        "read",
        "failed",
      ],
      opt_in_status: ["subscribed", "unsubscribed", "pending"],
      outbox_job_status: [
        "pending",
        "running",
        "completed",
        "failed",
        "cancelled",
      ],
      service_window_state: ["open", "template_only"],
      tag_tone: ["neutral", "success", "warning", "danger", "accent"],
      template_category: ["marketing", "utility", "authentication"],
      template_status: [
        "draft",
        "pending_approval",
        "approved",
        "rejected",
        "paused",
        "disabled",
      ],
      webhook_direction: ["inbound", "outbound"],
      webhook_processing_status: [
        "received",
        "validated",
        "queued",
        "processed",
        "failed",
        "dead_letter",
      ],
    },
  },
} as const

