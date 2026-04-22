// BORD-349: orchestration tests for multi-attachment batch send.

import { describe, expect, it, vi } from "vitest";
import {
	META_SEND_SPACING_MS,
	planBatchSend,
	runBatchSend,
} from "./batch-send";

const fakeFile = (name: string, type = "image/png") =>
	new File([new Uint8Array([1, 2, 3])], name, { type });

describe("planBatchSend", () => {
	it("no attachments → neither text-first nor caption", () => {
		expect(planBatchSend("hi", 0)).toEqual({
			sendTextFirst: false,
			perAttachmentCaption: null,
		});
	});

	it("single attachment + text → text becomes caption", () => {
		expect(planBatchSend("hi", 1)).toEqual({
			sendTextFirst: false,
			perAttachmentCaption: "hi",
		});
	});

	it("single attachment + empty text → no caption", () => {
		expect(planBatchSend("", 1)).toEqual({
			sendTextFirst: false,
			perAttachmentCaption: null,
		});
	});

	it("multiple attachments + text → text-first, bare media", () => {
		expect(planBatchSend("hi", 3)).toEqual({
			sendTextFirst: true,
			perAttachmentCaption: null,
		});
	});

	it("multiple attachments + no text → no text-first", () => {
		expect(planBatchSend("", 3)).toEqual({
			sendTextFirst: false,
			perAttachmentCaption: null,
		});
	});
});

describe("runBatchSend", () => {
	it("single attachment + text: sends one media message with caption", async () => {
		const uploadAttachment = vi.fn().mockResolvedValue({
			publicUrl: "https://x/a.png",
			mediaType: "image" as const,
			filename: "a.png",
		});
		const sendMediaMessage = vi.fn().mockResolvedValue(undefined);
		const sendFreeformMessage = vi.fn().mockResolvedValue(undefined);
		const progress = vi.fn();

		const result = await runBatchSend({
			trimmedText: "hi",
			attachments: [{ id: "1", file: fakeFile("a.png") }],
			deps: {
				uploadAttachment,
				sendMediaMessage,
				sendFreeformMessage,
				onProgress: progress,
				sleep: async () => {},
			},
		});

		expect(result).toEqual({ okCount: 1, failedCount: 0, failedIds: [] });
		expect(sendFreeformMessage).not.toHaveBeenCalled();
		expect(sendMediaMessage).toHaveBeenCalledWith(
			expect.objectContaining({ filename: "a.png" }),
			"hi",
		);
	});

	it("multi attachments + text: sends text first, then each media bare", async () => {
		const uploadAttachment = vi.fn().mockImplementation(async (f: File) => ({
			publicUrl: `https://x/${f.name}`,
			mediaType: "image" as const,
			filename: f.name,
		}));
		const sendMediaMessage = vi.fn().mockResolvedValue(undefined);
		const sendFreeformMessage = vi.fn().mockResolvedValue(undefined);
		const sleep = vi.fn().mockResolvedValue(undefined);

		const result = await runBatchSend({
			trimmedText: "three pics",
			attachments: [
				{ id: "1", file: fakeFile("a.png") },
				{ id: "2", file: fakeFile("b.png") },
				{ id: "3", file: fakeFile("c.png") },
			],
			deps: {
				uploadAttachment,
				sendMediaMessage,
				sendFreeformMessage,
				sleep,
			},
		});

		expect(result.okCount).toBe(4); // 1 text + 3 media
		expect(result.failedCount).toBe(0);
		expect(sendFreeformMessage).toHaveBeenCalledWith("three pics");
		expect(sendMediaMessage).toHaveBeenCalledTimes(3);
		// All media sent bare (caption = null)
		for (const call of sendMediaMessage.mock.calls) {
			expect(call[1]).toBeNull();
		}
		// Rate-limit spacing: 1 sleep after text + 2 between 3 attachments = 3
		expect(sleep).toHaveBeenCalledWith(META_SEND_SPACING_MS);
		expect(sleep).toHaveBeenCalledTimes(3);
	});

	it("collects failed attachment ids but continues the batch", async () => {
		const uploadAttachment = vi.fn().mockImplementation(async (f: File) => ({
			publicUrl: `https://x/${f.name}`,
			mediaType: "image" as const,
			filename: f.name,
		}));
		const sendMediaMessage = vi
			.fn()
			.mockResolvedValueOnce(undefined)
			.mockRejectedValueOnce(new Error("meta_429"))
			.mockResolvedValueOnce(undefined);
		const progress = vi.fn();

		const result = await runBatchSend({
			trimmedText: "",
			attachments: [
				{ id: "a", file: fakeFile("a.png") },
				{ id: "b", file: fakeFile("b.png") },
				{ id: "c", file: fakeFile("c.png") },
			],
			deps: {
				uploadAttachment,
				sendMediaMessage,
				sendFreeformMessage: vi.fn(),
				onProgress: progress,
				sleep: async () => {},
			},
		});

		expect(result.okCount).toBe(2);
		expect(result.failedIds).toEqual(["b"]);

		// Emitted "failed" for b and "sent" for a + c
		const statusById: Record<string, string> = {};
		for (const call of progress.mock.calls) {
			statusById[call[0].id] = call[0].status;
		}
		expect(statusById.a).toBe("sent");
		expect(statusById.b).toBe("failed");
		expect(statusById.c).toBe("sent");
	});

	it("no attachments, text only: sends one freeform message", async () => {
		const sendFreeformMessage = vi.fn().mockResolvedValue(undefined);
		const result = await runBatchSend({
			trimmedText: "hello",
			attachments: [],
			deps: {
				uploadAttachment: vi.fn(),
				sendMediaMessage: vi.fn(),
				sendFreeformMessage,
				sleep: async () => {},
			},
		});
		expect(result.okCount).toBe(1);
		expect(sendFreeformMessage).toHaveBeenCalledWith("hello");
	});
});
