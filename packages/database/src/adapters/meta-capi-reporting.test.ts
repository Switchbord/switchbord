import { describe, expect, it } from "vitest";
import { getMetaCapiHealthSummary } from "./meta-capi-reporting";
import { createFakeSupabaseAdmin } from "./meta-capi-test-utils";

describe("Meta CAPI reporting", () => {
	it("summarizes event status counts and last error by workspace/channel", async () => {
		const { admin } = createFakeSupabaseAdmin({
			meta_capi_events: [
				{
					id: "event-1",
					workspace_id: "ws-1",
					channel_id: "ch-1",
					status: "pending",
					created_at: "2026-06-09T10:00:00.000Z",
				},
				{
					id: "event-2",
					workspace_id: "ws-1",
					channel_id: "ch-1",
					status: "sent",
					sent_at: "2026-06-09T11:00:00.000Z",
					created_at: "2026-06-09T11:00:00.000Z",
				},
				{
					id: "event-3",
					workspace_id: "ws-1",
					channel_id: "ch-1",
					status: "failed",
					last_error: "bad token",
					created_at: "2026-06-09T12:00:00.000Z",
				},
				{
					id: "event-4",
					workspace_id: "ws-1",
					channel_id: "ch-2",
					status: "dry_run",
					created_at: "2026-06-09T13:00:00.000Z",
				},
			],
		});

		await expect(
			getMetaCapiHealthSummary(admin as never, {
				workspaceId: "ws-1",
				channelId: "ch-1",
			}),
		).resolves.toEqual({
			workspaceId: "ws-1",
			channelId: "ch-1",
			pending: 1,
			sent: 1,
			failed: 1,
			dryRun: 0,
			suppressed: 0,
			lastSentAt: "2026-06-09T11:00:00.000Z",
			lastError: "bad token",
		});
	});
});
