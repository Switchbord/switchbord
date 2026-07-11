import { describe, expect, it } from "vitest";
import {
	MESSAGE_CTWA_REFERRAL_COLUMNS,
	MESSAGE_LIST_PREVIEW_COLUMNS,
	MESSAGE_THREAD_COLUMNS,
} from "./message-projections";

const columns = (selection: string) =>
	selection.split(",").map((column) => column.trim());

describe("message projections", () => {
	it("keeps list previews narrow while preserving sidebar render fields", () => {
		const selected = columns(MESSAGE_LIST_PREVIEW_COLUMNS);

		expect(selected).toEqual(
			expect.arrayContaining([
				"id",
				"workspace_id",
				"conversation_id",
				"direction",
				"status",
				"body",
				"created_at",
				"media_type",
				"media_caption",
			]),
		);
		// The list still maps the latest row through mapMessageRow, whose legacy
		// media, interactive, Flow, and template fallbacks require payload.
		expect(selected).toContain("payload");
		expect(selected).not.toContain("transcript");
		expect(selected).not.toContain("search_vector");
	});

	it("keeps the thread payload required by interactive and media rendering", () => {
		const selected = columns(MESSAGE_THREAD_COLUMNS);

		expect(selected).toContain("payload");
		expect(selected).toContain("updated_at");
		expect(selected).toContain("media_s3_key");
		expect(selected).not.toContain("transcript");
		expect(selected).not.toContain("search_vector");
	});

	it("limits CTWA attribution reads to the tenant/conversation key and payload", () => {
		expect(columns(MESSAGE_CTWA_REFERRAL_COLUMNS)).toEqual([
			"workspace_id",
			"conversation_id",
			"direction",
			"created_at",
			"payload",
		]);
	});
});
