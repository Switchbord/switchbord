import { afterEach, describe, expect, it, vi } from "vitest";
import { mapMessageRow } from "../conversations";

// BORD-1109: UI-facing media URLs under STORAGE_PRIVATE_MEDIA.
const WS = "3f1c2b8e-1d2a-4c5b-9e7f-0a1b2c3d4e5f";
const LEGACY = "https://minio-legacy.example.up.railway.app";
const KEY = `${WS}/2026-07-08/wamid.HBgM-abc123de.jpg`;

const makeRow = (overrides: Record<string, unknown> = {}) =>
	({
		id: "message-1",
		direction: "inbound",
		status: "delivered",
		send_mode: "freeform",
		author_label: "Customer",
		body: "[image]",
		created_at: "2026-07-08T12:00:00Z",
		provider_message_id: "wamid.image",
		template_name: null,
		error_code: null,
		payload: {},
		...overrides,
	}) as never;

const stubS3Env = () => {
	vi.stubEnv("STORAGE_DRIVER", "aws_s3");
	vi.stubEnv("STORAGE_REGION", "eu-south-1");
	vi.stubEnv("STORAGE_BUCKET", "sb12-media-test-eu-south-1");
	vi.stubEnv("STORAGE_ENDPOINT", "");
	vi.stubEnv("STORAGE_PUBLIC_URL", "");
	vi.stubEnv("STORAGE_LEGACY_PUBLIC_URLS", LEGACY);
};

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("mapMessageRow media URLs (BORD-1109)", () => {
	it("flag off keeps the stored URL exactly as before", () => {
		stubS3Env();
		vi.stubEnv("STORAGE_PRIVATE_MEDIA", "false");
		const message = mapMessageRow(
			makeRow({
				media_type: "image",
				media_url: `${LEGACY}/message-media/${KEY}`,
				media_s3_key: `message-media/${KEY}`,
			}),
		);
		expect(message.media?.url).toBe(`${LEGACY}/message-media/${KEY}`);
	});

	it("flag on serves legacy MinIO rows through the media route", () => {
		stubS3Env();
		vi.stubEnv("STORAGE_PRIVATE_MEDIA", "true");
		const withKey = mapMessageRow(
			makeRow({
				media_type: "image",
				media_url: `${LEGACY}/message-media/${KEY}`,
				media_s3_key: `message-media/${KEY}`,
			}),
		);
		expect(withKey.media?.url).toBe(`/api/media/message-media/${KEY}`);
		expect(withKey.media?.s3Key).toBe(`message-media/${KEY}`);

		// Older outbound rows only carry payload.mediaUrl (no media_* columns).
		const payloadOnly = mapMessageRow(
			makeRow({
				direction: "outbound",
				send_mode: "media",
				payload: {
					mediaType: "document",
					mediaUrl: `${LEGACY}/workspace-attachments/attachments/${WS}/c/q.pdf`,
				},
			}),
		);
		expect(payloadOnly.media?.url).toBe(
			`/api/media/workspace-attachments/attachments/${WS}/c/q.pdf`,
		);
	});

	it("flag on leaves external and proxy URLs alone", () => {
		stubS3Env();
		vi.stubEnv("STORAGE_PRIVATE_MEDIA", "true");
		const external = mapMessageRow(
			makeRow({
				direction: "outbound",
				send_mode: "media",
				payload: {
					mediaType: "image",
					mediaUrl: "https://cdn.example.org/banner.png",
				},
			}),
		);
		expect(external.media?.url).toBe("https://cdn.example.org/banner.png");

		// Template header proxy URL (no media_* columns yet) stays as-is.
		const proxied = mapMessageRow(
			makeRow({
				id: "11111111-1111-4111-8111-111111111111",
				direction: "outbound",
				send_mode: "template",
				template_name: "hello_img",
				payload: { imageMediaId: "1497907428317696" },
			}),
		);
		expect(proxied.media?.url).toBe(
			"/api/inbox/messages/11111111-1111-4111-8111-111111111111/template-header-image",
		);
	});
});
