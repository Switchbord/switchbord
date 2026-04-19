/**
 * BORD-87: Interactive message types for WhatsApp Cloud API
 *
 * Quick reply buttons (max 3) and list messages.
 */

// ─── Quick Reply ───

/** A single quick reply button. */
export interface QuickReplyButton {
	readonly id: string;
	readonly title: string;
}

// ─── List Message ───

/** A single row inside a list section. */
export interface ListRow {
	readonly id: string;
	readonly title: string;
	readonly description?: string;
}

/** A section inside a list message. */
export interface ListSection {
	readonly title: string;
	readonly rows: readonly ListRow[];
}

// ─── Interactive Message Union ───

/** An interactive message with up to 3 quick reply buttons. */
export interface QuickReplyMessage {
	readonly type: "quick_reply";
	readonly body: string;
	readonly buttons: readonly QuickReplyButton[];
}

/** An interactive list message with selectable sections. */
export interface ListMessage {
	readonly type: "list";
	readonly body: string;
	readonly button_text: string;
	readonly sections: readonly ListSection[];
}

/** Union of all interactive message types. */
export type InteractiveMessage = QuickReplyMessage | ListMessage;
