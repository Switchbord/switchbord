import { describe, expect, it } from "vitest";
import { mapMessageRow } from "./conversations";

const makeRow = (overrides: Record<string, unknown> = {}) =>
	({
		id: "message-1",
		direction: "inbound",
		status: "delivered",
		send_mode: "freeform",
		author_label: "Customer",
		body: "[image] Storefront",
		created_at: "2026-04-26T12:00:00Z",
		provider_message_id: "wamid.image",
		template_name: null,
		error_code: null,
		payload: {},
		...overrides,
	}) as never;

describe("mapMessageRow", () => {
	it("derives outbound image attachment media from queued payload media fields", () => {
		const message = mapMessageRow(
			makeRow({
				direction: "outbound",
				send_mode: "media",
				body: "Capital = Speed",
				payload: {
					mediaUrl: "https://cdn.example.com/workspace-attachments/photo.jpeg",
					mediaType: "image",
					mediaCaption: "Capital = Speed",
					mediaFilename: "photo.jpeg",
				},
			}),
		);

		expect(message.media).toEqual({
			type: "image",
			url: "https://cdn.example.com/workspace-attachments/photo.jpeg",
			s3Key: undefined,
			mimeType: undefined,
			sha256: undefined,
			caption: "Capital = Speed",
			filename: "photo.jpeg",
			sizeBytes: undefined,
		});
	});

	it("derives outbound template image header media from templateComponents", () => {
		const message = mapMessageRow(
			makeRow({
				direction: "outbound",
				send_mode: "template",
				template_name: "futura_v10_inspiration_photos_b",
				body: "Ciao Maria",
				payload: {
					templateComponents: [
						{
							type: "header",
							parameters: [
								{
									type: "image",
									image: {
										link: "https://cdn.example.com/workspace-attachments/Futura1.jpeg",
									},
								},
							],
						},
					],
				},
			}),
		);

		expect(message.media).toEqual({
			type: "image",
			url: "https://cdn.example.com/workspace-attachments/Futura1.jpeg",
			s3Key: undefined,
			mimeType: undefined,
			sha256: undefined,
			caption: "Ciao Maria",
			filename: undefined,
			sizeBytes: undefined,
		});
	});

	it("maps inbound media columns into renderable message media", () => {
		const message = mapMessageRow(
			makeRow({
				media_type: "image",
				media_url: "https://cdn.example.com/message-media/ws/photo.jpg",
				media_s3_key: "message-media/ws/photo.jpg",
				media_mime_type: "image/jpeg",
				media_sha256: "abc123",
				media_caption: "Storefront",
				media_filename: null,
				media_size_bytes: 123_456,
			}),
		);

		expect(message.media).toEqual({
			type: "image",
			url: "https://cdn.example.com/message-media/ws/photo.jpg",
			s3Key: "message-media/ws/photo.jpg",
			mimeType: "image/jpeg",
			sha256: "abc123",
			caption: "Storefront",
			filename: undefined,
			sizeBytes: 123_456,
		});
	});

	it("derives image media from raw Meta payload when media columns are missing", () => {
		const message = mapMessageRow(
			makeRow({
				body: "[image - no caption]",
				payload: {
					messageType: "image",
					image: {
						id: "meta-media-1",
						mime_type: "image/png",
						sha256: "payload-sha",
						caption: "Fallback caption",
					},
				},
			}),
		);

		expect(message.media).toEqual({
			type: "image",
			url: undefined,
			s3Key: undefined,
			mimeType: "image/png",
			sha256: "payload-sha",
			caption: "Fallback caption",
			filename: undefined,
			sizeBytes: undefined,
		});
	});
});
