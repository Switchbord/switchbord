/**
 * BORD-86: Rich media message types for WhatsApp Cloud API
 *
 * Image, video, document, and audio messages.
 */

/** The type of rich media message. */
export type MediaType = "image" | "video" | "document" | "audio";

/** A rich media message payload. */
export interface MediaMessage {
	readonly type: MediaType;
	readonly url: string;
	readonly caption?: string;
	readonly filename?: string;
}
