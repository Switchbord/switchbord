import { describe, expect, it } from "vitest";

import {
	getTemplateVersionPerformanceRollupsFromSupabase,
	type TemplateVersionPerformanceRollupRpcRow,
} from "./template-version-performance";

type RpcCall = {
	readonly name: string;
	readonly args: Record<string, unknown>;
};

const makeAdmin = (rows: readonly TemplateVersionPerformanceRollupRpcRow[]) => {
	const calls: RpcCall[] = [];
	return {
		calls,
		admin: {
			rpc(name: string, args: Record<string, unknown>) {
				calls.push({ name, args });
				return Promise.resolve({ data: rows, error: null });
			},
		},
	};
};

describe("template version performance adapter", () => {
	it("calls the workspace-scoped rollup RPC with date filters", async () => {
		const { admin, calls } = makeAdmin([]);

		await getTemplateVersionPerformanceRollupsFromSupabase(
			admin as never,
			"ws-1",
			{
				startDate: "2026-05-01",
				endDate: "2026-05-31",
			},
		);

		expect(calls).toEqual([
			{
				name: "get_template_version_performance_rollups",
				args: {
					p_workspace_id: "ws-1",
					p_start_date: "2026-05-01",
					p_end_date: "2026-05-31",
				},
			},
		]);
	});

	it("maps raw rollups into TemplatePerformanceTab-ready rows with rates and event timelines", async () => {
		const statusEvents = [
			{
				event_type: "template.webhook.message_template_status_update",
				field: "message_template_status_update",
				new_values: { status: "paused" },
				created_at: "2026-05-05T12:00:00.000Z",
			},
		];
		const qualityEvents = [
			{
				event_type: "template.webhook.message_template_quality_update",
				field: "message_template_quality_update",
				new_values: { quality_score: "LOW" },
				created_at: "2026-05-05T13:00:00.000Z",
			},
		];
		const { admin } = makeAdmin([
			{
				workspace_id: "ws-1",
				template_id: "template-1",
				template_version_id: "version-7",
				template_name: "futura_booking_reminder",
				version_number: 7,
				channel_id: "channel-1",
				campaign_id: "campaign-1",
				rollup_date: "2026-05-05",
				send_count: 10,
				delivered_count: 8,
				read_count: 5,
				failed_count: 1,
				replied_count: 3,
				conversion_proxy_count: 2,
				status_events: statusEvents,
				quality_events: qualityEvents,
			},
		]);

		const rows = await getTemplateVersionPerformanceRollupsFromSupabase(
			admin as never,
			"ws-1",
		);

		expect(rows).toEqual([
			expect.objectContaining({
				templateId: "template-1",
				templateVersionId: "version-7",
				templateName: "futura_booking_reminder",
				versionNumber: 7,
				channelId: "channel-1",
				campaignId: "campaign-1",
				day: "2026-05-05",
				timesUsed: 10,
				sendCount: 10,
				deliveredCount: 8,
				readCount: 5,
				failedCount: 1,
				repliedCount: 3,
				conversionProxyCount: 2,
				deliveryRate: 80,
				readRate: 50,
				replyRate: 30,
				conversionProxyRate: 20,
				statusEvents: [
					expect.objectContaining({
						eventType: "template.webhook.message_template_status_update",
						field: "message_template_status_update",
						newValues: { status: "paused" },
						createdAt: "2026-05-05T12:00:00.000Z",
					}),
				],
				qualityEvents: [
					expect.objectContaining({
						eventType: "template.webhook.message_template_quality_update",
						field: "message_template_quality_update",
						newValues: { quality_score: "LOW" },
						createdAt: "2026-05-05T13:00:00.000Z",
					}),
				],
			}),
		]);
	});

	it("does not infer versions from template names or current versions", async () => {
		const { admin } = makeAdmin([
			{
				workspace_id: "ws-1",
				template_id: "template-1",
				template_version_id: "old-version",
				template_name: "same_template_name",
				version_number: 2,
				channel_id: null,
				campaign_id: null,
				rollup_date: "2026-05-06",
				send_count: 0,
				delivered_count: 0,
				read_count: 0,
				failed_count: 0,
				replied_count: 0,
				conversion_proxy_count: 0,
				status_events: null,
				quality_events: null,
			},
		]);

		const [row] = await getTemplateVersionPerformanceRollupsFromSupabase(
			admin as never,
			"ws-1",
		);

		expect(row).toMatchObject({
			templateId: "template-1",
			templateVersionId: "old-version",
			templateName: "same_template_name",
			versionNumber: 2,
			deliveryRate: 0,
			readRate: 0,
			replyRate: 0,
			statusEvents: [],
			qualityEvents: [],
		});
		expect(row?.templateVersionId).not.toBe("current_version_id");
	});

	it("surfaces RPC errors with context", async () => {
		const admin = {
			rpc() {
				return Promise.resolve({
					data: null,
					error: { message: "permission denied" },
				});
			},
		};

		await expect(
			getTemplateVersionPerformanceRollupsFromSupabase(admin as never, "ws-1"),
		).rejects.toThrow(
			"get template version performance rollups: permission denied",
		);
	});
});
