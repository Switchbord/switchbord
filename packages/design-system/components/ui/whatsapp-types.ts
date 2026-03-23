export type WhatsAppMessageDirection = "inbound" | "outbound";

export type WhatsAppMessageStatus =
  | "queued"
  | "sent"
  | "delivered"
  | "read"
  | "failed";

export interface WhatsAppMessage {
  readonly id: string;
  readonly body: string;
  readonly direction: WhatsAppMessageDirection;
  readonly status: WhatsAppMessageStatus;
  readonly timestamp: string;
  readonly templateName?: string;
}

export interface WhatsAppConversation {
  readonly id: string;
  readonly contactName: string;
  readonly phone: string;
  readonly status: "open" | "waiting" | "resolved";
  readonly unread: number;
  readonly lastMessage: string;
  readonly lastActivity: string;
  readonly tags: readonly string[];
  readonly messages: readonly WhatsAppMessage[];
}

export interface WhatsAppTemplate {
  readonly id: string;
  readonly name: string;
  readonly language: string;
  readonly preview: string;
  readonly components: readonly string[];
  readonly enabled: boolean;
}
