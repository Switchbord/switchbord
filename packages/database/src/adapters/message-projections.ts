import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Row } from "../../types";

type MessageMediaColumns = {
	readonly media_type: string | null;
	readonly media_url: string | null;
	readonly media_s3_key: string | null;
	readonly media_mime_type: string | null;
	readonly media_sha256: string | null;
	readonly media_caption: string | null;
	readonly media_filename: string | null;
	readonly media_size_bytes: number | null;
};

type DatabaseWithMessageMedia = Omit<Database, "public"> & {
	readonly public: Omit<Database["public"], "Tables"> & {
		readonly Tables: Omit<Database["public"]["Tables"], "messages"> & {
			readonly messages: Omit<
				Database["public"]["Tables"]["messages"],
				"Row"
			> & {
				readonly Row: Row<"messages"> & MessageMediaColumns;
			};
		};
	};
};

export const messageReadClient = (
	admin: SupabaseClient<Database>,
): SupabaseClient<DatabaseWithMessageMedia> =>
	admin as unknown as SupabaseClient<DatabaseWithMessageMedia>;

export const MESSAGE_LIST_PREVIEW_COLUMNS =
	"id, workspace_id, conversation_id, channel_id, contact_id, direction, status, send_mode, author_label, body, created_at, updated_at, provider_message_id, template_name, error_code, client_message_id, payload, media_type, media_url, media_s3_key, media_mime_type, media_sha256, media_caption, media_filename, media_size_bytes" as const;

export const MESSAGE_THREAD_COLUMNS = MESSAGE_LIST_PREVIEW_COLUMNS;

export const MESSAGE_CTWA_REFERRAL_COLUMNS =
	"workspace_id, conversation_id, direction, created_at, payload" as const;

export type MessageListPreviewRow = Pick<
	Row<"messages">,
	| "id"
	| "workspace_id"
	| "conversation_id"
	| "channel_id"
	| "contact_id"
	| "direction"
	| "status"
	| "send_mode"
	| "author_label"
	| "body"
	| "created_at"
	| "updated_at"
	| "provider_message_id"
	| "template_name"
	| "error_code"
	| "client_message_id"
	| "payload"
> & {
	readonly [K in keyof MessageMediaColumns]?: MessageMediaColumns[K];
};

export type MessageThreadRow = MessageListPreviewRow & {
	readonly payload: Row<"messages">["payload"];
};

export type MessageCtwaReferralRow = Pick<
	Row<"messages">,
	"workspace_id" | "conversation_id" | "direction" | "created_at" | "payload"
>;
